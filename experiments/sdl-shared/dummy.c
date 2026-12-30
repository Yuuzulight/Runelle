#include <stdio.h>
#include <string.h>
#include "../sdl2.h"
#ifdef RUNELLE_COOPERATIVE
#include "../sdl-cooperative/control.h"
#endif

enum { FIRST, PEER, REPLACEMENT, WINDOWS };
typedef struct {
    SDL_Window *handle;
    Uint32 id;
} Window;

static int open_window(Window windows[], int slot) {
    Window *w = &windows[slot];
    w->handle = SDL_CreateWindow("Runelle", 0, 0, 32, 24, SDL_WINDOW_HIDDEN);
    if (!w->handle) return 0;
    w->id = SDL_GetWindowID(w->handle);
    if (!w->id || SDL_GetWindowFromID(w->id) != w->handle) return 0;
    for (int i = 0; i < slot; i++)
        if (windows[i].id == w->id) return 0;
    return 1;
}

static int destroy(Window *w) {
    SDL_DestroyWindow(w->handle);
    w->handle = NULL;
    return w->id && !SDL_GetWindowFromID(w->id);
}

static int push(Uint32 id, Uint8 kind) {
    SDL_Event event = {0};
    event.window.type = SDL_WINDOWEVENT;
    event.window.windowID = id;
    event.window.event = kind;
    return SDL_PushEvent(&event) == 1;
}

// Return logical close letters, '-' for a retired ID, '.' for focus loss.
// A foreign ID or inconsistent SDL registry is a qualification failure.
static char dispatch(Window windows[]) {
    SDL_Event event = {0};
    if (SDL_PeepEvents(&event, 1, SDL_GETEVENT, SDL_WINDOWEVENT, SDL_WINDOWEVENT) != 1 ||
        event.type != SDL_WINDOWEVENT || !event.window.windowID) return 0;
    for (int i = 0; i < WINDOWS; i++) {
        Window *w = &windows[i];
        if (w->id != event.window.windowID) continue;
        if (SDL_GetWindowFromID(w->id) != w->handle) return 0;
        if (!w->handle) return '-';
        if (event.window.event == SDL_WINDOWEVENT_FOCUS_LOST) return '.';
        if (event.window.event != SDL_WINDOWEVENT_CLOSE || !destroy(w)) return 0;
        return "ABC"[i];
    }
    return '?';
}

enum { SAMPLES = 128, BLOCK = 2 * SAMPLES, CAPACITY = 2 * BLOCK };
enum Write { ERROR_WRITE, ACCEPTED, FULL };

typedef struct {
    unsigned accepted, refused, drained, cleared;
} Counts;

// One producer, paused device. Backpressure belongs to this writer, not SDL.
static enum Write submit(SDL_AudioDeviceID id, Counts *counts) {
    static const Uint8 silence[BLOCK] = {0};
    if (SDL_GetAudioDeviceStatus(id) != SDL_AUDIO_PAUSED) return ERROR_WRITE;
    Uint32 before = SDL_GetQueuedAudioSize(id);
    if (before > CAPACITY || before % BLOCK) return ERROR_WRITE;
    if (CAPACITY - before < BLOCK) {
        counts->refused++;
        return FULL;
    }
    if (SDL_QueueAudio(id, silence, BLOCK) ||
        SDL_GetQueuedAudioSize(id) != before + BLOCK) return ERROR_WRITE;
    counts->accepted += BLOCK;
    return ACCEPTED;
}

static int resume_and_pause(SDL_AudioDeviceID id, Counts *counts, Uint32 expected) {
    Uint32 left = SDL_GetQueuedAudioSize(id);
    if (left != expected) return 0;
    SDL_PauseAudioDevice(id, 0);
    for (int poll = 0; left && poll < 500; poll++) {
        SDL_Delay(1);
        Uint32 next = SDL_GetQueuedAudioSize(id);
        if (SDL_GetAudioDeviceStatus(id) != SDL_AUDIO_PLAYING ||
            next > left || next % 2) return 0;
        left = next;
    }
    SDL_PauseAudioDevice(id, 1);
    if (left || SDL_GetQueuedAudioSize(id) || SDL_GetAudioDeviceStatus(id) != SDL_AUDIO_PAUSED)
        return 0;
    counts->drained += expected;
    return 1;
}

