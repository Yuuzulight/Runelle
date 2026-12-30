// Linux x86-64 SDL2 ABI declarations for the installed runtime without headers.
#include <stdint.h>
#include <stdio.h>
#include <string.h>

typedef struct SDL_AudioSpec {
    int freq;
    uint16_t format;
    uint8_t channels, silence;
    uint16_t samples, padding;
    uint32_t size;
    void (*callback)(void *, uint8_t *, int);
    void *userdata;
} SDL_AudioSpec;
_Static_assert(sizeof(SDL_AudioSpec) == 32, "expected SDL2 x64 ABI");
extern int SDL_setenv(const char *,const char *,int);
extern int SDL_Init(uint32_t);
extern const char *SDL_GetCurrentAudioDriver(void);
extern uint32_t SDL_OpenAudioDevice(const char *,int,const SDL_AudioSpec *,SDL_AudioSpec *,int);
extern int SDL_GetAudioDeviceStatus(uint32_t);
extern int SDL_QueueAudio(uint32_t,const void *,uint32_t);
extern uint32_t SDL_GetQueuedAudioSize(uint32_t);
extern void SDL_PauseAudioDevice(uint32_t,int);
extern void SDL_ClearQueuedAudio(uint32_t);
extern void SDL_CloseAudioDevice(uint32_t);
extern void SDL_Delay(uint32_t);
extern void SDL_Quit(void);
extern uint32_t SDL_WasInit(uint32_t);

enum { AUDIO=0x10, S16LE=0x8010, PLAYING=1, PAUSED=2, SAMPLES=128,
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
    SDL_AudioSpec want = {.freq=8000,.format=S16LE,.channels=1,.samples=SAMPLES};
    SDL_AudioSpec got = {0};
    if (SDL_setenv("SDL_AUDIODRIVER","dummy",1) || SDL_Init(AUDIO)) goto done;
    const char *driver = SDL_GetCurrentAudioDriver();
    if (!driver || strcmp(driver,"dummy")) goto done;
    device = SDL_OpenAudioDevice(NULL,0,&want,&got,0); // playback, no format changes
    if (!device || got.freq!=8000 || got.format!=S16LE || got.channels!=1 ||
        got.samples!=SAMPLES || got.size!=BYTES || SDL_GetAudioDeviceStatus(device)!=PAUSED ||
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
        if (SDL_GetAudioDeviceStatus(device)!=PLAYING || next>left || next%2) goto done;
        left = next;
    }
    if (left) goto done;
    result = 0;
done:
    if (device) {
        SDL_PauseAudioDevice(device,1);
        SDL_ClearQueuedAudio(device);
        if (SDL_GetQueuedAudioSize(device)!=0 || SDL_GetAudioDeviceStatus(device)!=PAUSED)
            result = 5;
        SDL_CloseAudioDevice(device);
    }
    SDL_Quit();
    if (SDL_WasInit(0)!=0 || SDL_GetCurrentAudioDriver()!=NULL) return 6;
    if (result) return result;
    return printf("queued=%u remaining=0 closed\n",queued)<0 || fflush(stdout) ? 7 : 0;
}
