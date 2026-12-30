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

typedef struct SDL_Renderer SDL_Renderer;
typedef struct SDL_Rect { int x,y,w,h; } SDL_Rect;
extern void SDL_SetWindowSize(SDL_Window *,int,int);
extern void SDL_GetWindowSize(SDL_Window *,int *,int *);
extern SDL_Window *SDL_GetWindowFromID(uint32_t);
extern SDL_Renderer *SDL_CreateRenderer(SDL_Window *,int,uint32_t);
extern void SDL_DestroyRenderer(SDL_Renderer *);
extern int SDL_GetRendererOutputSize(SDL_Renderer *,int *,int *);
extern int SDL_RenderSetViewport(SDL_Renderer *,const SDL_Rect *);
extern int SDL_SetRenderDrawColor(SDL_Renderer *,uint8_t,uint8_t,uint8_t,uint8_t);
extern int SDL_RenderClear(SDL_Renderer *);
extern int SDL_RenderFillRect(SDL_Renderer *,const SDL_Rect *);
extern int SDL_RenderReadPixels(SDL_Renderer *,const SDL_Rect *,uint32_t,void *,int);
extern void SDL_RenderPresent(SDL_Renderer *);
extern void SDL_FlushEvent(uint32_t);

enum { VIDEO=32, HIDDEN=8, SOFTWARE=1, GETEVENT=2, ABGR8888=0x16762004,
       RESIZE=1, CLOSE=2, MAX_EVENTS=8, MAX_PIXELS=24576 };

static int valid(const uint8_t *data,size_t n) {
    if (n<5 || memcmp(data,"RDR1",4) || data[4]<2 || data[4]>MAX_EVENTS ||
        n!=5u+4u*data[4]) return 0;
    unsigned remaining=MAX_PIXELS;
    for (int i=0;i<data[4];i++) {
        const uint8_t *p=data+5+4*i;
        if (p[0]!=i) return 0;
        if (i==data[4]-1) return p[1]==CLOSE && !p[2] && !p[3];
        unsigned w=p[2], h=p[3];
        if (p[1]!=RESIZE || !w || !h || w>128 || h>128 ||
            w*h>8192 || w*h>remaining) return 0;
        remaining-=w*h;
    }
    return 0;
}

static int32_t code(const uint8_t *p) {
    return p[0]*16777216 + p[1]*65536 + p[2]*256 + p[3];
}

int main(int argc,char **argv) {
    if (argc!=3 || strcmp(argv[1],"--dummy-video") || strcmp(argv[2],"--synthetic-events"))
        return 2;
    uint8_t input[5+4*MAX_EVENTS+1];
    size_t n=fread(input,1,sizeof input,stdin);
    if (ferror(stdin) || !feof(stdin) || !valid(input,n)) return 3;

    static uint8_t pixels[4*MAX_PIXELS];
    size_t used=0;
    SDL_Window *window=NULL;
    SDL_Renderer *renderer=NULL;
    uint32_t id=0,kind=0;
    int result=4;
    if (SDL_setenv("SDL_VIDEODRIVER","dummy",1) || SDL_Init(VIDEO)) goto done;
    const char *driver=SDL_GetCurrentVideoDriver();
    if (!driver || strcmp(driver,"dummy")) goto done;
    window=SDL_CreateWindow("Runelle",0,0,64,48,HIDDEN);
    if (!window) goto done;
    id=SDL_GetWindowID(window);
    kind=SDL_RegisterEvents(1);
    if (!id || kind<0x8000 || kind>=0xffff) goto done;
    renderer=SDL_CreateRenderer(window,-1,SOFTWARE);
    if (!renderer) goto done;
    for (int i=0;i<input[4];i++) {
        SDL_Event ev={0};
        ev.user.type=kind;
        ev.user.windowID=id;
        ev.user.code=code(input+5+4*i);
        if (SDL_PushEvent(&ev)!=1) goto done;
    }
    SDL_Event ev={0};
    for (int i=0;i<input[4];i++) {
        if (SDL_PeepEvents(&ev,1,GETEVENT,kind,kind)!=1 || ev.type!=kind ||
            ev.user.windowID!=id || ev.user.data1 || ev.user.data2 ||
            ev.user.code!=code(input+5+4*i)) goto done;
        if (((ev.user.code>>16)&255)==CLOSE) break;
        int w=(ev.user.code>>8)&255, h=ev.user.code&255;
        SDL_SetWindowSize(window,w,h);
        int x=0,y=0;
        SDL_GetWindowSize(window,&x,&y);
        if (x!=w || y!=h || SDL_GetRendererOutputSize(renderer,&x,&y) ||
            x!=w || y!=h || SDL_RenderSetViewport(renderer,NULL)) goto done;
        SDL_Rect right={w/2,0,w-w/2,h}, bottom={0,h-1,w,1};
        if (SDL_SetRenderDrawColor(renderer,10+i,20,30,255) || SDL_RenderClear(renderer) ||
            SDL_SetRenderDrawColor(renderer,40,50+i,60,255) || SDL_RenderFillRect(renderer,&right) ||
            SDL_SetRenderDrawColor(renderer,70,80,90+i,255) || SDL_RenderFillRect(renderer,&bottom)) goto done;
        // ABGR8888 stores bytes R,G,B,A on Linux x64. Read only our renderer.
        SDL_Rect area={0,0,w,h};
        if (SDL_RenderReadPixels(renderer,&area,ABGR8888,pixels+used,4*w)) goto done;
        used+=4*w*h;
        SDL_RenderPresent(renderer);
#ifdef TEST_ABORT_FRAME
        result=8;
        goto done;
#endif
    }
    if (SDL_PeepEvents(&ev,1,GETEVENT,kind,kind)!=0) goto done;
    result=0;
done:
    if (kind>=0x8000 && kind<0xffff) {
        SDL_FlushEvent(kind);
        SDL_Event pending={0};
        if (SDL_PeepEvents(&pending,1,GETEVENT,kind,kind)!=0) result=5;
    }
    if (renderer) SDL_DestroyRenderer(renderer);
    if (window) SDL_DestroyWindow(window);
    if (id && SDL_GetWindowFromID(id)) result=5;
    SDL_Quit();
    if (SDL_WasInit(0) || SDL_GetCurrentVideoDriver()) return 6;
    if (result) return result;
    return fwrite(pixels,1,used,stdout)!=used || fflush(stdout) ? 7 : 0;
}
