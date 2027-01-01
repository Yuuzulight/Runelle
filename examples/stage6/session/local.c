// Optional operator-driven Linux acceptance client. Absent from dummy builds.
// No audio is submitted until the operator presses Space in this window.
#include "app.h"
#include "../../../experiments/sdl2.h"
#include <stdio.h>
#include <string.h>

extern int64_t r6_argc(void);
extern uint64_t r6_argv(int64_t);
extern uint64_t r6_alloc(uint64_t);
extern int64_t r6_free(uint64_t);
extern uint8_t *r6_tether_enter(uint64_t, uint64_t *);
extern int64_t r6_tether_exit(uint64_t);
extern uint64_t r6_vheap_live_handles(void);

static int argument(int i, char *out, size_t cap) {
    uint64_t n, h = r6_argv(i);
    const uint8_t *p = r6_tether_enter(h, &n);
    int ok = n && n < cap;
    if (ok) {
        memcpy(out,p,n);
        out[n] = 0;
    }
    r6_tether_exit(h);
    r6_free(h);
    return ok;
}

static int paint(int64_t id, int w, int h, int clicked) {
    if (w < 16 || h < 16 || w > 512 || h > 512) return -1;
    uint64_t dims[] = {(uint64_t)w,(uint64_t)h};
    uint64_t canvas = r6_alloc(16 + dims[0]*dims[1]*4);
    Uint8 *p = r6_tether_enter(canvas,NULL);
    memcpy(p,dims,16);
    for (int i=0; i<w*h; i++) {
        Uint8 *px = p + 16 + 4*i;
        px[0] = clicked ? 240 : 32;
        px[1] = i%w < w/2 ? 165 : 48;
        px[2] = clicked ? 32 : 208;
        px[3] = 255;
    }
    r6_tether_exit(canvas);
    int result = (int)app_present(id,canvas);
    r6_free(canvas);
    return result;
}

// A single 64ms, 500Hz sine at <1% of full scale with short edge ramps.
static int submit(int64_t id) {
    const int wave[] = {0,98,181,237,256,237,181,98,0,-98,-181,-237,-256,-237,-181,-98};
    uint64_t pcm = r6_alloc(1024);
    Uint8 *data = r6_tether_enter(pcm,NULL);
    for (int i=0; i<512; i++) {
        int gain = i < 32 ? i : i > 479 ? 511-i : 32;
        Uint16 sample = (Uint16)(wave[i%16]*gain/32);
        data[i*2] = (Uint8)sample;
        data[i*2+1] = (Uint8)(sample >> 8);
    }
    r6_tether_exit(pcm);
    int result = (int)app_enqueue(id,pcm);
    r6_free(pcm);
    return result || app_start(id);
}

static int interact(int64_t id) {
    int w=256, h=128, clicked=0, resized=0, playing=0, drained=0;
    if (paint(id,w,h,0)) return 4;
    Uint64 start = SDL_GetTicks64(), playback = 0;
    while (SDL_GetTicks64()-start < 20000) {
        int64_t e = app_poll(id);
        if (e < 0) return 4;
        int kind = (int)(e >> 32), a = (int)((e >> 16)&65535), b = (int)(e&65535);
        if (kind == APP_CLOSE) return resized && clicked && drained ? 0 : 5;
        if (kind == APP_KEY && a == SDL_SCANCODE_ESCAPE) return 5;
        if (kind == APP_RESIZE || kind == APP_CLICK) {
            if (kind == APP_RESIZE) {
                w=a;
                h=b;
                if (w!=256 || h!=128) resized=1;
            } else clicked=1;
            if (paint(id,w,h,clicked)) return 4;
        }
        if (kind == APP_KEY && a == SDL_SCANCODE_SPACE && !playing && !drained) {
            if (submit(id)) return 4;
            playback = SDL_GetTicks64();
            playing=1;
        }
        if (playing) {
            int64_t status = app_drain(id,0);
            if (status == 0) {
                playing=0;
                drained=1;
            } else if (status != 2 || SDL_GetTicks64()-playback > 500) return 4;
        }
        SDL_Delay(5);
    }
    return 6;
}

int64_t runelle_stage6_entry(void) {
    char video[16], display[64], audio[16], index[4], name[256];
    if (r6_argc()!=6 || !argument(1,video,sizeof video) || strcmp(video,"--x11") ||
        !argument(2,display,sizeof display) || !argument(3,audio,sizeof audio) ||
        strcmp(audio,"--alsa") || !argument(4,index,sizeof index) ||
        !argument(5,name,sizeof name) || !strcmp(name,"default")) return 2;
    int output=0;
    for (int i=0; index[i]; i++) {
        if (index[i]<'0' || index[i]>'9') return 2;
        output = 10*output + index[i]-'0';
    }
    int64_t id = app_desktop(display,output,name);
    if (id < 1) return 3;
    int result = interact(id);
    int64_t cancelled = app_cancel(id);
    if (app_close(id) || cancelled || r6_vheap_live_handles()) return 7;
    if (!result) puts("Resize, click, queue drain and close completed");
    return result;
}
