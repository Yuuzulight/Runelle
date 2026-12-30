#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include "../sdl2.h"

enum { SAMPLES=128,
       BYTES=2*SAMPLES, MAX_PACKET=5+8*(1+BYTES) };

// Refuse even well-shaped PCM unless every sample is the synthetic fixture.
// Compare the fixed edge probes and a running ramp before initializing SDL.
static int valid(const uint8_t *packet, size_t length) {
    if (length<5 || memcmp(packet,"RDA1",4) || packet[4]<1 || packet[4]>8 ||
        length != 5u + packet[4]*(1+BYTES)) return 0;
    int ramp = -31000;
    size_t p = 5;
    for (unsigned frame=0; frame<packet[4]; frame++) {
        if (packet[p++] != frame) return 0;
        for (int i=0; i<SAMPLES; i++, p+=2, ramp+=61) {
            int expected = i==0 ? -32768 : i==1 ? 32767 : i==2 ? 0 : ramp;
            if ((packet[p] + 256*packet[p+1]) != (uint16_t)expected) return 0;
        }
    }
    return 1;
}

int main(int argc, char **argv) {
    if (argc!=2 || strcmp(argv[1],"--dummy-output-only")) return 2;
    uint8_t packet[MAX_PACKET+1];
    size_t length = fread(packet,1,sizeof packet,stdin);
    if (ferror(stdin) || !feof(stdin) || !valid(packet,length)) return 3;

    int result = 4;
    uint32_t device = 0, queued = 0;
    SDL_AudioSpec want = {.freq=8000,.format=AUDIO_S16LSB,.channels=1,.samples=SAMPLES};
    SDL_AudioSpec got = {0};
    if (SDL_setenv("SDL_AUDIODRIVER","dummy",1) || SDL_Init(SDL_INIT_AUDIO)) goto done;
    const char *driver = SDL_GetCurrentAudioDriver();
    if (!driver || strcmp(driver,"dummy")) goto done;
    device = SDL_OpenAudioDevice(NULL,0,&want,&got,0); // playback, no format changes
    if (!device || got.freq!=8000 || got.format!=AUDIO_S16LSB || got.channels!=1 ||
        got.samples!=SAMPLES || got.size!=BYTES || SDL_GetAudioDeviceStatus(device)!=SDL_AUDIO_PAUSED ||
        SDL_GetQueuedAudioSize(device)!=0) goto done;
    for (unsigned frame=0; frame<packet[4]; frame++) {
        if (SDL_QueueAudio(device,packet+6+frame*(1+BYTES),BYTES)) goto done;
        queued = SDL_GetQueuedAudioSize(device);
        if (queued != (frame+1)*BYTES) goto done;
    }
    SDL_PauseAudioDevice(device,0);
    uint32_t left = queued;
    for (unsigned poll=0; left && poll<1000; poll++) {
        SDL_Delay(1);
        uint32_t next = SDL_GetQueuedAudioSize(device);
        if (SDL_GetAudioDeviceStatus(device)!=SDL_AUDIO_PLAYING || next>left || next%2) goto done;
        left = next;
    }
    if (left) goto done;
    result = 0;
done:
    if (device) {
        SDL_PauseAudioDevice(device,1);
        SDL_ClearQueuedAudio(device);
        if (SDL_GetQueuedAudioSize(device)!=0 || SDL_GetAudioDeviceStatus(device)!=SDL_AUDIO_PAUSED)
            result = 5;
        SDL_CloseAudioDevice(device);
    }
    SDL_Quit();
    if (SDL_WasInit(0)!=0 || SDL_GetCurrentAudioDriver()!=NULL) return 6;
    if (result) return result;
    return printf("queued=%u remaining=0 closed\n",queued)<0 || fflush(stdout) ? 7 : 0;
}
