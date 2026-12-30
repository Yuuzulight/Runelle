#include <stdio.h>
#include <string.h>
#include "../sdl2.h"

enum { SAMPLES = 128, BLOCK = 2 * SAMPLES, CAPACITY = 2 * BLOCK };
enum Write { ERROR_WRITE, ACCEPTED, FULL };
enum Result { OK, BAD_GRANT = 2, VERSION, DEVICE, CLEANUP, OUTPUT, ABORTED };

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

static enum Result session(int abort_retry, Counts *counts) {
    SDL_AudioDeviceID id = 0;
    SDL_AudioSpec want = {.freq=8000, .format=AUDIO_S16LSB, .channels=1, .samples=SAMPLES};
    SDL_AudioSpec got = {0};
    enum Result result = DEVICE;
    if (SDL_WasInit(0) || SDL_GetCurrentAudioDriver()) return CLEANUP;
    if (SDL_setenv("SDL_AUDIODRIVER", "dummy", 1) || SDL_Init(SDL_INIT_AUDIO)) goto done;
    const char *driver = SDL_GetCurrentAudioDriver();
    if (!driver || strcmp(driver, "dummy")) goto done;
    id = SDL_OpenAudioDevice(NULL, 0, &want, &got, 0);
    if (!id || got.freq != want.freq || got.format != want.format ||
        got.channels != 1 || got.samples != SAMPLES || got.size != BLOCK ||
        SDL_GetQueuedAudioSize(id) || SDL_GetAudioDeviceStatus(id) != SDL_AUDIO_PAUSED)
        goto done;

    if (submit(id, counts) != ACCEPTED || submit(id, counts) != ACCEPTED ||
        submit(id, counts) != FULL || SDL_GetQueuedAudioSize(id) != CAPACITY ||
        !resume_and_pause(id, counts, CAPACITY)) goto done;

    // Retry the refused block. Inject producer failure before the second resume.
    if (submit(id, counts) != ACCEPTED) goto done;
    if (abort_retry) {
        result = ABORTED;
        goto done;
    }
    if (resume_and_pause(id, counts, BLOCK)) result = OK;

done:
    if (id) {
        SDL_PauseAudioDevice(id, 1);
        counts->cleared = SDL_GetQueuedAudioSize(id);
        SDL_ClearQueuedAudio(id);
        if (SDL_GetAudioDeviceStatus(id) != SDL_AUDIO_PAUSED ||
            SDL_GetQueuedAudioSize(id) || (result == ABORTED && counts->cleared != BLOCK))
            result = CLEANUP;
        SDL_CloseAudioDevice(id);
    }
    SDL_Quit();
    if (SDL_WasInit(0) || SDL_GetCurrentAudioDriver()) return CLEANUP;
    return result;
}

int main(int argc, char **argv) {
    if (argc != 2 || strcmp(argv[1], "--dummy-output-only")) return BAD_GRANT;
    SDL_version version;
    SDL_GetVersion(&version);
    if (version.major != SDL_MAJOR_VERSION || version.minor != SDL_MINOR_VERSION ||
        version.patch != SDL_PATCHLEVEL) return VERSION;

    Counts counts[3] = {0};
    for (int i = 0; i < 3; i++) {
        enum Result result = session(i == 1, &counts[i]);
        if (result != (i == 1 ? ABORTED : OK)) return result == OK ? DEVICE : result;
    }
    for (int i = 0; i < 3; i++) {
        Counts c = counts[i];
        if (printf("%u %u %u %u\n", c.accepted, c.refused, c.drained, c.cleared) < 0)
            return OUTPUT;
    }
    return fflush(stdout) ? OUTPUT : OK;
}
