// Optional example-local backend for one Stage-6 monitor process.
#include "../../../experiments/sdl2.h"
#include <stdint.h>
#include <string.h>

extern uint8_t *r6_tether_enter(uint64_t, uint64_t *);
extern int64_t r6_tether_exit(uint64_t);

enum { WIDTH = 256, HEIGHT = 128, PCM = 512, QUANTUM = 128 };
static SDL_Window *window;
static SDL_AudioDeviceID device;
static unsigned frames;
static uint64_t digest;

static void update(const Uint8 *bytes, size_t size) {
    for (size_t i = 0; i < size; ++i)
        digest = (digest ^ bytes[i]) * UINT64_C(1099511628211);
}

static int shutdown_session(void) {
    int ok = 1;
    if (device) {
        SDL_PauseAudioDevice(device, 1);
        SDL_ClearQueuedAudio(device);
        ok = SDL_GetAudioDeviceStatus(device) == SDL_AUDIO_PAUSED && !SDL_GetQueuedAudioSize(device);
        SDL_CloseAudioDevice(device);
        device = 0;
    }
    if (window) SDL_DestroyWindow(window);
    window = NULL;
    SDL_Quit();
    return ok && !SDL_WasInit(0);
}

int64_t scope_open(void) {
    SDL_version version;
    SDL_GetVersion(&version);
    if (version.major != 2 || version.minor != 32 || version.patch != 4 || SDL_WasInit(0)) return -1;
    if (!SDL_SetHintWithPriority(SDL_HINT_VIDEODRIVER, "dummy", SDL_HINT_OVERRIDE) ||
        !SDL_SetHintWithPriority(SDL_HINT_AUDIODRIVER, "dummy", SDL_HINT_OVERRIDE)) return -1;
    SDL_SetMainReady();
    if (SDL_Init(SDL_INIT_VIDEO | SDL_INIT_AUDIO)) goto fail;
    const char *video = SDL_GetCurrentVideoDriver(), *audio = SDL_GetCurrentAudioDriver();
    if (!video || !audio || strcmp(video, "dummy") || strcmp(audio, "dummy")) goto fail;
    window = SDL_CreateWindow("Sweep", 0, 0, WIDTH, HEIGHT, SDL_WINDOW_HIDDEN);
    if (!window) goto fail;
    SDL_AudioSpec want = {.freq = 8000, .format = AUDIO_S16LSB, .channels = 1, .samples = QUANTUM};
    SDL_AudioSpec got = {0};
    device = SDL_OpenAudioDevice(NULL, 0, &want, &got, 0);
    if (!device || got.freq != want.freq || got.format != want.format || got.channels != 1 ||
        got.samples != QUANTUM || got.size != 2 * QUANTUM ||
        SDL_GetAudioDeviceStatus(device) != SDL_AUDIO_PAUSED || SDL_GetQueuedAudioSize(device)) goto fail;
    frames = 0;
    digest = UINT64_C(14695981039346656037);
    return 0;
fail:
    shutdown_session();
    return -1;
}

static int present(const Uint8 *rgba) {
    SDL_Surface *s = SDL_GetWindowSurface(window);
    if (!s || s->w != WIDTH || s->h != HEIGHT || SDL_LockSurface(s)) return -1;
    int error = SDL_ConvertPixels(WIDTH, HEIGHT, SDL_PIXELFORMAT_RGBA32, rgba, WIDTH * 4,
                                  s->format->format, s->pixels, s->pitch);
    SDL_UnlockSurface(s);
    if (error || SDL_UpdateWindowSurface(window)) return -1;
    // The surface pixels may change address on update.
    Uint8 pixels[HEIGHT * WIDTH * 4];
    if (SDL_LockSurface(s)) return -1;
    error = SDL_ConvertPixels(WIDTH, HEIGHT, s->format->format, s->pixels, s->pitch,
                              SDL_PIXELFORMAT_RGBA32, pixels, WIDTH * 4);
    SDL_UnlockSurface(s);
    if (error || memcmp(pixels, rgba, sizeof pixels)) return -1;
    update(pixels, sizeof pixels);
    return 0;
}

int64_t scope_submit(uint64_t canvas, uint64_t wav) {
    // Exact 256x128 RGBA8 canvas and 256 mono PCM16 samples in a canonical WAV.
    static const Uint8 dimensions[16] = {0, 1, 0, 0, 0, 0, 0, 0, 128};
    static const Uint8 header[44] = {
        'R','I','F','F',36,2,0,0,'W','A','V','E','f','m','t',' ',16,0,0,0,
        1,0,1,0,64,31,0,0,128,62,0,0,2,0,16,0,'d','a','t','a',0,2,0,0
    };
    if (!device || !window || frames >= 2 || SDL_GetQueuedAudioSize(device) != PCM * frames ||
        SDL_GetAudioDeviceStatus(device) != SDL_AUDIO_PAUSED) return -1;
    uint64_t n, m;
    const Uint8 *c = r6_tether_enter(canvas, &n);
    const Uint8 *w = r6_tether_enter(wav, &m);
    int ok = n == 16 + WIDTH * HEIGHT * 4 && m == sizeof header + PCM &&
        !memcmp(c, dimensions, sizeof dimensions) && !memcmp(w, header, sizeof header) &&
        !present(c + 16) && !SDL_QueueAudio(device, w + sizeof header, PCM) &&
        SDL_GetQueuedAudioSize(device) == PCM * (frames + 1);
    if (ok) update(w + sizeof header, PCM);
    r6_tether_exit(wav);
    r6_tether_exit(canvas);
    if (!ok) return -1;
    ++frames;
#ifdef SCOPE_TEST_CANCEL
    return -1;
#endif
    // Exercise the event queue after each successful submission.
    SDL_Event e = {0};
    e.type = frames == 1 ? SDL_MOUSEBUTTONDOWN : SDL_QUIT;
    if (frames == 1) {
        e.button.windowID = SDL_GetWindowID(window);
        e.button.button = SDL_BUTTON_LEFT;
        e.button.x = 192;
        e.button.y = 8;
    }
    return SDL_PushEvent(&e) == 1 ? 0 : -1;
}

int64_t scope_event(void) {
    SDL_Event e;
    for (int i = 0; i < 32 && SDL_PeepEvents(&e, 1, SDL_GETEVENT, SDL_FIRSTEVENT, SDL_LASTEVENT) == 1; ++i) {
        if (e.type == SDL_QUIT) return 2;
        if (e.type == SDL_MOUSEBUTTONDOWN && e.button.windowID == SDL_GetWindowID(window) &&
            e.button.button == SDL_BUTTON_LEFT && e.button.x >= 132 && e.button.x < 252 &&
            e.button.y >= 4 && e.button.y < 12) return 1;
    }
    return -1;
}

uint64_t scope_close(void) {
    int ok = frames == 2;
    if (ok) {
        SDL_PauseAudioDevice(device, 0);
        Uint32 left = PCM * frames;
        for (int i = 0; i < 500 && left; ++i) {
            SDL_Delay(1);
            Uint32 next = SDL_GetQueuedAudioSize(device);
            if (next > left || next % 2 || SDL_GetAudioDeviceStatus(device) != SDL_AUDIO_PLAYING) break;
            left = next;
        }
        ok = left == 0;
    }
    return shutdown_session() && ok ? digest : 0;
}
