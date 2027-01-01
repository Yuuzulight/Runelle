// Independent test client. Every input event is synthetic, both drivers dummy.
#include "../../../experiments/sdl2.h"
#include "app.h"
#include "audio.h"
#include <stdint.h>
#include <stdio.h>
#include <string.h>

extern uint64_t r6_alloc(uint64_t);
extern int64_t r6_free(uint64_t);
extern uint8_t *r6_tether_enter(uint64_t, uint64_t *);
extern int64_t r6_tether_exit(uint64_t);
extern uint64_t r6_vheap_live_handles(void);

#define CHECK(expr) do { if (!(expr)) { \
    fprintf(stderr, "session probe line %d: %s\n", __LINE__, #expr); \
    return 1; \
} } while (0)

// Linux linker interposition is confined to this test executable. The
// first audio open fails after window creation. No retry may pick a default.
static int fail_open;
static int audio_attempts;
extern SDL_AudioDeviceID SDLCALL __real_SDL_OpenAudioDevice(
    const char *, int, const SDL_AudioSpec *, SDL_AudioSpec *, int);
SDL_AudioDeviceID SDLCALL __wrap_SDL_OpenAudioDevice(
    const char *name, int capture, const SDL_AudioSpec *want, SDL_AudioSpec *got, int changes) {
    ++audio_attempts;
    if (fail_open || !name || capture || changes) return 0;
    return __real_SDL_OpenAudioDevice(name, capture, want, got, changes);
}

static int64_t event_word(int64_t kind, int64_t a, int64_t b) {
    return (kind << 32) | (a << 16) | b;
}

static uint64_t canvas(int64_t w, int64_t h, uint64_t bytes) {
    const int64_t header[] = {w, h};
    uint64_t handle = r6_alloc(bytes);
    uint8_t *data = r6_tether_enter(handle, NULL);
    memcpy(data, header, sizeof header);
    for (uint64_t i = 0; i < (bytes - sizeof header) / 4; ++i) {
        uint8_t *pixel = data + sizeof header + i * 4;
        pixel[0] = (uint8_t)(i % (uint64_t)w);
        pixel[1] = (uint8_t)(i / (uint64_t)w);
        pixel[2] = 203;
        pixel[3] = 255;
    }
    r6_tether_exit(handle);
    return handle;
}

// Read the dummy surface back independently of the R6 source handle.
static int readback(Uint32 id, int w, int h) {
    SDL_Surface *s = SDL_GetWindowSurface(SDL_GetWindowFromID(id));
    CHECK(s && s->w == w && s->h == h);
    CHECK(s->format->BytesPerPixel == 4);
    CHECK(SDL_LockSurface(s) == 0);
    int match = 1;
    for (int y = 0; y < h; ++y) {
        const Uint8 *row = (const Uint8 *)s->pixels + y * s->pitch;
        for (int x = 0; x < w; ++x) {
            Uint32 raw;
            Uint8 r, g, b;
            memcpy(&raw, row + 4 * x, sizeof raw);
            SDL_GetRGB(raw, s->format, &r, &g, &b);
            if (r != x || g != y || b != 203) match = 0;
        }
    }
    SDL_UnlockSurface(s);
    CHECK(match);
    return 0;
}

static int stale(int64_t token, uint64_t pixels, uint64_t pcm) {
    CHECK(app_resize(token, 32, 24) == -1);
    CHECK(app_poll(token) == -1);
    CHECK(app_present(token, pixels) == -1);
    CHECK(app_enqueue(token, pcm) == -1);
    CHECK(app_queued(token) == -1);
    CHECK(app_start(token) == -1);
    CHECK(app_drain(token, 0) == -1);
    CHECK(app_cancel(token) == -1);
    CHECK(app_close(token) == -1);
    return 0;
}

