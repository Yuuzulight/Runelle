#if defined(_WIN32)
#ifndef _CRT_SECURE_NO_WARNINGS
#define _CRT_SECURE_NO_WARNINGS
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#ifdef _MSC_VER
#pragma comment(lib, "user32.lib")
#endif
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#else
#if defined(__APPLE__)
#define _DARWIN_C_SOURCE
#else
#define _POSIX_C_SOURCE 200809L
#endif
#include <dlfcn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#endif

/* ============================================================================
 * Runelle Stage-4 Cross-Platform 2D GUI Framebuffer, Input & PCM Audio Runtime
 *
 * Pure C11, zero mandatory external link dependencies:
 *   - Linux   : NEEDED: [libc.so.6] only; optional dlopen(libX11.so.6) window
 *               & dlopen(libasound.so.2) ALSA PCM playback when not headless.
 *               Deterministic software framebuffer + WAV sink when headless
 *               (RUNELLE_HEADLESS=1, empty DISPLAY, flag bit 0, or no X11/ALSA).
 *   - Windows : Optional LoadLibraryA(user32.dll/gdi32.dll) Win32 GDI DIB blit
 *               & LoadLibraryA(winmm.dll) waveOut PCM playback when not headless.
 *               Deterministic software framebuffer + WAV sink when headless.
 *   - macOS   : Deterministic software framebuffer + WAV sink; optional
 *               dlopen(AudioToolbox.framework) CoreAudio probe hook.
 *
 * Interop with runtime-stage4(-portable).o strictly via public helpers:
 *   r4_len, r4_get8, r4_set8, r4_get32
 *
 * Generational handle layout (matching runtime-stage4.c, positive 31-bit i32):
 *   bits  0..16 (17 bits): slot in [1 .. 131071]
 *   bits 17..30 (14 bits): generation in [1 .. 16383]
 *   bit  31              : 0
 *
 * Disjoint slot partitions (also disjoint from eventloop 1..36864):
 *   - windows : slots [40961 .. 41216] (max 256 live windows)
 *   - audio   : slots [41217 .. 41472] (max 256 live audio streams)
 *
 * Deterministic trap codes:
 *   exit 2: invalid/0/negative/wrong-gen/wrong-kind handle, UAF, double-close,
 *           OOB pixel or buffer count, invalid dimensions/sample rate/channels.
 *   exit 3: OOM, handle-table exhaustion, or PCM buffer cap overflow.
 *
 * Exact 23 exported symbols:
 *   r4_gui_open, r4_gui_close, r4_gui_clear, r4_gui_set_pixel, r4_gui_get_pixel,
 *   r4_gui_fill_rect, r4_gui_draw_line, r4_gui_present, r4_gui_poll_event,
 *   r4_gui_event_type, r4_gui_event_key, r4_gui_event_x, r4_gui_event_y,
 *   r4_gui_save_ppm, r4_gui_frame_hash, r4_gui_set_flags, r4_gui_copy_bgra,
 *   r4_audio_open, r4_audio_push_i16, r4_audio_push_buf, r4_audio_flush_wav,
 *   r4_audio_sample_count, r4_audio_close
 * ============================================================================
 */

extern int32_t r4_len(int32_t h);
extern int32_t r4_get8(int32_t h, int32_t idx);
extern int32_t r4_set8(int32_t h, int32_t idx, int32_t v);
extern int32_t r4_get32(int32_t h, int32_t idx);

#if defined(_MSC_VER)
#define R4G_NORETURN __declspec(noreturn)
#else
#define R4G_NORETURN _Noreturn
#endif

static R4G_NORETURN void r4g_trap_safety(void) {
    _exit(2);
}

static R4G_NORETURN void r4g_trap_fatal(void) {
    _exit(3);
}

enum {
    R4G_FLAG_HEADLESS = 1,

    R4G_WIN_BORDERLESS    = 1,
    R4G_WIN_TRANSPARENT   = 2,
    R4G_WIN_ALWAYS_ON_TOP = 4,

    R4G_EV_NONE       = 0,
    R4G_EV_CLOSE      = 1,
    R4G_EV_KEY_DOWN   = 2,
    R4G_EV_KEY_UP     = 3,
    R4G_EV_MOUSE_MOVE = 4,
    R4G_EV_MOUSE_DOWN = 5,
    R4G_EV_MOUSE_UP   = 6,

    R4G_SLOT_BITS       = 17U,
    R4G_SLOT_MASK       = (1U << 17) - 1U,
    R4G_GEN_MAX         = 16383U,
    R4G_WIN_SLOT_BASE   = 40961U,
    R4G_WIN_MAX_COUNT   = 256U,
    R4G_AUD_SLOT_BASE   = 41217U,
    R4G_AUD_MAX_COUNT   = 256U,

    R4G_MAX_DIM         = 4096,
    R4G_MAX_RATE        = 192000,
    R4G_MAX_PCM_SAMPLES = 16777216U, /* 32 MiB PCM16 cap per stream */
    R4G_EV_QUEUE_CAP    = 128U
};

typedef struct {
    int32_t type;
    int32_t key;
    int32_t x;
    int32_t y;
} R4GEvent;

/* ============================================================================
 * 1. Small Utility Helpers (Endian, Path/Title Extraction, Headless Probe)
 * ============================================================================
 */

static int r4g_env_headless(void) {
    const char *v = getenv("RUNELLE_HEADLESS");
    if (!v || v[0] == '\0') return 0;
    if (v[0] == '0' && v[1] == '\0') return 0;
    return 1;
}

static void r4g_put_u16le(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
}

static void r4g_put_u32le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
    p[2] = (uint8_t)((v >> 16) & 0xFFU);
    p[3] = (uint8_t)((v >> 24) & 0xFFU);
}

static uint32_t r4g_fnv1a_u32(uint32_t h, uint32_t v) {
    uint8_t b[4];
    r4g_put_u32le(b, v);
    for (size_t i = 0; i < 4U; i++) {
        h ^= (uint32_t)b[i];
        h *= 16777619U;
    }
    return h;
}

static char *r4g_handle_to_cstr(int32_t h, int reject_nul) {
    int32_t len = r4_len(h);
    if (len < 0) r4g_trap_safety();
    size_t n = (size_t)(uint32_t)len;
    if (n > 65536U) r4g_trap_safety();
    char *out = (char *)malloc(n + 1U);
    if (!out) r4g_trap_fatal();
    for (int32_t i = 0; i < len; i++) {
        uint8_t b = (uint8_t)(r4_get8(h, i) & 0xFF);
        if (b == 0U && reject_nul) {
            free(out);
            return NULL;
        }
        out[(size_t)(uint32_t)i] = (b == 0U) ? ' ' : (char)b;
    }
    out[n] = '\0';
    return out;
}

static int r4g_write_file_all(const char *path, const uint8_t *data, size_t len) {
    FILE *fp = fopen(path, "wb");
    if (!fp) return -1;
    size_t written = (len > 0U) ? fwrite(data, 1U, len, fp) : 0U;
    int close_rc = fclose(fp);
    if (written != len || close_rc != 0) return -1;
    return 0;
}

static int16_t r4g_clamp_i16(int32_t v) {
    if (v < -32768) return (int16_t)-32768;
    if (v > 32767) return (int16_t)32767;
    return (int16_t)v;
}

#if defined(__linux__) || defined(_WIN32)
static void r4g_win_push_event(R4GEvent *q, uint32_t *head, uint32_t *count, R4GEvent ev) {
    if (*count >= R4G_EV_QUEUE_CAP) {
        *head = (*head + 1U) % R4G_EV_QUEUE_CAP;
        (*count)--;
    }
    uint32_t tail = (*head + *count) % R4G_EV_QUEUE_CAP;
    q[tail] = ev;
    (*count)++;
}
#endif

/* ============================================================================
 * 2. Optional Platform Window & PCM Audio Backends (Zero Mandatory Link Libs)
 * ============================================================================
 */

#if defined(__linux__)

typedef void R4GXDisplay;
typedef void R4GXVisual;
typedef void R4GXGC;
typedef void R4GXImage;
typedef unsigned long R4GXID;
typedef unsigned long R4GXAtom;

typedef union {
    int type;
    struct {
        int type;
        unsigned long serial;
        int send_event;
        R4GXDisplay *display;
        R4GXID window;
        R4GXAtom message_type;
        int format;
        union {
            char b[20];
            short s[10];
            long l[5];
        } data;
    } xclient;
    struct {
        int type;
        unsigned long serial;
        int send_event;
        R4GXDisplay *display;
        R4GXID window;
        R4GXID root;
        R4GXID subwindow;
        unsigned long time;
        int x, y;
        int x_root, y_root;
        unsigned int state;
        unsigned int code;
        int same_screen;
    } xinput;
    long pad[24];
} R4GXEvent;

enum {
    R4G_X_KEY_PRESS      = 2,
    R4G_X_KEY_RELEASE    = 3,
    R4G_X_BUTTON_PRESS   = 4,
    R4G_X_BUTTON_RELEASE = 5,
    R4G_X_MOTION_NOTIFY  = 6,
    R4G_X_CLIENT_MESSAGE = 33,
    R4G_X_ZPIXMAP        = 2,
    R4G_X_EVENT_MASK     = (1L << 0) | (1L << 1) | (1L << 2) | (1L << 3) | (1L << 6)
};