static int dummy(const char *driver) {
    return driver && !strcmp(driver, "dummy");
}

static int paused(SDL_AudioDeviceID id, Uint32 bytes) {
    return id && dummy(SDL_GetCurrentAudioDriver()) &&
        SDL_GetAudioDeviceStatus(id) == SDL_AUDIO_PAUSED && SDL_GetQueuedAudioSize(id) == bytes;
}

static int start_audio(SDL_AudioDeviceID *id) {
    SDL_AudioSpec want = {.freq=8000, .format=AUDIO_S16LSB, .channels=1, .samples=SAMPLES};
    SDL_AudioSpec got = {0};
    if (*id || SDL_InitSubSystem(SDL_INIT_AUDIO) || !dummy(SDL_GetCurrentAudioDriver())) return 0;
    *id = SDL_OpenAudioDevice(NULL, 0, &want, &got, 0);
    return paused(*id, 0) && got.freq == want.freq && got.channels == 1 &&
        got.format == want.format && got.samples == SAMPLES && got.size == BLOCK;
}

static int stop_audio(SDL_AudioDeviceID *id) {
    int clean = 1;
    if (*id) {
        SDL_PauseAudioDevice(*id, 1);
#if !defined(RUNELLE_COOPERATIVE) || !defined(TEST_SKIP_CLEAR)
        SDL_ClearQueuedAudio(*id);
#endif
        clean = paused(*id, 0);
        SDL_CloseAudioDevice(*id);
        *id = 0;
    }
    if (SDL_WasInit(SDL_INIT_AUDIO)) SDL_QuitSubSystem(SDL_INIT_AUDIO);
    return clean && !SDL_WasInit(SDL_INIT_AUDIO) && !SDL_GetCurrentAudioDriver();
}

static int stop_video(Window windows[]) {
    int clean = 1;
    for (int i = WINDOWS - 1; i >= 0; i--)
        if (windows[i].handle && !destroy(&windows[i])) clean = 0;
    if (SDL_WasInit(SDL_INIT_VIDEO)) {
        SDL_FlushEvent(SDL_WINDOWEVENT);
        if (SDL_HasEvent(SDL_WINDOWEVENT)) clean = 0;
        SDL_QuitSubSystem(SDL_INIT_VIDEO);
    }
    return clean && !SDL_WasInit(SDL_INIT_VIDEO) && !SDL_GetCurrentVideoDriver();
}

static int intact(Window *w, int width, int height) {
    int x = 0, y = 0;
    if (!dummy(SDL_GetCurrentVideoDriver()) || !w->handle ||
        SDL_GetWindowFromID(w->id) != w->handle) return 0;
    SDL_GetWindowSize(w->handle, &x, &y);
    return x == width && y == height;
}

#ifdef RUNELLE_DIMENSIONS
#define PEER_SIZE width, height
#define REQUIRED_ARGS 6
static int dimension(const char *s) {
    if (strlen(s) != 2 || s[0] < '0' || s[0] > '9' || s[1] < '0' || s[1] > '9') return 0;
    int n = (s[0] - '0') * 10 + (s[1] - '0');
    return n >= 16 && n <= 64 ? n : 0;
}
#else
#define PEER_SIZE 48, 36
#define REQUIRED_ARGS 4
#endif

