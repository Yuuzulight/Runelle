#include "audio.h"
#include <string.h>

enum { CHUNK_BYTES = 1024, QUEUE_BYTES = 2048, QUANTUM = 128 };

int audio_open(AudioQueue *q, int index, const char *expected) {
    if (!q || q->id || index < 0 || !SDL_WasInit(SDL_INIT_AUDIO) ||
        index >= SDL_GetNumAudioDevices(0)) return -1;
    const char *name = SDL_GetAudioDeviceName(index, 0);
    if (!name || !*name || (expected && strcmp(name,expected))) return -1;
    SDL_AudioSpec want = {0}, got = {0};
    want.freq = 8000;
    want.channels = 1;
    want.format = AUDIO_S16LSB;
    want.samples = QUANTUM;
    // SDL2 selects by name. Never retry with NULL (the default device).
    SDL_AudioDeviceID id = SDL_OpenAudioDevice(name, 0, &want, &got, 0);
    if (!id) return -1;
    if (got.freq != want.freq || got.channels != want.channels || got.format != want.format ||
        got.samples != QUANTUM || got.size != 2 * QUANTUM ||
        SDL_GetAudioDeviceStatus(id) != SDL_AUDIO_PAUSED || SDL_GetQueuedAudioSize(id)) {
        SDL_CloseAudioDevice(id);
        return -1;
    }
    q->id = id;
    q->playing = 0;
    return 0;
}

int audio_size(AudioQueue *q) {
    if (!q || !q->id) return -1;
    Uint32 bytes = SDL_GetQueuedAudioSize(q->id);
    if (SDL_GetAudioDeviceStatus(q->id) != (q->playing ? SDL_AUDIO_PLAYING : SDL_AUDIO_PAUSED) ||
        bytes > QUEUE_BYTES || bytes % 2) return -1;
    return (int)bytes;
}

int audio_push(AudioQueue *q, const Uint8 *pcm, size_t bytes) {
    if (!pcm || bytes < 2 || bytes > CHUNK_BYTES || bytes % 2) return -1;
    int queued = audio_size(q);
    if (queued < 0 || q->playing) return -1;
    if (bytes > (size_t)(QUEUE_BYTES - queued)) return 1;
    if (SDL_QueueAudio(q->id, pcm, (Uint32)bytes)) return -1;
    return audio_size(q) == queued + (int)bytes ? 0 : -1;
}

int audio_start(AudioQueue *q) {
    if (audio_size(q) <= 0 || q->playing) return -1;
    SDL_PauseAudioDevice(q->id, 0);
    q->playing = 1;
    return audio_size(q) < 0 ? -1 : 0;
}

int audio_drain(AudioQueue *q, int timeout_ms) {
    if (!q || !q->playing || timeout_ms < 0 || timeout_ms > 500) return -1;
    Uint64 start = SDL_GetTicks64();
    int previous = QUEUE_BYTES;
    for (;;) {
        int remaining = audio_size(q);
        if (remaining < 0 || remaining > previous) return -1;
        if (!remaining) {
            SDL_PauseAudioDevice(q->id, 1);
            q->playing = 0;
            return audio_size(q) == 0 ? 0 : -1;
        }
        if (SDL_GetTicks64() - start >= (Uint64)timeout_ms) return 2;
        previous = remaining;
        SDL_Delay(1);
    }
}

int audio_cancel(AudioQueue *q) {
    if (!q || !q->id) return -1;
    SDL_PauseAudioDevice(q->id, 1);
    q->playing = 0;
    SDL_ClearQueuedAudio(q->id);
    return audio_size(q) == 0 ? 0 : -1;
}

int audio_close(AudioQueue *q) {
    if (!q || !q->id) return -1;
    int status = audio_cancel(q);
    SDL_CloseAudioDevice(q->id);
    q->id = 0;
    return status;
}