typedef R4GXDisplay *(*r4g_XOpenDisplay_fn)(const char *);
typedef int (*r4g_XCloseDisplay_fn)(R4GXDisplay *);
typedef int (*r4g_XDefaultScreen_fn)(R4GXDisplay *);
typedef R4GXID (*r4g_XRootWindow_fn)(R4GXDisplay *, int);
typedef unsigned long (*r4g_XBlackPixel_fn)(R4GXDisplay *, int);
typedef R4GXVisual *(*r4g_XDefaultVisual_fn)(R4GXDisplay *, int);
typedef int (*r4g_XDefaultDepth_fn)(R4GXDisplay *, int);
typedef R4GXID (*r4g_XCreateSimpleWindow_fn)(
    R4GXDisplay *, R4GXID, int, int, unsigned int, unsigned int,
    unsigned int, unsigned long, unsigned long);
typedef int (*r4g_XStoreName_fn)(R4GXDisplay *, R4GXID, const char *);
typedef int (*r4g_XSelectInput_fn)(R4GXDisplay *, R4GXID, long);
typedef int (*r4g_XMapWindow_fn)(R4GXDisplay *, R4GXID);
typedef int (*r4g_XDestroyWindow_fn)(R4GXDisplay *, R4GXID);
typedef R4GXGC *(*r4g_XCreateGC_fn)(R4GXDisplay *, R4GXID, unsigned long, void *);
typedef int (*r4g_XFreeGC_fn)(R4GXDisplay *, R4GXGC *);
typedef R4GXImage *(*r4g_XCreateImage_fn)(
    R4GXDisplay *, R4GXVisual *, unsigned int, int, int, char *,
    unsigned int, unsigned int, int, int);
typedef int (*r4g_XPutImage_fn)(
    R4GXDisplay *, R4GXID, R4GXGC *, R4GXImage *, int, int, int, int,
    unsigned int, unsigned int);
typedef int (*r4g_XFree_fn)(void *);
typedef int (*r4g_XFlush_fn)(R4GXDisplay *);
typedef int (*r4g_XPending_fn)(R4GXDisplay *);
typedef int (*r4g_XNextEvent_fn)(R4GXDisplay *, R4GXEvent *);
typedef R4GXAtom (*r4g_XInternAtom_fn)(R4GXDisplay *, const char *, int);
typedef int (*r4g_XSetWMProtocols_fn)(R4GXDisplay *, R4GXID, R4GXAtom *, int);
typedef unsigned long (*r4g_XLookupKeysym_fn)(R4GXEvent *, int);

static int r4g_sym_load(void *lib, const char *name, void *fn_out, size_t fn_sz) {
    void *sym = dlsym(lib, name);
    if (!sym) return -1;
    memcpy(fn_out, &sym, fn_sz);
    return 0;
}

typedef struct {
    void *lib;
    R4GXDisplay *dpy;
    R4GXID win;
    R4GXGC *gc;
    R4GXImage *img;
    R4GXAtom wm_delete;
    uint8_t *xbuf;
    int depth;
    r4g_XCloseDisplay_fn close_display;
    r4g_XDestroyWindow_fn destroy_window;
    r4g_XFreeGC_fn free_gc;
    r4g_XPutImage_fn put_image;
    r4g_XFree_fn xfree;
    r4g_XFlush_fn flush;
    r4g_XPending_fn pending;
    r4g_XNextEvent_fn next_event;
    r4g_XLookupKeysym_fn lookup_keysym;
} R4GPlatformWin;

typedef struct snd_pcm_s R4GAlsaPcm;
typedef int (*r4g_snd_pcm_open_fn)(R4GAlsaPcm **, const char *, int, int);
typedef int (*r4g_snd_pcm_set_params_fn)(R4GAlsaPcm *, int, int, unsigned int, unsigned int, int, unsigned int);
typedef long (*r4g_snd_pcm_writei_fn)(R4GAlsaPcm *, const void *, unsigned long);
typedef int (*r4g_snd_pcm_recover_fn)(R4GAlsaPcm *, int, int);
typedef int (*r4g_snd_pcm_drain_fn)(R4GAlsaPcm *);
typedef int (*r4g_snd_pcm_close_fn)(R4GAlsaPcm *);

typedef struct {
    void *lib;
    R4GAlsaPcm *pcm;
    r4g_snd_pcm_writei_fn writei;
    r4g_snd_pcm_recover_fn recover;
    r4g_snd_pcm_drain_fn drain;
    r4g_snd_pcm_close_fn close_fn;
} R4GPlatformAud;

static void r4g_pwin_open(R4GPlatformWin *pw, int32_t w, int32_t h, const char *title) {
    memset(pw, 0, sizeof(*pw));
    const char *disp = getenv("DISPLAY");
    if (!disp || disp[0] == '\0') return;

    void *lib = dlopen("libX11.so.6", RTLD_LAZY);
    if (!lib) return;

    r4g_XOpenDisplay_fn p_open = NULL;
    r4g_XDefaultScreen_fn p_screen = NULL;
    r4g_XRootWindow_fn p_root = NULL;
    r4g_XBlackPixel_fn p_black = NULL;
    r4g_XDefaultVisual_fn p_visual = NULL;
    r4g_XDefaultDepth_fn p_depth = NULL;
    r4g_XCreateSimpleWindow_fn p_create_win = NULL;
    r4g_XStoreName_fn p_store_name = NULL;
    r4g_XSelectInput_fn p_select_input = NULL;
    r4g_XMapWindow_fn p_map = NULL;
    r4g_XCreateGC_fn p_create_gc = NULL;
    r4g_XCreateImage_fn p_create_img = NULL;
    r4g_XInternAtom_fn p_intern = NULL;
    r4g_XSetWMProtocols_fn p_wm_proto = NULL;

    if (r4g_sym_load(lib, "XOpenDisplay", &p_open, sizeof(p_open)) != 0 ||
        r4g_sym_load(lib, "XCloseDisplay", &pw->close_display, sizeof(pw->close_display)) != 0 ||
        r4g_sym_load(lib, "XDefaultScreen", &p_screen, sizeof(p_screen)) != 0 ||
        r4g_sym_load(lib, "XRootWindow", &p_root, sizeof(p_root)) != 0 ||
        r4g_sym_load(lib, "XBlackPixel", &p_black, sizeof(p_black)) != 0 ||
        r4g_sym_load(lib, "XDefaultVisual", &p_visual, sizeof(p_visual)) != 0 ||
        r4g_sym_load(lib, "XDefaultDepth", &p_depth, sizeof(p_depth)) != 0 ||
        r4g_sym_load(lib, "XCreateSimpleWindow", &p_create_win, sizeof(p_create_win)) != 0 ||
        r4g_sym_load(lib, "XStoreName", &p_store_name, sizeof(p_store_name)) != 0 ||
        r4g_sym_load(lib, "XSelectInput", &p_select_input, sizeof(p_select_input)) != 0 ||
        r4g_sym_load(lib, "XMapWindow", &p_map, sizeof(p_map)) != 0 ||
        r4g_sym_load(lib, "XDestroyWindow", &pw->destroy_window, sizeof(pw->destroy_window)) != 0 ||
        r4g_sym_load(lib, "XCreateGC", &p_create_gc, sizeof(p_create_gc)) != 0 ||
        r4g_sym_load(lib, "XFreeGC", &pw->free_gc, sizeof(pw->free_gc)) != 0 ||
        r4g_sym_load(lib, "XCreateImage", &p_create_img, sizeof(p_create_img)) != 0 ||
        r4g_sym_load(lib, "XPutImage", &pw->put_image, sizeof(pw->put_image)) != 0 ||
        r4g_sym_load(lib, "XFree", &pw->xfree, sizeof(pw->xfree)) != 0 ||
        r4g_sym_load(lib, "XFlush", &pw->flush, sizeof(pw->flush)) != 0 ||
        r4g_sym_load(lib, "XPending", &pw->pending, sizeof(pw->pending)) != 0 ||
        r4g_sym_load(lib, "XNextEvent", &pw->next_event, sizeof(pw->next_event)) != 0 ||
        r4g_sym_load(lib, "XInternAtom", &p_intern, sizeof(p_intern)) != 0 ||
        r4g_sym_load(lib, "XSetWMProtocols", &p_wm_proto, sizeof(p_wm_proto)) != 0 ||
        r4g_sym_load(lib, "XLookupKeysym", &pw->lookup_keysym, sizeof(pw->lookup_keysym)) != 0) {
        (void)dlclose(lib);
        memset(pw, 0, sizeof(*pw));
        return;
    }

    R4GXDisplay *dpy = p_open(NULL);
    if (!dpy) {
        (void)dlclose(lib);
        memset(pw, 0, sizeof(*pw));
        return;
    }
    int scr = p_screen(dpy);
    int depth = p_depth(dpy, scr);
    if (depth < 24) {
        (void)pw->close_display(dpy);
        (void)dlclose(lib);
        memset(pw, 0, sizeof(*pw));
        return;
    }

    R4GXID win = p_create_win(
        dpy, p_root(dpy, scr), 0, 0,
        (unsigned int)w, (unsigned int)h, 0U,
        p_black(dpy, scr), p_black(dpy, scr));
    if (!win) {
        (void)pw->close_display(dpy);
        (void)dlclose(lib);
        memset(pw, 0, sizeof(*pw));
        return;
    }

    (void)p_store_name(dpy, win, title);
    (void)p_select_input(dpy, win, R4G_X_EVENT_MASK);
    R4GXAtom wm_del = p_intern(dpy, "WM_DELETE_WINDOW", 0);
    if (wm_del) (void)p_wm_proto(dpy, win, &wm_del, 1);

    R4GXGC *gc = p_create_gc(dpy, win, 0UL, NULL);
    size_t buf_bytes = (size_t)(uint32_t)w * (size_t)(uint32_t)h * 4U;
    uint8_t *xbuf = (uint8_t *)calloc(1U, buf_bytes);
    if (!gc || !xbuf) {
        free(xbuf);
        if (gc) (void)pw->free_gc(dpy, gc);
        (void)pw->destroy_window(dpy, win);
        (void)pw->close_display(dpy);
        (void)dlclose(lib);
        memset(pw, 0, sizeof(*pw));
        return;
    }

    R4GXImage *img = p_create_img(
        dpy, p_visual(dpy, scr), (unsigned int)depth, R4G_X_ZPIXMAP, 0,
        (char *)xbuf, (unsigned int)w, (unsigned int)h, 32, w * 4);
    if (!img) {
        free(xbuf);
        (void)pw->free_gc(dpy, gc);
        (void)pw->destroy_window(dpy, win);
        (void)pw->close_display(dpy);
        (void)dlclose(lib);
        memset(pw, 0, sizeof(*pw));
        return;
    }

    (void)p_map(dpy, win);
    (void)pw->flush(dpy);

    pw->lib = lib;
    pw->dpy = dpy;
    pw->win = win;
    pw->gc = gc;
    pw->img = img;
    pw->wm_delete = wm_del;
    pw->xbuf = xbuf;
    pw->depth = depth;
}

