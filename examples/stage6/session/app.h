#ifndef RUNELLE_SESSION_H
#define RUNELLE_SESSION_H
#include <stdint.h>

// Single owner on the SDL main thread. Positive session IDs never repeat.
// Canvas and PCM are synchronous, immutable borrows of live R6 handles.
enum { APP_DUMMY = 1, APP_RESIZE = 1, APP_CLICK = 2, APP_KEY = 3, APP_CLOSE = 4 };
int64_t app_open(int64_t driver, int64_t output_index, int64_t w, int64_t h);
int64_t app_resize(int64_t id, int64_t w, int64_t h);
int64_t app_poll(int64_t id);
int64_t app_present(int64_t id, uint64_t canvas);
int64_t app_enqueue(int64_t id, uint64_t pcm);
int64_t app_queued(int64_t id);
int64_t app_start(int64_t id);
int64_t app_drain(int64_t id, int64_t timeout_ms);
int64_t app_cancel(int64_t id);
int64_t app_close(int64_t id);
#ifdef SESSION_DESKTOP
int64_t app_desktop(const char *display, int index, const char *name);
#endif
#endif