static int events(int64_t token, Uint32 id) {
    // Discard only notifications produced by the preceding setup and resize.
    SDL_FlushEvents(SDL_FIRSTEVENT, SDL_LASTEVENT);
    CHECK(app_poll(token) == 0);
    SDL_Event e = {0};
    e.type = SDL_WINDOWEVENT;
    e.window.windowID = id + 100;
    e.window.event = SDL_WINDOWEVENT_CLOSE;
    CHECK(SDL_PushEvent(&e) == 1);
    CHECK(app_poll(token) == 0);
    e.window.windowID = id;
    e.window.event = SDL_WINDOWEVENT_SIZE_CHANGED;
    e.window.data1 = 32;
    e.window.data2 = 24;
    CHECK(SDL_PushEvent(&e) == 1);
    CHECK(app_poll(token) == event_word(1, 32, 24));

    memset(&e, 0, sizeof e);
    e.type = SDL_MOUSEBUTTONDOWN;
    e.button.windowID = id;
    e.button.button = SDL_BUTTON_LEFT;
    e.button.state = SDL_PRESSED;
    e.button.x = 32;
    CHECK(SDL_PushEvent(&e) == 1);
    CHECK(app_poll(token) == 0);
    e.button.x = 31;
    e.button.y = 23;
    CHECK(SDL_PushEvent(&e) == 1);
    memset(&e, 0, sizeof e);
    e.type = SDL_KEYDOWN;
    e.key.windowID = id;
    e.key.state = SDL_PRESSED;
    e.key.keysym.scancode = SDL_SCANCODE_SPACE;
    e.key.keysym.sym = SDLK_SPACE;
    e.key.repeat = 1;
    CHECK(SDL_PushEvent(&e) == 1);
    e.key.repeat = 0;
    CHECK(SDL_PushEvent(&e) == 1);
    CHECK(app_poll(token) == event_word(2, 31, 23));
    CHECK(app_poll(token) == event_word(3, SDL_SCANCODE_SPACE, 0));
    CHECK(app_poll(token) == 0);
    return 0;
}