static void r4g_pwin_present(R4GPlatformWin *pw, const uint32_t *px, int32_t w, int32_t h) {
    if (!pw->dpy || !pw->img || !pw->xbuf) return;
    size_t npix = (size_t)(uint32_t)w * (size_t)(uint32_t)h;
    for (size_t i = 0; i < npix; i++) {
        uint32_t c = px[i];
        pw->xbuf[i * 4U + 0U] = (uint8_t)((c >> 8) & 0xFFU);  /* B */
        pw->xbuf[i * 4U + 1U] = (uint8_t)((c >> 16) & 0xFFU); /* G */
        pw->xbuf[i * 4U + 2U] = (uint8_t)((c >> 24) & 0xFFU); /* R */
        pw->xbuf[i * 4U + 3U] = 0U;
    }
    (void)pw->put_image(
        pw->dpy, pw->win, pw->gc, pw->img, 0, 0, 0, 0,
        (unsigned int)w, (unsigned int)h);
    (void)pw->flush(pw->dpy);
}

static void r4g_pwin_poll(R4GPlatformWin *pw, R4GEvent *q, uint32_t *head, uint32_t *count) {
    if (!pw->dpy) return;
    while (pw->pending(pw->dpy) > 0) {
        R4GXEvent xev;
        memset(&xev, 0, sizeof(xev));
        (void)pw->next_event(pw->dpy, &xev);
        R4GEvent ev;
        memset(&ev, 0, sizeof(ev));
        if (xev.type == R4G_X_CLIENT_MESSAGE) {
            if (pw->wm_delete && (R4GXAtom)xev.xclient.data.l[0] == pw->wm_delete) {
                ev.type = R4G_EV_CLOSE;
                r4g_win_push_event(q, head, count, ev);
            }
        } else if (xev.type == R4G_X_KEY_PRESS || xev.type == R4G_X_KEY_RELEASE) {
            unsigned long ks = pw->lookup_keysym(&xev, 0);
            ev.type = (xev.type == R4G_X_KEY_PRESS) ? R4G_EV_KEY_DOWN : R4G_EV_KEY_UP;
            ev.key = (int32_t)(ks & 0x7FFFFFFFUL);
            ev.x = (int32_t)xev.xinput.x;
            ev.y = (int32_t)xev.xinput.y;
            r4g_win_push_event(q, head, count, ev);
        } else if (xev.type == R4G_X_BUTTON_PRESS || xev.type == R4G_X_BUTTON_RELEASE) {
            ev.type = (xev.type == R4G_X_BUTTON_PRESS) ? R4G_EV_MOUSE_DOWN : R4G_EV_MOUSE_UP;
            ev.key = (int32_t)xev.xinput.code;
            ev.x = (int32_t)xev.xinput.x;
            ev.y = (int32_t)xev.xinput.y;
            r4g_win_push_event(q, head, count, ev);
        } else if (xev.type == R4G_X_MOTION_NOTIFY) {
            ev.type = R4G_EV_MOUSE_MOVE;
            ev.x = (int32_t)xev.xinput.x;
            ev.y = (int32_t)xev.xinput.y;
            r4g_win_push_event(q, head, count, ev);
        }
    }
}

static void r4g_pwin_set_flags(R4GPlatformWin *pw, uint32_t flags) {
    if (!pw->lib || !pw->dpy || !pw->win) return;
    typedef int (*r4g_XChangeProperty_fn)(
        R4GXDisplay *, R4GXID, R4GXAtom, R4GXAtom, int, int, const unsigned char *, int);
    typedef int (*r4g_XSendEvent_fn)(R4GXDisplay *, R4GXID, int, long, R4GXEvent *);
    typedef R4GXID (*r4g_XDefaultRootWindow_fn)(R4GXDisplay *);

    r4g_XInternAtom_fn p_intern = NULL;
    r4g_XChangeProperty_fn p_chg = NULL;
    if (r4g_sym_load(pw->lib, "XInternAtom", &p_intern, sizeof(p_intern)) != 0 ||
        r4g_sym_load(pw->lib, "XChangeProperty", &p_chg, sizeof(p_chg)) != 0) {
        return;
    }

    R4GXAtom motif_atom = p_intern(pw->dpy, "_MOTIF_WM_HINTS", 0);
    if (motif_atom) {
        long hints[5];
        hints[0] = 2L; /* MWM_HINTS_DECORATIONS */
        hints[1] = 0L;
        hints[2] = (flags & (uint32_t)R4G_WIN_BORDERLESS) ? 0L : 1L;
        hints[3] = 0L;
        hints[4] = 0L;
        (void)p_chg(pw->dpy, pw->win, motif_atom, motif_atom, 32, 0,
            (const unsigned char *)hints, 5);
    }

    R4GXAtom wm_state = p_intern(pw->dpy, "_NET_WM_STATE", 1);
    R4GXAtom above = p_intern(pw->dpy, "_NET_WM_STATE_ABOVE", 1);
    r4g_XSendEvent_fn p_send = NULL;
    r4g_XDefaultRootWindow_fn p_root = NULL;
    if (wm_state && above &&
        r4g_sym_load(pw->lib, "XSendEvent", &p_send, sizeof(p_send)) == 0 &&
        r4g_sym_load(pw->lib, "XDefaultRootWindow", &p_root, sizeof(p_root)) == 0) {
        R4GXEvent ev;
        memset(&ev, 0, sizeof(ev));
        ev.xclient.type = R4G_X_CLIENT_MESSAGE;
        ev.xclient.window = pw->win;
        ev.xclient.message_type = wm_state;
        ev.xclient.format = 32;
        ev.xclient.data.l[0] = (flags & (uint32_t)R4G_WIN_ALWAYS_ON_TOP) ? 1L : 0L;
        ev.xclient.data.l[1] = (long)above;
        ev.xclient.data.l[2] = 0L;
        ev.xclient.data.l[3] = 1L;
        ev.xclient.data.l[4] = 0L;
        (void)p_send(pw->dpy, p_root(pw->dpy), 0, (1L << 20) | (1L << 19), &ev);
    }

    if (pw->flush) (void)pw->flush(pw->dpy);
}

static void r4g_pwin_close(R4GPlatformWin *pw) {
    if (pw->img && pw->xfree) (void)pw->xfree(pw->img);
    free(pw->xbuf);
    if (pw->dpy && pw->gc && pw->free_gc) (void)pw->free_gc(pw->dpy, pw->gc);
    if (pw->dpy && pw->win && pw->destroy_window) (void)pw->destroy_window(pw->dpy, pw->win);
    if (pw->dpy && pw->close_display) (void)pw->close_display(pw->dpy);
    if (pw->lib) (void)dlclose(pw->lib);
    memset(pw, 0, sizeof(*pw));
}

