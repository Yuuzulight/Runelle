#include <stdio.h>
#include <string.h>
#include "../sdl2.h"
#include "../sdl-cooperative/control.h"

enum { HEADER = 12, BYTES = 32, QUANTUM = 128 };

// Fixed synthetic edge probes only. Validate all format fields and both
// channels before SDL initialization, independently of the host encoder.
static int valid(const Uint8 *p, size_t n) {
    static const Uint8 header[] = {'R','P','C','1',0x40,0x1f,2,16,1,1,8,0};
    static const Sint16 expected[] = {
        -32768,32767, 0,-1, 1,0, 4660,-4660, -257,256, 255,-256, 32767,-32768, 0,0
    };
    if (n != HEADER + BYTES || memcmp(p, header, HEADER)) return 0;
    for (int i = 0; i < BYTES; i += 2) {
        unsigned value = p[HEADER+i] + 256u * p[HEADER+i+1];
        if (value != (Uint16)expected[i/2]) return 0;
    }
    return 1;
}

int main(int argc, char **argv) {
    if (argc != 2 || strcmp(argv[1], "--dummy-output-only")) return 2;
    Uint8 packet[HEADER + BYTES + 1];
    size_t length = fread(packet, 1, sizeof packet, stdin);
    if (ferror(stdin) || !feof(stdin) || !valid(packet, length)) return 3;
    SDL_version version;
    SDL_GetVersion(&version);
    if (version.major != SDL_MAJOR_VERSION || version.minor != SDL_MINOR_VERSION ||
        version.patch != SDL_PATCHLEVEL) return 4;

    SDL_AudioDeviceID id = 0;
    SDL_AudioSpec want = {.freq=8000, .channels=2, .format=AUDIO_S16LSB, .samples=QUANTUM};
    SDL_AudioSpec got = {0};
    Uint8 *pcm = packet + HEADER;
    int status = 4;
    if (SDL_setenv("SDL_AUDIODRIVER", "dummy", 1) || SDL_Init(SDL_INIT_AUDIO)) goto done;
    const char *driver = SDL_GetCurrentAudioDriver();
    if (!driver || strcmp(driver, "dummy")) goto done;
    id = SDL_OpenAudioDevice(NULL, 0, &want, &got, 0);
    if (!id || got.freq != 8000 || got.channels != 2 || got.format != AUDIO_S16LSB ||
        got.samples != QUANTUM || got.size != 4 * QUANTUM ||
        SDL_GetAudioDeviceStatus(id) != SDL_AUDIO_PAUSED || SDL_GetQueuedAudioSize(id)) goto done;
    for (int i = 0; i < BYTES; i += 16) {
        if (SDL_QueueAudio(id, pcm+i, 16) || SDL_GetQueuedAudioSize(id) != (Uint32)i + 16 ||
            SDL_GetAudioDeviceStatus(id) != SDL_AUDIO_PAUSED) goto done;
    }
    int decision = checkpoint();
    if (decision) { status = decision; goto done; }
#ifdef TEST_ABORT
    status = 8;
    goto done;
#endif
    SDL_PauseAudioDevice(id, 0);
    Uint32 left = BYTES;
    for (int poll = 0; left && poll < 500; poll++) {
        SDL_Delay(1);
        Uint32 next = SDL_GetQueuedAudioSize(id);
        if (next > left || next % 4 || SDL_GetAudioDeviceStatus(id) != SDL_AUDIO_PLAYING)
            goto done;
        left = next;
    }
    if (!left) status = 0;
done:
    if (id) {
        SDL_PauseAudioDevice(id, 1);
        if ((status == 9 || status == 8) && SDL_GetQueuedAudioSize(id) != BYTES) status = 5;
        SDL_ClearQueuedAudio(id);
        if (SDL_GetQueuedAudioSize(id) || SDL_GetAudioDeviceStatus(id) != SDL_AUDIO_PAUSED)
            status = 5;
        SDL_CloseAudioDevice(id);
    }
    SDL_Quit();
    if (SDL_WasInit(0) || SDL_GetCurrentAudioDriver()) return 6;
    if (status) return status;
    // Echo the actual submitted segments only after drain and shutdown.
#ifdef TEST_BAD_ECHO
    pcm[0] ^= 1;
#endif
    return fwrite(pcm, 1, BYTES, stdout) != BYTES || fflush(stdout) ? 7 : 0;
}
