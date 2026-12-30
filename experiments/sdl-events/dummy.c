// Linux x64 SDL2 ABI subset. Only the registered private event type is read.
#include <stdint.h>
#include <stdio.h>
#include <string.h>

typedef struct SDL_Window SDL_Window;
typedef struct SDL_UserEvent {
    uint32_t type, timestamp, windowID;
    int32_t code;
    void *data1, *data2;
} SDL_UserEvent;
typedef union SDL_Event {
    uint32_t type;
    SDL_UserEvent user;
    uint8_t padding[56];
} SDL_Event;
_Static_assert(sizeof(SDL_Event)==56 && sizeof(SDL_UserEvent)==32,"SDL2 x64 ABI");
extern int SDL_setenv(const char *,const char *,int);
extern int SDL_Init(uint32_t);
extern const char *SDL_GetCurrentVideoDriver(void);
extern SDL_Window *SDL_CreateWindow(const char *,int,int,int,int,uint32_t);
extern uint32_t SDL_GetWindowID(SDL_Window *);
extern void SDL_DestroyWindow(SDL_Window *);
extern uint32_t SDL_RegisterEvents(int);
extern int SDL_PushEvent(SDL_Event *);
extern int SDL_PeepEvents(SDL_Event *,int,int,uint32_t,uint32_t);
extern uint32_t SDL_WasInit(uint32_t);
extern void SDL_Quit(void);

enum { VIDEO=32, HIDDEN=8, GETEVENT=2, MAX_EVENTS=8, CLOSE=3 };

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
    if (SDL_setenv("SDL_VIDEODRIVER","dummy",1) || SDL_Init(VIDEO)) goto done;
    const char *driver=SDL_GetCurrentVideoDriver();
    if (!driver || strcmp(driver,"dummy")) goto done;
    window=SDL_CreateWindow("Runelle",0,0,64,48,HIDDEN);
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
        if (SDL_PeepEvents(&ev,1,GETEVENT,kind,kind)!=1 || ev.type!=kind ||
            ev.user.windowID!=id || ev.user.data1 || ev.user.data2 ||
            ev.user.code!=256*i+input[5+i]) goto done;
        output[2*i]=(uint8_t)(ev.user.code>>8);
        output[2*i+1]=(uint8_t)ev.user.code;
    }
    if (SDL_PeepEvents(&ev,1,GETEVENT,kind,kind)!=0) goto done;
    result=0;
done:
    if (window) SDL_DestroyWindow(window);
    SDL_Quit();
    if (SDL_WasInit(0) || SDL_GetCurrentVideoDriver()) return 5;
    if (result) return result;
    return fwrite(output,2,input[4],stdout)!=input[4] || fflush(stdout) ? 6 : 0;
}