static void r4g_paud_open(R4GPlatformAud *pa, int32_t rate, int32_t channels) {
    memset(pa, 0, sizeof(*pa));
    void *lib = dlopen("libasound.so.2", RTLD_LAZY);
    if (!lib) return;

    r4g_snd_pcm_open_fn p_open = NULL;
    r4g_snd_pcm_set_params_fn p_set = NULL;
    if (r4g_sym_load(lib, "snd_pcm_open", &p_open, sizeof(p_open)) != 0 ||
        r4g_sym_load(lib, "snd_pcm_set_params", &p_set, sizeof(p_set)) != 0 ||
        r4g_sym_load(lib, "snd_pcm_writei", &pa->writei, sizeof(pa->writei)) != 0 ||
        r4g_sym_load(lib, "snd_pcm_recover", &pa->recover, sizeof(pa->recover)) != 0 ||
        r4g_sym_load(lib, "snd_pcm_drain", &pa->drain, sizeof(pa->drain)) != 0 ||
        r4g_sym_load(lib, "snd_pcm_close", &pa->close_fn, sizeof(pa->close_fn)) != 0) {
        (void)dlclose(lib);
        memset(pa, 0, sizeof(*pa));
        return;
    }

    R4GAlsaPcm *pcm = NULL;
    /* SND_PCM_STREAM_PLAYBACK=0, SND_PCM_FORMAT_S16_LE=2, RW_INTERLEAVED=3 */
    if (p_open(&pcm, "default", 0, 0) < 0 || !pcm) {
        (void)dlclose(lib);
        memset(pa, 0, sizeof(*pa));
        return;
    }
    if (p_set(pcm, 2, 3, (unsigned int)channels, (unsigned int)rate, 1, 50000U) < 0) {
        (void)pa->close_fn(pcm);
        (void)dlclose(lib);
        memset(pa, 0, sizeof(*pa));
        return;
    }
    pa->lib = lib;
    pa->pcm = pcm;
}

static void r4g_paud_write(R4GPlatformAud *pa, const int16_t *samples, size_t nframes) {
    if (!pa->pcm || nframes == 0U) return;
    long n = pa->writei(pa->pcm, samples, (unsigned long)nframes);
    if (n < 0) (void)pa->recover(pa->pcm, (int)n, 1);
}

static void r4g_paud_flush(R4GPlatformAud *pa) {
    if (pa->pcm && pa->drain) (void)pa->drain(pa->pcm);
}

static void r4g_paud_close(R4GPlatformAud *pa) {
    if (pa->pcm && pa->close_fn) (void)pa->close_fn(pa->pcm);
    if (pa->lib) (void)dlclose(pa->lib);
    memset(pa, 0, sizeof(*pa));
}

#elif defined(_WIN32)

typedef int (WINAPI *r4g_SetDIBitsToDevice_fn)(
    HDC, int, int, DWORD, DWORD, int, int, UINT, UINT, const VOID *, const BITMAPINFO *, UINT);

typedef struct {
    HMODULE gdi32;
    HWND hwnd;
    HDC hdc;
    uint8_t *bgra;
    r4g_SetDIBitsToDevice_fn set_dibits;
    R4GEvent pending_q[R4G_EV_QUEUE_CAP];
    uint32_t pending_head;
    uint32_t pending_count;
} R4GPlatformWin;

typedef struct {
    HMODULE winmm;
    void *hwo;
    int32_t rate;
    int32_t channels;
} R4GPlatformAud;

static LRESULT CALLBACK r4g_win32_wndproc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    R4GPlatformWin *pw = (R4GPlatformWin *)(uintptr_t)GetWindowLongPtrA(hwnd, GWLP_USERDATA);
    if (pw) {
        R4GEvent ev;
        memset(&ev, 0, sizeof(ev));
        if (msg == WM_CLOSE) {
            ev.type = R4G_EV_CLOSE;
            r4g_win_push_event(pw->pending_q, &pw->pending_head, &pw->pending_count, ev);
            return 0;
        } else if (msg == WM_KEYDOWN || msg == WM_KEYUP) {
            ev.type = (msg == WM_KEYDOWN) ? R4G_EV_KEY_DOWN : R4G_EV_KEY_UP;
            ev.key = (int32_t)(wp & 0x7FFFFFFFU);
            r4g_win_push_event(pw->pending_q, &pw->pending_head, &pw->pending_count, ev);
            return 0;
        } else if (msg == WM_MOUSEMOVE || msg == WM_LBUTTONDOWN || msg == WM_LBUTTONUP) {
            ev.type = (msg == WM_MOUSEMOVE) ? R4G_EV_MOUSE_MOVE
                    : (msg == WM_LBUTTONDOWN) ? R4G_EV_MOUSE_DOWN : R4G_EV_MOUSE_UP;
            ev.x = (int32_t)(short)(LOWORD(lp));
            ev.y = (int32_t)(short)(HIWORD(lp));
            ev.key = 1;
            r4g_win_push_event(pw->pending_q, &pw->pending_head, &pw->pending_count, ev);
            return 0;
        }
    }
    return DefWindowProcA(hwnd, msg, wp, lp);
}

static void r4g_pwin_open(R4GPlatformWin *pw, int32_t w, int32_t h, const char *title) {
    memset(pw, 0, sizeof(*pw));
    HMODULE gdi = LoadLibraryA("gdi32.dll");
    if (!gdi) return;
    FARPROC p_set = GetProcAddress(gdi, "SetDIBitsToDevice");
    if (!p_set) {
        FreeLibrary(gdi);
        return;
    }
    memcpy(&pw->set_dibits, &p_set, sizeof(pw->set_dibits));

    static int g_cls_ready = 0;
    const char *cls_name = "RunelleStage4GuiWindow";
    HINSTANCE hinst = GetModuleHandleA(NULL);
    if (!g_cls_ready) {
        WNDCLASSEXA wc;
        memset(&wc, 0, sizeof(wc));
        wc.cbSize = sizeof(wc);
        wc.lpfnWndProc = r4g_win32_wndproc;
        wc.hInstance = hinst;
        wc.lpszClassName = cls_name;
        if (RegisterClassExA(&wc) == 0 && GetLastError() != ERROR_CLASS_ALREADY_EXISTS) {
            FreeLibrary(gdi);
            memset(pw, 0, sizeof(*pw));
            return;
        }
        g_cls_ready = 1;
    }

    RECT rc = { 0, 0, (LONG)w, (LONG)h };
    DWORD style = WS_OVERLAPPEDWINDOW | WS_VISIBLE;
    (void)AdjustWindowRect(&rc, style, FALSE);
    HWND hwnd = CreateWindowExA(
        0, cls_name, title, style,
        CW_USEDEFAULT, CW_USEDEFAULT,
        rc.right - rc.left, rc.bottom - rc.top,
        NULL, NULL, hinst, NULL);
    if (!hwnd) {
        FreeLibrary(gdi);
        memset(pw, 0, sizeof(*pw));
        return;
    }
    size_t buf_bytes = (size_t)(uint32_t)w * (size_t)(uint32_t)h * 4U;
    uint8_t *bgra = (uint8_t *)calloc(1U, buf_bytes);
    if (!bgra) {
        DestroyWindow(hwnd);
        FreeLibrary(gdi);
        memset(pw, 0, sizeof(*pw));
        return;
    }
    pw->gdi32 = gdi;
    pw->hwnd = hwnd;
    pw->hdc = GetDC(hwnd);
    pw->bgra = bgra;
    (void)SetWindowLongPtrA(hwnd, GWLP_USERDATA, (LONG_PTR)(uintptr_t)pw);
}

static void r4g_pwin_present(R4GPlatformWin *pw, const uint32_t *px, int32_t w, int32_t h) {
    if (!pw->hwnd || !pw->hdc || !pw->bgra || !pw->set_dibits) return;
    size_t npix = (size_t)(uint32_t)w * (size_t)(uint32_t)h;
    for (size_t i = 0; i < npix; i++) {
        uint32_t c = px[i];
        pw->bgra[i * 4U + 0U] = (uint8_t)((c >> 8) & 0xFFU);
        pw->bgra[i * 4U + 1U] = (uint8_t)((c >> 16) & 0xFFU);
        pw->bgra[i * 4U + 2U] = (uint8_t)((c >> 24) & 0xFFU);
        pw->bgra[i * 4U + 3U] = 0xFFU;
    }
    BITMAPINFO bmi;
    memset(&bmi, 0, sizeof(bmi));
    bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    bmi.bmiHeader.biWidth = w;
    bmi.bmiHeader.biHeight = -h; /* top-down DIB */
    bmi.bmiHeader.biPlanes = 1;
    bmi.bmiHeader.biBitCount = 32;
    bmi.bmiHeader.biCompression = BI_RGB;
    (void)pw->set_dibits(
        pw->hdc, 0, 0, (DWORD)w, (DWORD)h, 0, 0, 0U, (UINT)h,
        pw->bgra, &bmi, DIB_RGB_COLORS);
}

static void r4g_pwin_poll(R4GPlatformWin *pw, R4GEvent *q, uint32_t *head, uint32_t *count) {
    if (!pw->hwnd) return;
    MSG msg;
    while (PeekMessageA(&msg, pw->hwnd, 0U, 0U, PM_REMOVE)) {
        (void)TranslateMessage(&msg);
        (void)DispatchMessageA(&msg);
    }
    while (pw->pending_count > 0U) {
        R4GEvent ev = pw->pending_q[pw->pending_head];
        pw->pending_head = (pw->pending_head + 1U) % R4G_EV_QUEUE_CAP;
        pw->pending_count--;
        r4g_win_push_event(q, head, count, ev);
    }
}

