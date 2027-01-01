// One process-local, main-thread dummy window. No audio or device fallback.
#define SDL_MAIN_HANDLED
#include <SDL2/SDL.h>
#include <stdint.h>
#include <string.h>

#if SDL_MAJOR_VERSION != 2 || SDL_MINOR_VERSION != 32 || SDL_PATCHLEVEL != 4
#error "Use the pinned SDL 2.32.4 headers"
#endif

extern uint8_t *r6_tether_enter(uint64_t, uint64_t *);
extern int64_t r6_tether_exit(uint64_t);

static SDL_Window *window;
enum { W = 32, H = 16 };

int64_t text_end(void) {
    if (window) {
        SDL_StopTextInput();
        SDL_DestroyWindow(window);
        window = NULL;
    }
    SDL_Quit();
    return SDL_WasInit(0) ? -1 : 0;
}

int64_t text_begin(void) {
    SDL_version v;
    SDL_GetVersion(&v);
    if (v.major != 2 || v.minor != 32 || v.patch != 4 || SDL_WasInit(0)) return -1;
    SDL_SetMainReady();
    if (!SDL_SetHintWithPriority(SDL_HINT_VIDEODRIVER, "dummy", SDL_HINT_OVERRIDE) ||
        SDL_Init(SDL_INIT_VIDEO)) goto fail;
    const char *driver = SDL_GetCurrentVideoDriver();
    if (!driver || strcmp(driver, "dummy")) goto fail;
    window = SDL_CreateWindow("Text replay", 0, 0, W, H, SDL_WINDOW_HIDDEN);
    if (!window) goto fail;
    SDL_StartTextInput();
    if (SDL_IsTextInputActive()) return 0;
fail:
    text_end();
    return -1;
}

// Gate the edit on exact delivery. SDL owns a copy, never a vheap pointer.
int64_t text_deliver(uint64_t arg, int64_t key) {
    if (!window || key < 0 || key > 3 || !SDL_IsTextInputActive()) return -1;
    const Uint32 id = SDL_GetWindowID(window);
    SDL_Event e = {0}, got;
    if (!key) {
        e.type = SDL_TEXTINPUT;
        e.text.windowID = id;
        uint64_t len;
        const uint8_t *p = r6_tether_enter(arg, &len);
        int valid = len && len < sizeof e.text.text;
        if (valid) memcpy(e.text.text, p, len);
        r6_tether_exit(arg);
        if (!valid) return -1;
    } else {
        static const SDL_Scancode keys[] = {SDL_SCANCODE_UNKNOWN, SDL_SCANCODE_LEFT,
                                           SDL_SCANCODE_RIGHT, SDL_SCANCODE_BACKSPACE};
        e.type = SDL_KEYDOWN;
        e.key.windowID = id;
        e.key.state = SDL_PRESSED;
        e.key.keysym.scancode = keys[key];
        e.key.keysym.sym = SDL_GetKeyFromScancode(keys[key]);
    }
    if (SDL_PushEvent(&e) != 1 ||
        SDL_PeepEvents(&got, 1, SDL_GETEVENT, SDL_KEYDOWN, SDL_TEXTINPUT) != 1 ||
        got.type != e.type) return -1;
    if (!key) return got.text.windowID == id &&
        !memcmp(e.text.text, got.text.text, sizeof e.text.text) ? 0 : -1;
    return got.key.windowID == id && !got.key.repeat && got.key.state == SDL_PRESSED &&
        got.key.keysym.scancode == e.key.keysym.scancode ? 0 : -1;
}

uint64_t text_observe(uint64_t canvas, uint64_t seed) {
    SDL_Surface *s = window ? SDL_GetWindowSurface(window) : NULL;
    if (!s || s->w != W || s->h != H || SDL_LockSurface(s)) return 0;
    const uint64_t dims[] = {W, H};
    uint64_t len;
    const uint8_t *p = r6_tether_enter(canvas, &len);
    int ok = len == sizeof dims + W*H*4 && !memcmp(p, dims, sizeof dims) &&
        !SDL_ConvertPixels(W, H, SDL_PIXELFORMAT_RGBA32, p + sizeof dims, W*4,
                           s->format->format, s->pixels, s->pitch);
    r6_tether_exit(canvas);
    SDL_UnlockSurface(s);
#ifdef REJECT_SECOND
    static int frames;
    if (++frames == 2) return 0;
#endif
    if (!ok || SDL_UpdateWindowSurface(window) || SDL_LockSurface(s)) return 0;
    Uint8 rgb[W*H*3];
    int error = SDL_ConvertPixels(W, H, s->format->format, s->pixels, s->pitch,
                                  SDL_PIXELFORMAT_RGB24, rgb, W*3);
    SDL_UnlockSurface(s);
    if (error) return 0;
    for (size_t i = 0; i < sizeof rgb; ++i)
        seed = (seed ^ rgb[i]) * UINT64_C(1099511628211);
    return seed;
}
