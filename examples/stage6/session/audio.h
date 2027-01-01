#ifndef RUNELLE_SESSION_AUDIO_H
#define RUNELLE_SESSION_AUDIO_H

#include <stddef.h>
#include "../../../experiments/sdl2.h"

// Zero-initialize and serialize all operations on one owner thread.
// The caller owns SDL audio initialization and must close before SDL_Quit.
// Except for audio_size, returns 0 on success, -1 on error, 1 on capacity
// pressure or 2 on timeout. A timeout leaves playback available for cancel.
typedef struct AudioQueue {
    SDL_AudioDeviceID id;
    int playing;
} AudioQueue;

int audio_open(AudioQueue *q, int index, const char *expected);
int audio_push(AudioQueue *q, const Uint8 *pcm, size_t bytes);
int audio_size(AudioQueue *q);
int audio_start(AudioQueue *q);
// Zero timeout polls once so the event loop can cancel between polls.
int audio_drain(AudioQueue *q, int timeout_ms);
int audio_cancel(AudioQueue *q);
int audio_close(AudioQueue *q);

#endif