static void r4g_pwin_set_flags(R4GPlatformWin *pw, uint32_t flags) {
    if (!pw->hwnd) return;
    LONG_PTR style = GetWindowLongPtrA(pw->hwnd, GWL_STYLE);
    if (flags & (uint32_t)R4G_WIN_BORDERLESS) {
        style &= ~(LONG_PTR)(WS_OVERLAPPEDWINDOW);
        style |= (LONG_PTR)(WS_POPUP | WS_VISIBLE);
    } else {
        style &= ~(LONG_PTR)(WS_POPUP);
        style |= (LONG_PTR)(WS_OVERLAPPEDWINDOW | WS_VISIBLE);
    }
    (void)SetWindowLongPtrA(pw->hwnd, GWL_STYLE, style);

    LONG_PTR ex = GetWindowLongPtrA(pw->hwnd, GWL_EXSTYLE);
    if (flags & (uint32_t)R4G_WIN_TRANSPARENT) {
        ex |= (LONG_PTR)WS_EX_LAYERED;
    } else {
        ex &= ~(LONG_PTR)WS_EX_LAYERED;
    }
    if (flags & (uint32_t)R4G_WIN_ALWAYS_ON_TOP) {
        ex |= (LONG_PTR)WS_EX_TOPMOST;
    } else {
        ex &= ~(LONG_PTR)WS_EX_TOPMOST;
    }
    (void)SetWindowLongPtrA(pw->hwnd, GWL_EXSTYLE, ex);

    (void)SetWindowPos(
        pw->hwnd,
        (flags & (uint32_t)R4G_WIN_ALWAYS_ON_TOP) ? HWND_TOPMOST : HWND_NOTOPMOST,
        0, 0, 0, 0,
        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED);
}

static void r4g_pwin_close(R4GPlatformWin *pw) {
    if (pw->hwnd) {
        (void)SetWindowLongPtrA(pw->hwnd, GWLP_USERDATA, 0);
        if (pw->hdc) (void)ReleaseDC(pw->hwnd, pw->hdc);
        (void)DestroyWindow(pw->hwnd);
    }
    free(pw->bgra);
    if (pw->gdi32) (void)FreeLibrary(pw->gdi32);
    memset(pw, 0, sizeof(*pw));
}

typedef struct {
    WORD wFormatTag;
    WORD nChannels;
    DWORD nSamplesPerSec;
    DWORD nAvgBytesPerSec;
    WORD nBlockAlign;
    WORD wBitsPerSample;
    WORD cbSize;
} R4GWaveFmtEx;

typedef struct r4g_wavehdr {
    LPSTR lpData;
    DWORD dwBufferLength;
    DWORD dwBytesRecorded;
    DWORD_PTR dwUser;
    DWORD dwFlags;
    DWORD dwLoops;
    struct r4g_wavehdr *lpNext;
    DWORD_PTR reserved;
} R4GWaveHdr;

typedef UINT (WINAPI *r4g_waveOutOpen_fn)(void **, UINT, const R4GWaveFmtEx *, DWORD_PTR, DWORD_PTR, DWORD);
typedef UINT (WINAPI *r4g_waveOutClose_fn)(void *);
typedef UINT (WINAPI *r4g_waveOutPrepareHeader_fn)(void *, R4GWaveHdr *, UINT);
typedef UINT (WINAPI *r4g_waveOutUnprepareHeader_fn)(void *, R4GWaveHdr *, UINT);
typedef UINT (WINAPI *r4g_waveOutWrite_fn)(void *, R4GWaveHdr *, UINT);

static void r4g_paud_open(R4GPlatformAud *pa, int32_t rate, int32_t channels) {
    memset(pa, 0, sizeof(*pa));
    HMODULE lib = LoadLibraryA("winmm.dll");
    if (!lib) return;
    FARPROC p_open_raw = GetProcAddress(lib, "waveOutOpen");
    if (!p_open_raw) {
        FreeLibrary(lib);
        return;
    }
    r4g_waveOutOpen_fn p_open = NULL;
    memcpy(&p_open, &p_open_raw, sizeof(p_open));

    R4GWaveFmtEx fmt;
    memset(&fmt, 0, sizeof(fmt));
    fmt.wFormatTag = 1U; /* WAVE_FORMAT_PCM */
    fmt.nChannels = (WORD)channels;
    fmt.nSamplesPerSec = (DWORD)rate;
    fmt.wBitsPerSample = 16U;
    fmt.nBlockAlign = (WORD)(channels * 2);
    fmt.nAvgBytesPerSec = (DWORD)(rate * channels * 2);
    void *hwo = NULL;
    if (p_open(&hwo, (UINT)-1, &fmt, 0U, 0U, 0U) != 0U || !hwo) {
        FreeLibrary(lib);
        return;
    }
    pa->winmm = lib;
    pa->hwo = hwo;
    pa->rate = rate;
    pa->channels = channels;
}

static void r4g_paud_write(R4GPlatformAud *pa, const int16_t *samples, size_t nframes) {
    (void)pa; (void)samples; (void)nframes;
    /* Live winmm buffers are submitted in bulk on flush to avoid async lifetime hazards. */
}

static void r4g_paud_flush_buf(R4GPlatformAud *pa, const int16_t *samples, size_t nsamples) {
    if (!pa->winmm || !pa->hwo || !samples || nsamples == 0U) return;
    FARPROC p_prep_raw = GetProcAddress(pa->winmm, "waveOutPrepareHeader");
    FARPROC p_write_raw = GetProcAddress(pa->winmm, "waveOutWrite");
    FARPROC p_unprep_raw = GetProcAddress(pa->winmm, "waveOutUnprepareHeader");
    if (!p_prep_raw || !p_write_raw || !p_unprep_raw) return;
    r4g_waveOutPrepareHeader_fn p_prep = NULL;
    r4g_waveOutWrite_fn p_write = NULL;
    r4g_waveOutUnprepareHeader_fn p_unprep = NULL;
    memcpy(&p_prep, &p_prep_raw, sizeof(p_prep));
    memcpy(&p_write, &p_write_raw, sizeof(p_write));
    memcpy(&p_unprep, &p_unprep_raw, sizeof(p_unprep));

    size_t bytes = nsamples * 2U;
    if (bytes > 0xFFFFFFFFU) return;
    R4GWaveHdr hdr;
    memset(&hdr, 0, sizeof(hdr));
    hdr.lpData = (LPSTR)samples;
    hdr.dwBufferLength = (DWORD)bytes;
    if (p_prep(pa->hwo, &hdr, sizeof(hdr)) == 0U) {
        if (p_write(pa->hwo, &hdr, sizeof(hdr)) == 0U) {
            DWORD waited = 0U;
            while ((hdr.dwFlags & 1U) == 0U && waited < 5000U) { /* WHDR_DONE=1 */
                Sleep(5U);
                waited += 5U;
            }
        }
        (void)p_unprep(pa->hwo, &hdr, sizeof(hdr));
    }
}

static void r4g_paud_flush(R4GPlatformAud *pa) {
    (void)pa;
}

static void r4g_paud_close(R4GPlatformAud *pa) {
    if (pa->winmm && pa->hwo) {
        FARPROC p_close_raw = GetProcAddress(pa->winmm, "waveOutClose");
        if (p_close_raw) {
            r4g_waveOutClose_fn p_close = NULL;
            memcpy(&p_close, &p_close_raw, sizeof(p_close));
            (void)p_close(pa->hwo);
        }
    }
    if (pa->winmm) (void)FreeLibrary(pa->winmm);
    memset(pa, 0, sizeof(*pa));
}

#elif defined(__APPLE__)

typedef struct {
    int headless_only;
} R4GPlatformWin;

typedef struct {
    void *audio_toolbox;
    int32_t rate;
    int32_t channels;
} R4GPlatformAud;

static void r4g_pwin_open(R4GPlatformWin *pw, int32_t w, int32_t h, const char *title) {
    (void)w; (void)h; (void)title;
    pw->headless_only = 1;
}

static void r4g_pwin_present(R4GPlatformWin *pw, const uint32_t *px, int32_t w, int32_t h) {
    (void)pw; (void)px; (void)w; (void)h;
}

static void r4g_pwin_poll(R4GPlatformWin *pw, R4GEvent *q, uint32_t *head, uint32_t *count) {
    (void)pw; (void)q; (void)head; (void)count;
}

static void r4g_pwin_set_flags(R4GPlatformWin *pw, uint32_t flags) {
    (void)pw; (void)flags;
}

static void r4g_pwin_close(R4GPlatformWin *pw) {
    pw->headless_only = 1;
}

static void r4g_paud_open(R4GPlatformAud *pa, int32_t rate, int32_t channels) {
    memset(pa, 0, sizeof(*pa));
    pa->rate = rate;
    pa->channels = channels;
    /* Probe CoreAudio framework dynamically without adding link-time dependency. */
    pa->audio_toolbox = dlopen("/System/Library/Frameworks/AudioToolbox.framework/AudioToolbox", RTLD_LAZY);
}

static void r4g_paud_write(R4GPlatformAud *pa, const int16_t *samples, size_t nframes) {
    (void)pa; (void)samples; (void)nframes;
}

static void r4g_paud_flush(R4GPlatformAud *pa) {
    (void)pa;
}

static void r4g_paud_close(R4GPlatformAud *pa) {
    if (pa->audio_toolbox) (void)dlclose(pa->audio_toolbox);
    memset(pa, 0, sizeof(*pa));
}

