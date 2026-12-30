#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include "../sdl2.h"

enum { MAX_EVENTS=8, CLOSE=3 };

static int valid(const uint8_t *p,size_t n) {
    if (n<6 || memcmp(p,"RDE1",4) || p[4]<1 || p[4]>MAX_EVENTS || n!=5u+p[4])
        return 0;
    for (size_t i=5; i<n; i++) {
        if (p[i]<1 || p[i]>CLOSE || (p[i]==CLOSE)!=(i==n-1)) return 0;
    }
    return 1;
}

int main(int argc,char **argv) {
    if (argc!=3 || strcmp(argv[1],"--dummy-video") || strcmp(argv[2],"--synthetic-events"))
        return 2;
    uint8_t input[5+MAX_EVENTS+1], output[2*MAX_EVENTS];
    size_t n=fread(input,1,sizeof input,stdin);
    if (ferror(stdin) || !feof(stdin) || !valid(input,n)) return 3;

    SDL_Window *window=NULL;
    int result=4;
    if (SDL_setenv("SDL_VIDEODRIVER","dummy",1) || SDL_Init(SDL_INIT_VIDEO)) goto done;
    const char *driver=SDL_GetCurrentVideoDriver();
    if (!driver || strcmp(driver,"dummy")) goto done;
    window=SDL_CreateWindow("Runelle",0,0,64,48,SDL_WINDOW_HIDDEN);
    if (!window) goto done;
    uint32_t id=SDL_GetWindowID(window), kind=SDL_RegisterEvents(1);
    if (!id || kind<0x8000 || kind>=0xffff) goto done;
    for (int i=0;i<input[4];i++) {
        SDL_Event ev={0};
        ev.user.type=kind;
        ev.user.windowID=id;
        ev.user.code=256*i+input[5+i];
        if (SDL_PushEvent(&ev)!=1) goto done;
    }
    // No pumping, polling or reading other event ranges. Use only the
    // sequence and action carried by the returned event, never its clock.
    SDL_Event ev={0};
    for (int i=0;i<input[4];i++) {
        if (SDL_PeepEvents(&ev,1,SDL_GETEVENT,kind,kind)!=1 || ev.type!=kind ||
            ev.user.windowID!=id || ev.user.data1 || ev.user.data2 ||
            ev.user.code!=256*i+input[5+i]) goto done;
        output[2*i]=(uint8_t)(ev.user.code>>8);
        output[2*i+1]=(uint8_t)ev.user.code;
    }
    if (SDL_PeepEvents(&ev,1,SDL_GETEVENT,kind,kind)!=0) goto done;
    result=0;
done:
    if (window) SDL_DestroyWindow(window);
    SDL_Quit();
    if (SDL_WasInit(0) || SDL_GetCurrentVideoDriver()) return 5;
    if (result) return result;
    return fwrite(output,2,input[4],stdout)!=input[4] || fflush(stdout) ? 6 : 0;
}