int main(int argc, char **argv) {
    if (argc != REQUIRED_ARGS || strcmp(argv[1], "--dummy-video") || strcmp(argv[2], "--dummy-audio") ||
        strcmp(argv[3], "--synthetic-events")) return 2;
#ifdef RUNELLE_DIMENSIONS
    int width = dimension(argv[4]), height = dimension(argv[5]);
    int actual_w = 0, actual_h = 0;
    if (!width || !height) return 12;
#endif
    SDL_version version;
    SDL_GetVersion(&version);
    if (version.major != SDL_MAJOR_VERSION || version.minor != SDL_MINOR_VERSION ||
        version.patch != SDL_PATCHLEVEL) return 3;

    Window windows[WINDOWS] = {0};
    Window *peer = &windows[PEER], *replacement = &windows[REPLACEMENT];
    SDL_AudioDeviceID id = 0;
    Counts counts = {0};
    int status = 4;
    if (SDL_setenv("SDL_VIDEODRIVER", "dummy", 1) || SDL_setenv("SDL_AUDIODRIVER", "dummy", 1) ||
        SDL_Init(SDL_INIT_VIDEO) || !dummy(SDL_GetCurrentVideoDriver()) ||
        !open_window(windows, FIRST) || !open_window(windows, PEER) || !start_audio(&id)) goto done;
    if (submit(id, &counts) != ACCEPTED || submit(id, &counts) != ACCEPTED ||
        submit(id, &counts) != FULL || !paused(id, CAPACITY)) goto done;

    // No synthetic events are pending while SDL emits its own size notifications.
    SDL_SetWindowSize(peer->handle, PEER_SIZE);
#ifdef RUNELLE_DIMENSIONS
    SDL_GetWindowSize(peer->handle, &actual_w, &actual_h);
#endif
    if (!intact(peer, PEER_SIZE)) goto done;
    SDL_FlushEvent(SDL_WINDOWEVENT);
    if (!push(SDL_MAX_UINT32, SDL_WINDOWEVENT_CLOSE) || dispatch(windows) != '?' ||
        !intact(&windows[FIRST], 32, 24) || !intact(peer, PEER_SIZE)) goto done;
    if (!push(windows[FIRST].id, SDL_WINDOWEVENT_CLOSE) || dispatch(windows) != 'A' ||
        !open_window(windows, REPLACEMENT) ||
        !push(windows[FIRST].id, SDL_WINDOWEVENT_CLOSE) || dispatch(windows) != '-' ||
        !intact(replacement, 32, 24)) goto done;
#ifdef TEST_LOST_AUDIO
    SDL_ClearQueuedAudio(id);
#endif
    if (!paused(id, CAPACITY)) { status = 7; goto done; }
    if (!resume_and_pause(id, &counts, CAPACITY) || submit(id, &counts) != ACCEPTED ||
        !paused(id, BLOCK) || !push(replacement->id, SDL_WINDOWEVENT_CLOSE)) goto done;

#ifdef RUNELLE_COOPERATIVE
    if (!intact(peer, PEER_SIZE) || !intact(replacement, 32, 24) ||
        !paused(id, BLOCK) || !SDL_HasEvent(SDL_WINDOWEVENT)) goto done;
    int decision = checkpoint();
    if (decision) { status = decision; goto done; }
#endif
    // Inject a producer abort with the retry queued and a window close pending.
    counts.cleared = SDL_GetQueuedAudioSize(id);
    if (!stop_audio(&id)) { status = 5; goto done; }
#ifdef TEST_LOST_CLOSE
    SDL_FlushEvent(SDL_WINDOWEVENT);
#endif
    if (!intact(peer, PEER_SIZE) || !intact(replacement, 32, 24) ||
        !SDL_HasEvent(SDL_WINDOWEVENT)) { status = 8; goto done; }
    if (!start_audio(&id) || submit(id, &counts) != ACCEPTED ||
        dispatch(windows) != 'C' || !intact(peer, PEER_SIZE) ||
        !push(peer->id, SDL_WINDOWEVENT_CLOSE) || dispatch(windows) != 'B' ||
        SDL_HasEvent(SDL_WINDOWEVENT)) goto done;

    if (!stop_video(windows)) { status = 5; goto done; }
    if (!paused(id, BLOCK) || !resume_and_pause(id, &counts, BLOCK)) goto done;
    status = 0;
done:
    if (!stop_audio(&id)) status = 5;
    if (!stop_video(windows)) status = 5;
    SDL_Quit();
    if (SDL_WasInit(0) || SDL_GetCurrentVideoDriver() || SDL_GetCurrentAudioDriver()) return 5;
    if (status) return status;
#ifdef RUNELLE_DIMENSIONS
    if (printf("%dx%d ", actual_w, actual_h) < 0) return 6;
#endif
    return printf("%u %u %u %u\n", counts.accepted, counts.refused, counts.drained,
                  counts.cleared) < 0 || fflush(stdout) ? 6 : 0;
}