#else

typedef struct {
    int headless_only;
} R4GPlatformWin;

typedef struct {
    int headless_only;
} R4GPlatformAud;

static void r4g_pwin_open(R4GPlatformWin *pw, int32_t w, int32_t h, const char *title) {
    (void)w; (void)h; (void)title;
    pw->headless_only = 1;
}

static void r4g_pwin_present(R4GPlatformWin *pw, const uint32_t *px, int32_t w, int32_t h) {
    (void)pw; (void)px; (void)w; (void)h;
}

static void r4g_pwin_poll(R4GPlatformWin *pw, R4GEvent *q, uint32_t *head, uint32_t *count) {
    (void)pw; (void)q; (void)head; (void)count;
}

static void r4g_pwin_set_flags(R4GPlatformWin *pw, uint32_t flags) {
    (void)pw; (void)flags;
}

static void r4g_pwin_close(R4GPlatformWin *pw) {
    pw->headless_only = 1;
}

static void r4g_paud_open(R4GPlatformAud *pa, int32_t rate, int32_t channels) {
    (void)rate; (void)channels;
    pa->headless_only = 1;
}

static void r4g_paud_write(R4GPlatformAud *pa, const int16_t *samples, size_t nframes) {
    (void)pa; (void)samples; (void)nframes;
}

static void r4g_paud_flush(R4GPlatformAud *pa) {
    (void)pa;
}

static void r4g_paud_close(R4GPlatformAud *pa) {
    pa->headless_only = 1;
}

#endif

/* ============================================================================
 * 3. Generational Handle Tables (Disjoint Window vs Audio Partitions)
 * ============================================================================
 */

typedef struct {
    uint32_t *pixels;
    int32_t width;
    int32_t height;
    int32_t headless;
    uint32_t win_flags;
    uint32_t frame_count;
    R4GEvent last_ev;
    R4GEvent ev_q[R4G_EV_QUEUE_CAP];
    uint32_t ev_head;
    uint32_t ev_count;
    R4GPlatformWin pwin;
    uint16_t gen;
    uint8_t alive;
} R4GWinSlot;

typedef struct {
    int16_t *samples;
    size_t count;
    size_t cap;
    int32_t sample_rate;
    int32_t channels;
    int32_t headless;
    R4GPlatformAud paud;
    uint16_t gen;
    uint8_t alive;
} R4GAudSlot;

static R4GWinSlot g_r4g_wins[R4G_WIN_MAX_COUNT];
static uint32_t   g_r4g_win_next = 0;
static uint32_t   g_r4g_win_free[R4G_WIN_MAX_COUNT];
static uint32_t   g_r4g_win_free_head = 0;
static uint32_t   g_r4g_win_free_tail = 0;
static uint32_t   g_r4g_win_free_count = 0;

static R4GAudSlot g_r4g_auds[R4G_AUD_MAX_COUNT];
static uint32_t   g_r4g_aud_next = 0;
static uint32_t   g_r4g_aud_free[R4G_AUD_MAX_COUNT];
static uint32_t   g_r4g_aud_free_head = 0;
static uint32_t   g_r4g_aud_free_tail = 0;
static uint32_t   g_r4g_aud_free_count = 0;

static int32_t r4g_pack_handle(uint32_t abs_slot, uint16_t gen) {
    return (int32_t)(((uint32_t)gen << R4G_SLOT_BITS) | abs_slot);
}

static R4GWinSlot *r4g_resolve_win(int32_t h, uint32_t *out_idx) {
    if (h <= 0) r4g_trap_safety();
    uint32_t uh = (uint32_t)h;
    uint32_t slot = uh & R4G_SLOT_MASK;
    uint32_t gen = uh >> R4G_SLOT_BITS;
    if (slot < R4G_WIN_SLOT_BASE || slot >= R4G_WIN_SLOT_BASE + R4G_WIN_MAX_COUNT) {
        r4g_trap_safety();
    }
    if (gen == 0U || gen > R4G_GEN_MAX) r4g_trap_safety();
    uint32_t idx = slot - R4G_WIN_SLOT_BASE;
    if (idx >= g_r4g_win_next) r4g_trap_safety();
    R4GWinSlot *ws = &g_r4g_wins[idx];
    if (!ws->alive || (uint32_t)ws->gen != gen) r4g_trap_safety();
    if (out_idx) *out_idx = idx;
    return ws;
}

static R4GAudSlot *r4g_resolve_aud(int32_t h, uint32_t *out_idx) {
    if (h <= 0) r4g_trap_safety();
    uint32_t uh = (uint32_t)h;
    uint32_t slot = uh & R4G_SLOT_MASK;
    uint32_t gen = uh >> R4G_SLOT_BITS;
    if (slot < R4G_AUD_SLOT_BASE || slot >= R4G_AUD_SLOT_BASE + R4G_AUD_MAX_COUNT) {
        r4g_trap_safety();
    }
    if (gen == 0U || gen > R4G_GEN_MAX) r4g_trap_safety();
    uint32_t idx = slot - R4G_AUD_SLOT_BASE;
    if (idx >= g_r4g_aud_next) r4g_trap_safety();
    R4GAudSlot *as = &g_r4g_auds[idx];
    if (!as->alive || (uint32_t)as->gen != gen) r4g_trap_safety();
    if (out_idx) *out_idx = idx;
    return as;
}

static void r4g_aud_reserve(R4GAudSlot *as, size_t extra) {
    if (extra > R4G_MAX_PCM_SAMPLES - as->count) r4g_trap_fatal();
    size_t need = as->count + extra;
    if (need <= as->cap) return;
    size_t ncap = as->cap ? as->cap : 1024U;
    while (ncap < need) {
        if (ncap > R4G_MAX_PCM_SAMPLES / 2U) {
            ncap = R4G_MAX_PCM_SAMPLES;
            break;
        }
        ncap *= 2U;
    }
    int16_t *nb = (int16_t *)realloc(as->samples, ncap * sizeof(int16_t));
    if (!nb) r4g_trap_fatal();
    as->samples = nb;
    as->cap = ncap;
}

/* ============================================================================
 * 4. Integer Cohen-Sutherland Clipping & Overflow-Free Bresenham Line Raster
 * ============================================================================
 */

enum {
    R4G_CC_LEFT   = 1,
    R4G_CC_RIGHT  = 2,
    R4G_CC_BOTTOM = 4,
    R4G_CC_TOP    = 8
};

static int r4g_outcode(int64_t x, int64_t y, int64_t max_x, int64_t max_y) {
    int c = 0;
    if (x < 0) c |= R4G_CC_LEFT;
    else if (x > max_x) c |= R4G_CC_RIGHT;
    if (y < 0) c |= R4G_CC_TOP;
    else if (y > max_y) c |= R4G_CC_BOTTOM;
    return c;
}

static int r4g_clip_line(int64_t *x0, int64_t *y0, int64_t *x1, int64_t *y1, int64_t max_x, int64_t max_y) {
    int c0 = r4g_outcode(*x0, *y0, max_x, max_y);
    int c1 = r4g_outcode(*x1, *y1, max_x, max_y);
    for (int iter = 0; iter < 16; iter++) {
        if ((c0 | c1) == 0) return 1;
        if ((c0 & c1) != 0) return 0;
        int co = c0 ? c0 : c1;
        int64_t dx = *x1 - *x0;
        int64_t dy = *y1 - *y0;
        int64_t nx = 0, ny = 0;
        if (co & R4G_CC_TOP) {
            nx = (dy != 0) ? (int64_t)((double)*x0 + (double)dx * (double)(0 - *y0) / (double)dy) : *x0;
            ny = 0;
        } else if (co & R4G_CC_BOTTOM) {
            nx = (dy != 0) ? (int64_t)((double)*x0 + (double)dx * (double)(max_y - *y0) / (double)dy) : *x0;
            ny = max_y;
        } else if (co & R4G_CC_RIGHT) {
            ny = (dx != 0) ? (int64_t)((double)*y0 + (double)dy * (double)(max_x - *x0) / (double)dx) : *y0;
            nx = max_x;
        } else {
            ny = (dx != 0) ? (int64_t)((double)*y0 + (double)dy * (double)(0 - *x0) / (double)dx) : *y0;
            nx = 0;
        }
        if (co == c0) {
            *x0 = nx;
            *y0 = ny;
            c0 = r4g_outcode(*x0, *y0, max_x, max_y);
        } else {
            *x1 = nx;
            *y1 = ny;
            c1 = r4g_outcode(*x1, *y1, max_x, max_y);
        }
    }
    return 0;
}

/* ============================================================================
 * 5. Exact 23 Exported GUI & Audio Primitives
 * ============================================================================
 */

