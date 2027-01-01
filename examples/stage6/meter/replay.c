// Test-only taps on the kit session. The session retains exclusive ownership.
#define SDL_MAIN_HANDLED
#include <SDL2/SDL.h>
#include <stdint.h>
#include <string.h>

static Uint32 window_id;
static Uint8 pcm[256];
static int pending;

// Only app.c redirects SDL_CreateWindow here. Retain an ID, never a pointer.
SDL_Window *SDLCALL meter_window(const char *title, int x, int y, int w, int h, Uint32 flags) {
    const char *video = SDL_GetCurrentVideoDriver(), *audio = SDL_GetCurrentAudioDriver();
    if (!video || !audio || strcmp(video, "dummy") || strcmp(audio, "dummy")) return NULL;
    SDL_Window *win = SDL_CreateWindow(title, x, y, w, h, flags);
    if (win) window_id = SDL_GetWindowID(win);
    return win;
}

// Only audio.c redirects SDL_QueueAudio here. Copy after SDL accepts the block.
int SDLCALL meter_queue(SDL_AudioDeviceID device, const void *data, Uint32 size) {
    if (pending || !data || size != sizeof pcm) return -1;
#ifdef METER_REJECT_SECOND
    static int calls;
    if (++calls == 2) return -1;
#endif
    if (SDL_QueueAudio(device, data, size)) return -1;
    memcpy(pcm, data, size);
    pending = 1;
    return 0;
}

uint64_t replay_observe(uint64_t digest) {
    SDL_Window *win = SDL_GetWindowFromID(window_id);
    SDL_Surface *s = win ? SDL_GetWindowSurface(win) : NULL;
    Uint8 rgb[128 * 80 * 3];
    if (!pending || !s || s->w <= 0 || s->w > 128 || s->h <= 0 || s->h > 80 ||
        SDL_LockSurface(s)) return 0;
    int status = SDL_ConvertPixels(s->w, s->h, s->format->format, s->pixels,
                                   s->pitch, SDL_PIXELFORMAT_RGB24, rgb, s->w * 3);
    SDL_UnlockSurface(s);
    if (status) return 0;
    pending = 0;
    for (int i = 0; i < s->w * s->h * 3; ++i)
        digest = (digest ^ rgb[i]) * UINT64_C(1099511628211);
    for (size_t i = 0; i < sizeof pcm; ++i)
        digest = (digest ^ pcm[i]) * UINT64_C(1099511628211);
    return digest;
}

int64_t replay_post(int64_t kind, int64_t x, int64_t y) {
    SDL_Window *win = SDL_GetWindowFromID(window_id);
    if (!win) return -1;
    SDL_Event e = {0};
    if (kind == 2) {
        int w, h;
        SDL_GetWindowSize(win, &w, &h);
        if (x < 0 || x >= w || y < 0 || y >= h) return -1;
        e.type = SDL_MOUSEBUTTONDOWN;
        e.button.windowID = window_id;
        e.button.button = SDL_BUTTON_LEFT;
        e.button.state = SDL_PRESSED;
        e.button.x = (int)x;
        e.button.y = (int)y;
    } else if (kind == 3 && x == SDL_SCANCODE_SPACE && !y) {
        e.type = SDL_KEYDOWN;
        e.key.windowID = window_id;
        e.key.state = SDL_PRESSED;
        e.key.keysym.scancode = SDL_SCANCODE_SPACE;
        e.key.keysym.sym = SDLK_SPACE;
    } else if (kind == 4 && !x && !y) {
        e.type = SDL_WINDOWEVENT;
        e.window.windowID = window_id;
        e.window.event = SDL_WINDOWEVENT_CLOSE;
    } else return -1;
    return SDL_PushEvent(&e) == 1 ? 0 : -1;
}
