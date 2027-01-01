#include "app.h"
#include "audio.h"
#include <string.h>

extern uint8_t *r6_tether_enter(uint64_t, uint64_t *);
extern int64_t r6_tether_exit(uint64_t);

static struct {
    SDL_Window *window;
    AudioQueue queue;
    int64_t id;
    int closing;
    SDL_threadID owner;
} live;
static int64_t generation;

static int owns(int64_t id) {
    return id > 0 && live.id == id && SDL_ThreadID() == live.owner;
}

static int active(int64_t id) {
    return owns(id) && !live.closing;
}

static int dimensions(int64_t w, int64_t h) {
    return w >= 16 && h >= 16 && w <= 512 && h <= 512;
}

static int release(void) {
    int status = live.queue.id ? audio_close(&live.queue) : 0;
    if (live.window) SDL_DestroyWindow(live.window);
    memset(&live, 0, sizeof live);
    SDL_Quit();
    return status || SDL_WasInit(0) ? -1 : 0;
}

static int64_t open_session(const char *video, const char *audio, int index,
                            int w, int h, const char *expected_output) {
    if (live.id || generation == INT64_MAX || SDL_WasInit(0)) return -1;
    SDL_version v;
    SDL_GetVersion(&v);
    if (v.major != 2 || v.minor != 32 || v.patch != 4) return -1;
    SDL_SetMainReady();
    if (!SDL_SetHintWithPriority(SDL_HINT_VIDEODRIVER, video, SDL_HINT_OVERRIDE) ||
        !SDL_SetHintWithPriority(SDL_HINT_AUDIODRIVER, audio, SDL_HINT_OVERRIDE) ||
        SDL_Init(SDL_INIT_VIDEO | SDL_INIT_AUDIO)) goto fail;
    const char *vd = SDL_GetCurrentVideoDriver(), *ad = SDL_GetCurrentAudioDriver();
    if (!vd || strcmp(vd, video) || !ad || strcmp(ad, audio)) goto fail;
    live.window = SDL_CreateWindow("Runelle session", SDL_WINDOWPOS_CENTERED,
        SDL_WINDOWPOS_CENTERED, w, h, SDL_WINDOW_RESIZABLE |
        (expected_output ? SDL_WINDOW_SHOWN : SDL_WINDOW_HIDDEN));
    if (!live.window) goto fail;
    SDL_SetWindowMinimumSize(live.window, 16, 16);
    SDL_SetWindowMaximumSize(live.window, 512, 512);
    SDL_Surface *s = SDL_GetWindowSurface(live.window);
    if (!s || s->w != w || s->h != h || audio_open(&live.queue, index, expected_output)) goto fail;
    live.owner = SDL_ThreadID();
    live.id = ++generation;
    return live.id;
fail:
    release();
    return -1;
}

int64_t app_open(int64_t driver, int64_t output_index, int64_t w, int64_t h) {
    if (driver != APP_DUMMY || output_index != 0 || !dimensions(w,h)) return -1;
    return open_session("dummy", "dummy", 0, (int)w, (int)h, NULL);
}

#ifdef SESSION_DESKTOP
// Separate local acceptance binary only. No default device or driver list.
int64_t app_desktop(const char *display, int index, const char *name) {
    const char *selected = SDL_getenv("DISPLAY");
    if (!selected || !display || display[0] != ':' || strcmp(selected,display) ||
        index < 0 || !name || !*name) return -1;
    return open_session("x11", "alsa", index, 256, 128, name);
}
#endif

int64_t app_resize(int64_t id, int64_t w, int64_t h) {
    if (!active(id) || !dimensions(w,h)) return -1;
    SDL_SetWindowSize(live.window, (int)w, (int)h);
    // A size change invalidates the previous surface. Always reacquire it.
    SDL_Surface *s = SDL_GetWindowSurface(live.window);
    return s && s->w == w && s->h == h ? 0 : -1;
}

static int64_t event(int64_t kind, int a, int b) {
    return (kind << 32) | ((int64_t)a << 16) | b;
}