int64_t runelle_stage6_entry(void) {
    uint64_t initial = r6_vheap_live_handles();
    CHECK(SDL_WasInit(0) == 0);
    CHECK(app_open(0, 0, 16, 16) == -1);
    CHECK(app_open(1, -1, 16, 16) == -1);
    CHECK(app_open(1, 1, 16, 16) == -1);
    CHECK(app_open(1, 0, 15, 16) == -1);
    CHECK(app_open(1, 0, 16, 513) == -1);
    CHECK(app_open(1, 0, INT64_MAX, 16) == -1);
    CHECK(SDL_WasInit(0) == 0);

    // An unrelated SDL owner must remain untouched. Reject an incorrect
    // device name before opening any device, even at a valid index.
    SDL_SetMainReady();
    CHECK(SDL_SetHintWithPriority(SDL_HINT_AUDIODRIVER, "dummy", SDL_HINT_OVERRIDE));
    CHECK(SDL_Init(SDL_INIT_AUDIO) == 0);
    CHECK(app_open(1, 0, 16, 16) == -1);
    CHECK(SDL_WasInit(SDL_INIT_AUDIO));
    AudioQueue q = {0};
    CHECK(audio_open(&q, 0, "unavailable-device") == -1 && !q.id);
    CHECK(audio_open(&q, 99999, NULL) == -1 && !q.id);
    SDL_Quit();
    fail_open = 1;
    CHECK(app_open(1, 0, 16, 16) == -1);
    CHECK(audio_attempts == 1 && !SDL_WasInit(0));
    fail_open = 0;
    int64_t t = app_open(1, 0, 16, 16);
    CHECK(t > 0);
    CHECK(SDL_GetCurrentVideoDriver() && !strcmp(SDL_GetCurrentVideoDriver(), "dummy"));
    CHECK(SDL_GetCurrentAudioDriver() && !strcmp(SDL_GetCurrentAudioDriver(), "dummy"));
    CHECK(app_open(1, 0, 16, 16) == -1);
    Uint32 id = 1;
    while (id <= 32 && !SDL_GetWindowFromID(id)) ++id;
    CHECK(id <= 32);
    uint64_t pixels = canvas(16, 16, 16 + 16 * 16 * 4);
    uint64_t pcm = r6_alloc(1024);
    memset(r6_tether_enter(pcm, NULL), 0x12, 1024);
    r6_tether_exit(pcm);
    CHECK(!stale(0, pixels, pcm));
    CHECK(app_resize(t, 513, 16) == -1);
    CHECK(app_resize(t, 16, 15) == -1);
    CHECK(app_present(t, pixels) == 0);
    CHECK(!readback(id, 16, 16));
    CHECK(app_resize(t, 32, 24) == 0);
    CHECK(app_resize(t, 32, 24) == 0);
    CHECK(app_present(t, pixels) == -1);
    CHECK(r6_free(pixels) == 0);
    pixels = canvas(32, 24, 16 + 32 * 24 * 4);
    uint64_t truncated = canvas(32, 24, 16);
    CHECK(app_present(t, truncated) == -1);
    CHECK(r6_free(truncated) == 0);
    CHECK(app_present(t, pixels) == 0);
    CHECK(!readback(id, 32, 24));
    CHECK(!events(t, id));

    uint64_t tiny = r6_alloc(2), odd = r6_alloc(3), large = r6_alloc(1026);
    memset(r6_tether_enter(tiny, NULL), 0, 2);
    r6_tether_exit(tiny);
    CHECK(app_queued(t) == 0);
    CHECK(app_drain(t, 0) == 0);
    CHECK(app_start(t) == -1);
    CHECK(app_enqueue(t, odd) == -1);
    CHECK(app_enqueue(t, large) == -1);
    CHECK(app_queued(t) == 0);
    CHECK(app_enqueue(t, pcm) == 0);
    CHECK(app_enqueue(t, pcm) == 0);
    CHECK(app_enqueue(t, tiny) == 1);
    CHECK(app_queued(t) == 2048);
    CHECK(app_drain(t, 0) == 2);
    CHECK(app_queued(t) == 2048);
    CHECK(app_cancel(t) == 0 && app_queued(t) == 0);
    CHECK(app_enqueue(t, pcm) == 0);
    CHECK(app_start(t) == 0);
    CHECK(app_enqueue(t, tiny) == -1);
    CHECK(app_drain(t, -1) == -1);
    CHECK(app_drain(t, 501) == -1);
    CHECK(app_drain(t, 500) == 0 && app_queued(t) == 0);
    CHECK(app_enqueue(t, tiny) == 0 && app_queued(t) == 2);

    SDL_Event close = {0};
    close.type = SDL_WINDOWEVENT;
    close.window.windowID = id;
    close.window.event = SDL_WINDOWEVENT_CLOSE;
    CHECK(SDL_PushEvent(&close) == 1);
    CHECK(app_poll(t) == event_word(4, 0, 0));
    CHECK(app_poll(t) == -1);
    CHECK(app_enqueue(t, tiny) == -1);
    CHECK(app_present(t, pixels) == -1);
    CHECK(app_cancel(t) == 0 && app_queued(t) == 0);
    CHECK(app_close(t) == 0 && !SDL_WasInit(0));
    CHECK(!stale(t, pixels, pcm));

    int64_t next = app_open(1, 0, 512, 512);
    CHECK(next > 0 && next != t);
    CHECK(!stale(t, pixels, pcm));
    CHECK(app_queued(next) == 0 && app_enqueue(next, pcm) == 0);
    CHECK(app_start(next) == 0);
    CHECK(app_close(next) == 0 && !SDL_WasInit(0));
    CHECK(r6_free(large) == 0 && r6_free(odd) == 0);
    CHECK(r6_free(tiny) == 0 && r6_free(pcm) == 0 && r6_free(pixels) == 0);
    CHECK(r6_vheap_live_handles() == initial);
    return 0;
}