int32_t r4_gui_open(int32_t width, int32_t height, int32_t title_h, int32_t flags) {
    if (width <= 0 || height <= 0 || width > R4G_MAX_DIM || height > R4G_MAX_DIM) {
        r4g_trap_safety();
    }
    if (flags < 0) r4g_trap_safety();

    char *title = r4g_handle_to_cstr(title_h, 0);
    size_t npix = (size_t)(uint32_t)width * (size_t)(uint32_t)height;
    uint32_t *pixels = (uint32_t *)calloc(npix, sizeof(uint32_t));
    if (!pixels) {
        free(title);
        r4g_trap_fatal();
    }

    uint32_t idx = 0;
    if (g_r4g_win_free_count > 0U) {
        idx = g_r4g_win_free[g_r4g_win_free_head];
        g_r4g_win_free_head = (g_r4g_win_free_head + 1U) % R4G_WIN_MAX_COUNT;
        g_r4g_win_free_count--;
    } else {
        if (g_r4g_win_next >= R4G_WIN_MAX_COUNT) {
            free(pixels);
            free(title);
            r4g_trap_fatal();
        }
        idx = g_r4g_win_next++;
        g_r4g_wins[idx].gen = 1U;
    }

    R4GWinSlot *ws = &g_r4g_wins[idx];
    if (ws->gen == 0U) ws->gen = 1U;
    ws->pixels = pixels;
    ws->width = width;
    ws->height = height;
    ws->headless = ((flags & R4G_FLAG_HEADLESS) != 0 || r4g_env_headless()) ? 1 : 0;
    ws->win_flags = 0U;
    ws->frame_count = 0U;
    memset(&ws->last_ev, 0, sizeof(ws->last_ev));
    ws->ev_head = 0U;
    ws->ev_count = 0U;
    memset(&ws->pwin, 0, sizeof(ws->pwin));
    if (!ws->headless) {
        r4g_pwin_open(&ws->pwin, width, height, title);
    }
    ws->alive = 1U;
    free(title);
    return r4g_pack_handle(R4G_WIN_SLOT_BASE + idx, ws->gen);
}

int32_t r4_gui_close(int32_t win_h) {
    uint32_t idx = 0;
    R4GWinSlot *ws = r4g_resolve_win(win_h, &idx);
    r4g_pwin_close(&ws->pwin);
    free(ws->pixels);
    ws->pixels = NULL;
    ws->width = 0;
    ws->height = 0;
    ws->win_flags = 0U;
    ws->alive = 0U;
    ws->gen = (uint16_t)(ws->gen >= R4G_GEN_MAX ? 1U : (uint32_t)ws->gen + 1U);
    g_r4g_win_free[g_r4g_win_free_tail] = idx;
    g_r4g_win_free_tail = (g_r4g_win_free_tail + 1U) % R4G_WIN_MAX_COUNT;
    g_r4g_win_free_count++;
    return 0;
}

int32_t r4_gui_clear(int32_t win_h, int32_t rgba) {
    R4GWinSlot *ws = r4g_resolve_win(win_h, NULL);
    uint32_t px = (uint32_t)rgba;
    size_t npix = (size_t)(uint32_t)ws->width * (size_t)(uint32_t)ws->height;
    for (size_t i = 0; i < npix; i++) {
        ws->pixels[i] = px;
    }
    return 0;
}

int32_t r4_gui_set_pixel(int32_t win_h, int32_t x, int32_t y, int32_t rgba) {
    R4GWinSlot *ws = r4g_resolve_win(win_h, NULL);
    if (x < 0 || x >= ws->width || y < 0 || y >= ws->height) r4g_trap_safety();
    size_t idx = (size_t)(uint32_t)y * (size_t)(uint32_t)ws->width + (size_t)(uint32_t)x;
    ws->pixels[idx] = (uint32_t)rgba;
    return 0;
}

int32_t r4_gui_get_pixel(int32_t win_h, int32_t x, int32_t y) {
    R4GWinSlot *ws = r4g_resolve_win(win_h, NULL);
    if (x < 0 || x >= ws->width || y < 0 || y >= ws->height) r4g_trap_safety();
    size_t idx = (size_t)(uint32_t)y * (size_t)(uint32_t)ws->width + (size_t)(uint32_t)x;
    return (int32_t)ws->pixels[idx];
}

int32_t r4_gui_fill_rect(int32_t win_h, int32_t x, int32_t y, int32_t w, int32_t h, int32_t rgba) {
    R4GWinSlot *ws = r4g_resolve_win(win_h, NULL);
    if (w < 0 || h < 0) r4g_trap_safety();
    int64_t x0 = (x < 0) ? 0 : (int64_t)x;
    int64_t y0 = (y < 0) ? 0 : (int64_t)y;
    int64_t x1 = (int64_t)x + (int64_t)w;
    int64_t y1 = (int64_t)y + (int64_t)h;
    if (x1 > (int64_t)ws->width) x1 = (int64_t)ws->width;
    if (y1 > (int64_t)ws->height) y1 = (int64_t)ws->height;
    uint32_t px = (uint32_t)rgba;
    for (int64_t py = y0; py < y1; py++) {
        size_t row = (size_t)py * (size_t)(uint32_t)ws->width;
        for (int64_t px_i = x0; px_i < x1; px_i++) {
            ws->pixels[row + (size_t)px_i] = px;
        }
    }
    return 0;
}

int32_t r4_gui_draw_line(int32_t win_h, int32_t x0, int32_t y0, int32_t x1, int32_t y1, int32_t rgba) {
    R4GWinSlot *ws = r4g_resolve_win(win_h, NULL);
    int64_t lx0 = (int64_t)x0;
    int64_t ly0 = (int64_t)y0;
    int64_t lx1 = (int64_t)x1;
    int64_t ly1 = (int64_t)y1;
    int64_t max_x = (int64_t)ws->width - 1;
    int64_t max_y = (int64_t)ws->height - 1;

    if (lx0 < 0 || lx0 > max_x || ly0 < 0 || ly0 > max_y ||
        lx1 < 0 || lx1 > max_x || ly1 < 0 || ly1 > max_y) {
        if (!r4g_clip_line(&lx0, &ly0, &lx1, &ly1, max_x, max_y)) {
            return 0;
        }
    }

    int64_t dx = (lx1 >= lx0) ? (lx1 - lx0) : (lx0 - lx1);
    int64_t dy = (ly1 >= ly0) ? (ly0 - ly1) : (ly1 - ly0); /* negative */
    int64_t sx = (lx0 < lx1) ? 1 : -1;
    int64_t sy = (ly0 < ly1) ? 1 : -1;
    int64_t err = dx + dy;
    uint32_t px = (uint32_t)rgba;
    size_t stride = (size_t)(uint32_t)ws->width;

    for (;;) {
        if (lx0 >= 0 && lx0 <= max_x && ly0 >= 0 && ly0 <= max_y) {
            ws->pixels[(size_t)ly0 * stride + (size_t)lx0] = px;
        }
        if (lx0 == lx1 && ly0 == ly1) break;
        int64_t e2 = err * 2;
        if (e2 >= dy) {
            err += dy;
            lx0 += sx;
        }
        if (e2 <= dx) {
            err += dx;
            ly0 += sy;
        }
    }
    return 0;
}

int32_t r4_gui_present(int32_t win_h) {
    R4GWinSlot *ws = r4g_resolve_win(win_h, NULL);
    ws->frame_count++;
    if (!ws->headless) {
        r4g_pwin_present(&ws->pwin, ws->pixels, ws->width, ws->height);
    }
    return 0;
}

int32_t r4_gui_poll_event(int32_t win_h) {
    R4GWinSlot *ws = r4g_resolve_win(win_h, NULL);
    if (!ws->headless) {
        r4g_pwin_poll(&ws->pwin, ws->ev_q, &ws->ev_head, &ws->ev_count);
    }
    if (ws->ev_count == 0U) {
        memset(&ws->last_ev, 0, sizeof(ws->last_ev));
        return R4G_EV_NONE;
    }
    ws->last_ev = ws->ev_q[ws->ev_head];
    ws->ev_head = (ws->ev_head + 1U) % R4G_EV_QUEUE_CAP;
    ws->ev_count--;
    return ws->last_ev.type;
}

int32_t r4_gui_event_type(int32_t win_h) {
    R4GWinSlot *ws = r4g_resolve_win(win_h, NULL);
    return ws->last_ev.type;
}

int32_t r4_gui_event_key(int32_t win_h) {
    R4GWinSlot *ws = r4g_resolve_win(win_h, NULL);
    return ws->last_ev.key;
}

int32_t r4_gui_event_x(int32_t win_h) {
    R4GWinSlot *ws = r4g_resolve_win(win_h, NULL);
    return ws->last_ev.x;
}

int32_t r4_gui_event_y(int32_t win_h) {
    R4GWinSlot *ws = r4g_resolve_win(win_h, NULL);
    return ws->last_ev.y;
}

int32_t r4_gui_save_ppm(int32_t win_h, int32_t path_h) {
    R4GWinSlot *ws = r4g_resolve_win(win_h, NULL);
    char *path = r4g_handle_to_cstr(path_h, 1);
    if (!path) return -1;

    char hdr[64];
    int hlen = snprintf(hdr, sizeof(hdr), "P6\n%d %d\n255\n", (int)ws->width, (int)ws->height);
    if (hlen <= 0 || hlen >= (int)sizeof(hdr)) {
        free(path);
        return -1;
    }

    size_t npix = (size_t)(uint32_t)ws->width * (size_t)(uint32_t)ws->height;
    size_t total = (size_t)hlen + npix * 3U;
    uint8_t *out = (uint8_t *)malloc(total);
    if (!out) {
        free(path);
        r4g_trap_fatal();
    }
    memcpy(out, hdr, (size_t)hlen);
    uint8_t *dst = out + (size_t)hlen;
    for (size_t i = 0; i < npix; i++) {
        uint32_t px = ws->pixels[i];
        dst[i * 3U + 0U] = (uint8_t)((px >> 24) & 0xFFU);
        dst[i * 3U + 1U] = (uint8_t)((px >> 16) & 0xFFU);
        dst[i * 3U + 2U] = (uint8_t)((px >> 8) & 0xFFU);
    }

    int rc = r4g_write_file_all(path, out, total);
    free(out);
    free(path);
    return rc == 0 ? 0 : -1;
}