int64_t app_poll(int64_t id) {
    if (!active(id)) return -1;
    SDL_PumpEvents();
    Uint32 window = SDL_GetWindowID(live.window);
    int w,h;
    SDL_GetWindowSize(live.window, &w, &h);
    for (int i = 0; i < 32; ++i) {
        SDL_Event e;
        int count = SDL_PeepEvents(&e, 1, SDL_GETEVENT, SDL_FIRSTEVENT, SDL_LASTEVENT);
        if (count <= 0) return count;
        if (e.type == SDL_QUIT || (e.type == SDL_WINDOWEVENT &&
            e.window.windowID == window && e.window.event == SDL_WINDOWEVENT_CLOSE)) {
            live.closing = 1;
            return event(APP_CLOSE,0,0);
        }
        if (e.type == SDL_WINDOWEVENT && e.window.windowID == window &&
            e.window.event == SDL_WINDOWEVENT_SIZE_CHANGED && dimensions(w,h) &&
            w == e.window.data1 && h == e.window.data2) return event(APP_RESIZE,w,h);
        if (e.type == SDL_MOUSEBUTTONDOWN && e.button.windowID == window &&
            e.button.button == SDL_BUTTON_LEFT && dimensions(w,h) &&
            e.button.x >= 0 && e.button.x < w && e.button.y >= 0 && e.button.y < h)
            return event(APP_CLICK,e.button.x,e.button.y);
        if (e.type == SDL_KEYDOWN && e.key.windowID == window && !e.key.repeat &&
            e.key.keysym.scancode > SDL_SCANCODE_UNKNOWN && e.key.keysym.scancode < SDL_NUM_SCANCODES)
            return event(APP_KEY,e.key.keysym.scancode,0);
        if (e.type == SDL_DROPFILE || e.type == SDL_DROPTEXT) SDL_free(e.drop.file);
        if (e.type == SDL_TEXTEDITING_EXT) SDL_free(e.editExt.text);
    }
    return 0;
}

int64_t app_present(int64_t id, uint64_t canvas) {
    if (!active(id)) return -1;
    SDL_Surface *s = SDL_GetWindowSurface(live.window);
    if (!s || !dimensions(s->w,s->h)) return -1;
    uint64_t n, dims[2] = {(uint64_t)s->w,(uint64_t)s->h};
    const Uint8 *p = r6_tether_enter(canvas, &n);
    int status = -1;
    if (n == sizeof dims + dims[0]*dims[1]*4 && !memcmp(p,dims,sizeof dims) &&
        !SDL_LockSurface(s)) {
        status = SDL_ConvertPixels(s->w,s->h,SDL_PIXELFORMAT_RGBA32,p+sizeof dims,
            s->w*4,s->format->format,s->pixels,s->pitch);
        SDL_UnlockSurface(s);
    }
    r6_tether_exit(canvas);
    return status ? -1 : SDL_UpdateWindowSurface(live.window);
}

int64_t app_enqueue(int64_t id, uint64_t pcm) {
    if (!active(id)) return -1;
    uint64_t n;
    const Uint8 *p = r6_tether_enter(pcm, &n);
    int status = audio_push(&live.queue,p,n);
    r6_tether_exit(pcm);
    return status;
}

int64_t app_queued(int64_t id) { return owns(id) ? audio_size(&live.queue) : -1; }
int64_t app_start(int64_t id) { return active(id) ? audio_start(&live.queue) : -1; }
int64_t app_drain(int64_t id, int64_t ms) {
    if (!active(id) || ms < 0 || ms > 500) return -1;
    if (ms == 0 && !live.queue.playing) {
        int bytes = audio_size(&live.queue);
        return bytes > 0 ? 2 : bytes;
    }
    return audio_drain(&live.queue,(int)ms);
}
int64_t app_cancel(int64_t id) { return owns(id) ? audio_cancel(&live.queue) : -1; }
int64_t app_close(int64_t id) { return owns(id) ? release() : -1; }
