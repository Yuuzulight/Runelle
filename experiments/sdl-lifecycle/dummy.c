#include <stdio.h>
#include <string.h>
#include "../sdl2.h"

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

int main(int argc, char **argv) {
    if (argc != 3 || strcmp(argv[1], "--dummy-video") ||
        strcmp(argv[2], "--synthetic-events")) return 2;
    SDL_version version;
    SDL_GetVersion(&version);
    if (version.major != SDL_MAJOR_VERSION || version.minor != SDL_MINOR_VERSION ||
        version.patch != SDL_PATCHLEVEL) return 3;

    Window windows[WINDOWS] = {0};
    char trace[6] = {0};
    int status = 4;
    if (SDL_setenv("SDL_VIDEODRIVER", "dummy", 1) || SDL_Init(SDL_INIT_VIDEO)) goto done;
    const char *driver = SDL_GetCurrentVideoDriver();
    if (!driver || strcmp(driver, "dummy")) goto done;
    if (!open_window(windows, FIRST) || !open_window(windows, PEER)) goto done;
    if (!push(windows[FIRST].id, SDL_WINDOWEVENT_CLOSE)) goto done;
    trace[0] = dispatch(windows);
    if (trace[0] != 'A' || !open_window(windows, REPLACEMENT)) goto done;

    // Inject delayed notifications only after destruction. SDL may remove
    // already queued events for the destroyed window.
    Uint32 delayed = windows[FIRST].id;
#ifdef TEST_FOREIGN
    delayed = SDL_MAX_UINT32;
#endif
    if (!push(delayed, SDL_WINDOWEVENT_CLOSE) ||
        !push(windows[PEER].id, SDL_WINDOWEVENT_FOCUS_LOST) ||
        !push(windows[REPLACEMENT].id, SDL_WINDOWEVENT_CLOSE)) goto done;
    trace[1] = dispatch(windows);
    if (trace[1] != '-') {
        if (trace[1] == '?' && windows[PEER].handle && windows[REPLACEMENT].handle &&
            SDL_PeepEvents(NULL, 0, SDL_PEEKEVENT, SDL_WINDOWEVENT, SDL_WINDOWEVENT) == 2)
            status = 7;
        goto done;
    }
    trace[2] = dispatch(windows);
    if (trace[2] != '.') goto done;
    trace[3] = dispatch(windows);
    if (trace[3] != 'C' || !windows[PEER].handle) goto done;
    if (!push(windows[REPLACEMENT].id, SDL_WINDOWEVENT_CLOSE) ||
        !push(windows[PEER].id, SDL_WINDOWEVENT_CLOSE)) goto done;
    trace[4] = dispatch(windows);
    if (trace[4] != '-') goto done;
    trace[5] = dispatch(windows);
    if (memcmp(trace, "A-.C-B", sizeof trace) || SDL_HasEvent(SDL_WINDOWEVENT)) goto done;
    status = 0;

done:
    for (int i = WINDOWS - 1; i >= 0; i--) {
        if (windows[i].handle && !destroy(&windows[i])) status = 5;
    }
    if (SDL_WasInit(SDL_INIT_VIDEO)) {
        SDL_FlushEvent(SDL_WINDOWEVENT);
        if (SDL_HasEvent(SDL_WINDOWEVENT)) status = 5;
    }
    SDL_Quit();
    if (SDL_WasInit(0) || SDL_GetCurrentVideoDriver()) return 5;
    if (status) return status;
    return fwrite(trace, 1, sizeof trace, stdout) != sizeof trace || fflush(stdout) ? 6 : 0;
}