int32_t r4_gui_frame_hash(int32_t win_h) {
    R4GWinSlot *ws = r4g_resolve_win(win_h, NULL);
    uint32_t h = 2166136261U;
    h = r4g_fnv1a_u32(h, (uint32_t)ws->width);
    h = r4g_fnv1a_u32(h, (uint32_t)ws->height);
    size_t npix = (size_t)(uint32_t)ws->width * (size_t)(uint32_t)ws->height;
    for (size_t i = 0; i < npix; i++) {
        h = r4g_fnv1a_u32(h, ws->pixels[i]);
    }
    return (int32_t)h;
}

int32_t r4_gui_set_flags(int32_t win_h, int32_t flags) {
    R4GWinSlot *ws = r4g_resolve_win(win_h, NULL);
    if (flags < 0 || (flags & ~7) != 0) r4g_trap_safety();
    ws->win_flags = (uint32_t)flags;
    if (!ws->headless) {
        r4g_pwin_set_flags(&ws->pwin, ws->win_flags);
    }
    return 0;
}

int32_t r4_gui_copy_bgra(int32_t win_h, int32_t out_h, int32_t off, int32_t premul) {
    R4GWinSlot *ws = r4g_resolve_win(win_h, NULL);
    int32_t out_len = r4_len(out_h);
    if (out_len < 0 || off < 0 || off > out_len) r4g_trap_safety();
    uint64_t npix = (uint64_t)(uint32_t)ws->width * (uint64_t)(uint32_t)ws->height;
    uint64_t need = npix * 4ULL;
    uint64_t avail = (uint64_t)(uint32_t)(out_len - off);
    if (need > avail) r4g_trap_safety();

    for (uint64_t i = 0; i < npix; i++) {
        uint32_t c = ws->pixels[i];
        uint32_t r = (c >> 24) & 0xFFU;
        uint32_t g = (c >> 16) & 0xFFU;
        uint32_t b = (c >> 8) & 0xFFU;
        uint32_t a = c & 0xFFU;
        if (premul != 0) {
            r = (r * a + 127U) / 255U;
            g = (g * a + 127U) / 255U;
            b = (b * a + 127U) / 255U;
        }
        int32_t base = off + (int32_t)(i * 4ULL);
        (void)r4_set8(out_h, base + 0, (int32_t)b);
        (void)r4_set8(out_h, base + 1, (int32_t)g);
        (void)r4_set8(out_h, base + 2, (int32_t)r);
        (void)r4_set8(out_h, base + 3, (int32_t)a);
    }
    return (int32_t)need;
}

int32_t r4_audio_open(int32_t sample_rate, int32_t channels, int32_t flags) {
    if (sample_rate <= 0 || sample_rate > R4G_MAX_RATE) r4g_trap_safety();
    if (channels != 1 && channels != 2) r4g_trap_safety();
    if (flags < 0) r4g_trap_safety();

    uint32_t idx = 0;
    if (g_r4g_aud_free_count > 0U) {
        idx = g_r4g_aud_free[g_r4g_aud_free_head];
        g_r4g_aud_free_head = (g_r4g_aud_free_head + 1U) % R4G_AUD_MAX_COUNT;
        g_r4g_aud_free_count--;
    } else {
        if (g_r4g_aud_next >= R4G_AUD_MAX_COUNT) r4g_trap_fatal();
        idx = g_r4g_aud_next++;
        g_r4g_auds[idx].gen = 1U;
    }

    R4GAudSlot *as = &g_r4g_auds[idx];
    if (as->gen == 0U) as->gen = 1U;
    as->samples = NULL;
    as->count = 0U;
    as->cap = 0U;
    as->sample_rate = sample_rate;
    as->channels = channels;
    as->headless = ((flags & R4G_FLAG_HEADLESS) != 0 || r4g_env_headless()) ? 1 : 0;
    memset(&as->paud, 0, sizeof(as->paud));
    if (!as->headless) {
        r4g_paud_open(&as->paud, sample_rate, channels);
    }
    as->alive = 1U;
    return r4g_pack_handle(R4G_AUD_SLOT_BASE + idx, as->gen);
}

int32_t r4_audio_push_i16(int32_t audio_h, int32_t sample) {
    R4GAudSlot *as = r4g_resolve_aud(audio_h, NULL);
    int16_t s = r4g_clamp_i16(sample);
    r4g_aud_reserve(as, 1U);
    as->samples[as->count++] = s;
    if (!as->headless && as->channels == 1) {
        r4g_paud_write(&as->paud, &s, 1U);
    }
    return (int32_t)s;
}

int32_t r4_audio_push_buf(int32_t audio_h, int32_t samples_i32_h, int32_t count) {
    R4GAudSlot *as = r4g_resolve_aud(audio_h, NULL);
    if (count < 0) r4g_trap_safety();
    int32_t blen = r4_len(samples_i32_h);
    if (blen < 0) r4g_trap_safety();
    uint64_t need = (uint64_t)(uint32_t)count * 4ULL;
    if (need > (uint64_t)(uint32_t)blen) r4g_trap_safety();
    if (count == 0) return 0;

    r4g_aud_reserve(as, (size_t)(uint32_t)count);
    size_t start = as->count;
    for (int32_t i = 0; i < count; i++) {
        int32_t raw = r4_get32(samples_i32_h, i);
        as->samples[as->count++] = r4g_clamp_i16(raw);
    }
    if (!as->headless) {
        size_t nframes = (size_t)(uint32_t)count / (size_t)(uint32_t)as->channels;
        r4g_paud_write(&as->paud, as->samples + start, nframes);
    }
    return count;
}

int32_t r4_audio_flush_wav(int32_t audio_h, int32_t path_h) {
    R4GAudSlot *as = r4g_resolve_aud(audio_h, NULL);
    char *path = r4g_handle_to_cstr(path_h, 1);
    if (!path) return -1;

    uint64_t data_bytes64 = (uint64_t)as->count * 2ULL;
    if (data_bytes64 > 0xFFFFFFFFULL - 44ULL) {
        free(path);
        return -1;
    }
    uint32_t data_bytes = (uint32_t)data_bytes64;
    uint32_t total_bytes = 44U + data_bytes;
    uint8_t *out = (uint8_t *)malloc((size_t)total_bytes);
    if (!out) {
        free(path);
        r4g_trap_fatal();
    }

    uint16_t ch = (uint16_t)(uint32_t)as->channels;
    uint32_t sr = (uint32_t)as->sample_rate;
    uint16_t block_align = (uint16_t)(ch * 2U);
    uint32_t byte_rate = sr * (uint32_t)block_align;

    memcpy(out + 0, "RIFF", 4);
    r4g_put_u32le(out + 4, total_bytes - 8U);
    memcpy(out + 8, "WAVEfmt ", 8);
    r4g_put_u32le(out + 16, 16U);
    r4g_put_u16le(out + 20, 1U);
    r4g_put_u16le(out + 22, ch);
    r4g_put_u32le(out + 24, sr);
    r4g_put_u32le(out + 28, byte_rate);
    r4g_put_u16le(out + 32, block_align);
    r4g_put_u16le(out + 34, 16U);
    memcpy(out + 36, "data", 4);
    r4g_put_u32le(out + 40, data_bytes);

    for (size_t i = 0; i < as->count; i++) {
        r4g_put_u16le(out + 44U + i * 2U, (uint16_t)as->samples[i]);
    }

    int rc = r4g_write_file_all(path, out, (size_t)total_bytes);
    free(out);
    free(path);
    if (!as->headless) {
#if defined(_WIN32)
        r4g_paud_flush_buf(&as->paud, as->samples, as->count);
#endif
        r4g_paud_flush(&as->paud);
    }
    return rc == 0 ? 0 : -1;
}

int32_t r4_audio_sample_count(int32_t audio_h) {
    R4GAudSlot *as = r4g_resolve_aud(audio_h, NULL);
    return (int32_t)as->count;
}

int32_t r4_audio_close(int32_t audio_h) {
    uint32_t idx = 0;
    R4GAudSlot *as = r4g_resolve_aud(audio_h, &idx);
    r4g_paud_close(&as->paud);
    free(as->samples);
    as->samples = NULL;
    as->count = 0U;
    as->cap = 0U;
    as->alive = 0U;
    as->gen = (uint16_t)(as->gen >= R4G_GEN_MAX ? 1U : (uint32_t)as->gen + 1U);
    g_r4g_aud_free[g_r4g_aud_free_tail] = idx;
    g_r4g_aud_free_tail = (g_r4g_aud_free_tail + 1U) % R4G_AUD_MAX_COUNT;
    g_r4g_aud_free_count++;
    return 0;
}
