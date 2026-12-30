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

enum { WAV_HEADER=44, MAX_FRAMES=8192, MAX_WAV=WAV_HEADER+MAX_FRAMES*4 };

static uint32_t le16(const uint8_t *p) {
    return p[0] | ((uint32_t)p[1] << 8);
}
static uint32_t le32(const uint8_t *p) {
    return le16(p) | (le16(p+2) << 16);
}

// Strict subset of the offline codec: only the two test lengths at
// each rate and every generated word must match before SDL is touched.
static int profile(const uint8_t *p, size_t length) {
    if (length < WAV_HEADER || length > MAX_WAV || memcmp(p,"RIFF",4) ||
        le32(p+4)!=length-8 || memcmp(p+8,"WAVEfmt ",8) ||
        le32(p+16)!=16 || le16(p+20)!=1 || le16(p+34)!=16 ||
        memcmp(p+36,"data",4) || le32(p+40)!=length-WAV_HEADER) return 0;
    uint32_t hz=le32(p+24), channels=le16(p+22);
    if ((hz!=44100 && hz!=48000) || (channels!=1 && channels!=2)) return 0;
    uint32_t stride=2*channels, frames=(uint32_t)(length-WAV_HEADER)/stride;
    if (le16(p+32)!=stride || le32(p+28)!=hz*stride ||
        length!=WAV_HEADER+frames*stride || (frames!=hz/100 && frames!=MAX_FRAMES)) return 0;
    for (uint32_t i=0; i<frames; i++) {
        uint32_t word = i==0 ? 32768 : i==1 ? 32767 : i==2 ? 0 : (hz+i*997u)%65536;
        const uint8_t *frame=p+WAV_HEADER+i*stride;
        if (le16(frame)!=word || (channels==2 && le16(frame+2)!=65535-word)) return 0;
    }
    return 1;
}

int main(int argc, char **argv) {
    if (argc!=2) return 2;
    int wav = !strcmp(argv[1],"--dummy-pcm16-only");
    if (!wav && strcmp(argv[1],"--dummy-output-only")) return 2;
    uint8_t packet[MAX_WAV+1];
    size_t length = fread(packet,1,wav ? MAX_WAV+1 : MAX_PACKET+1,stdin);
    if (ferror(stdin) || !feof(stdin) ||
        !(wav ? profile(packet,length) : valid(packet,length))) return 3;

    int result = 4;
    uint32_t device = 0, queued = 0;
    int hz = wav ? (int)le32(packet+24) : 8000;
    unsigned channels = wav ? le16(packet+22) : 1;
    unsigned stride = 2*channels;
    unsigned frames = wav ? (unsigned)(length-WAV_HEADER)/stride : packet[4]*SAMPLES;
    SDL_AudioSpec want = {.freq=hz,.format=S16LE,.channels=channels,.samples=SAMPLES};
    SDL_AudioSpec got = {0};
    if (SDL_setenv("SDL_AUDIODRIVER","dummy",1) || SDL_Init(AUDIO)) goto done;
    const char *driver = SDL_GetCurrentAudioDriver();
    if (!driver || strcmp(driver,"dummy")) goto done;
    device = SDL_OpenAudioDevice(NULL,0,&want,&got,0); // playback, no format changes
    if (!device) goto done;
#ifdef TEST_FORMAT_MISMATCH
    got.freq++; // Test the refusal branch after a real dummy open.
#endif
    if (got.freq!=hz || got.format!=S16LE || got.channels!=channels ||
        got.samples!=SAMPLES || got.size!=stride*SAMPLES || SDL_GetAudioDeviceStatus(device)!=PAUSED ||
        SDL_GetQueuedAudioSize(device)!=0) { result=8; goto done; }
    for (unsigned i=0; i<frames; i+=SAMPLES) {
        unsigned count = frames-i < SAMPLES ? frames-i : SAMPLES;
        const uint8_t *pcm = wav ? packet+WAV_HEADER+i*stride : packet+6+(i/SAMPLES)*(1+BYTES);
        if (SDL_QueueAudio(device,pcm,count*stride)) goto done;
        queued = SDL_GetQueuedAudioSize(device);
        if (queued != (i+count)*stride) goto done;
#ifdef TEST_ABORT_QUEUED
        result=9; goto done;
#endif
    }
    SDL_PauseAudioDevice(device,0);
    uint32_t left = queued;
    for (unsigned poll=0; left && poll<1000; poll++) {
        SDL_Delay(1);
        uint32_t next = SDL_GetQueuedAudioSize(device);
        if (SDL_GetAudioDeviceStatus(device)!=PLAYING || next>left || next%stride) goto done;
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
    if (wav && printf("dummy hz=%d channels=%u frames=%u ",got.freq,(unsigned)got.channels,frames)<0) return 7;
    return printf("queued=%u remaining=0 closed\n",queued)<0 || fflush(stdout) ? 7 : 0;
}
