// Linux SDL2 ABI subset. This host has the runtime library without headers.
// Opaque handles only. Never use a default video driver or a real display.
#include <stdint.h>
#include <stdio.h>
#include <string.h>

typedef struct SDL_Window SDL_Window;
typedef struct SDL_Renderer SDL_Renderer;
typedef struct SDL_Rect { int x, y, w, h; } SDL_Rect;
extern int SDL_setenv(const char *,const char *,int);
extern int SDL_Init(uint32_t);
extern int SDL_GetRendererOutputSize(SDL_Renderer *,int *,int *);
extern const char *SDL_GetCurrentVideoDriver(void);
extern SDL_Window *SDL_CreateWindow(const char *, int, int, int, int, uint32_t);
extern SDL_Renderer *SDL_CreateRenderer(SDL_Window *, int, uint32_t);
extern int SDL_SetRenderDrawColor(SDL_Renderer *, uint8_t, uint8_t, uint8_t, uint8_t);
extern int SDL_RenderClear(SDL_Renderer *);
extern int SDL_RenderFillRect(SDL_Renderer *, const SDL_Rect *);
extern int SDL_RenderReadPixels(SDL_Renderer *, const SDL_Rect *, uint32_t, void *, int);
extern void SDL_RenderPresent(SDL_Renderer *);
extern void SDL_DestroyRenderer(SDL_Renderer *);
extern void SDL_DestroyWindow(SDL_Window *);
extern uint32_t SDL_WasInit(uint32_t);
extern void SDL_Quit(void);

enum { W=64, H=48, FRAMES=8, RECTS=32, MAX_BYTES=5+FRAMES*(1+7*RECTS),
       SDL_INIT_VIDEO=32, SDL_WINDOW_HIDDEN=8, SDL_RENDERER_SOFTWARE=1, SDL_PIXELFORMAT_RGB24=0x17101803 };

static int valid(const uint8_t *data, size_t length) {
    if (length < 5 || length > MAX_BYTES || memcmp(data,"RDV1",4) ||
        !data[4] || data[4] > FRAMES) return 0;
    size_t p = 5;
    for (unsigned f=0; f<data[4]; ++f) {
        if (p >= length) return 0;
        unsigned count = data[p++];
        if (count > RECTS || length-p < 7*count) return 0;
        for (unsigned i=0; i<count; ++i, p+=7)
            if (!data[p+2] || !data[p+3] || data[p]+data[p+2] > W ||
                data[p+1]+data[p+3] > H) return 0;
    }
    return p == length;
}

int main(int argc, char **argv) {
    if (argc != 2 || strcmp(argv[1],"--dummy-only")) return 2;
    uint8_t data[MAX_BYTES+1];
    size_t length = fread(data,1,sizeof data,stdin);
    if (ferror(stdin) || !feof(stdin) || !valid(data,length)) return 3;

    SDL_Window *window = NULL;
    SDL_Renderer *renderer = NULL;
    static uint8_t rgb[FRAMES][H][W][3];
    int result = 4;
    if (SDL_setenv("SDL_VIDEODRIVER","dummy",1) || SDL_Init(SDL_INIT_VIDEO)) goto done;
    const char *driver = SDL_GetCurrentVideoDriver();
    if (!driver || strcmp(driver,"dummy")) goto done;
    window = SDL_CreateWindow("Runelle",0,0,W,H,SDL_WINDOW_HIDDEN);
    if (!window) goto done;
    renderer = SDL_CreateRenderer(window,-1,SDL_RENDERER_SOFTWARE);
    if (!renderer) goto done;
    int w, h;
    if (SDL_GetRendererOutputSize(renderer,&w,&h) || w != W || h != H) goto done;
    const SDL_Rect area = {0,0,W,H};

    size_t p = 5;
    for (unsigned f=0; f<data[4]; ++f) {
        if (SDL_SetRenderDrawColor(renderer,0,0,0,255) || SDL_RenderClear(renderer)) goto done;
        unsigned count = data[p++];
        for (unsigned i=0; i<count; ++i, p+=7) {
            SDL_Rect rect = {data[p],data[p+1],data[p+2],data[p+3]};
            if (SDL_SetRenderDrawColor(renderer,data[p+4],data[p+5],data[p+6],255) ||
                SDL_RenderFillRect(renderer,&rect)) goto done;
        }
        if (SDL_RenderReadPixels(renderer,&area,SDL_PIXELFORMAT_RGB24,rgb[f],W*3)) goto done;
        SDL_RenderPresent(renderer);
    }
    result = 0;
done:
    if (renderer) SDL_DestroyRenderer(renderer);
    if (window) SDL_DestroyWindow(window);
    SDL_Quit();
    if (SDL_WasInit(0) != 0 || SDL_GetCurrentVideoDriver() != NULL) return 6;
    if (result) return result;
    return fwrite(rgb,sizeof rgb[0],data[4],stdout) == data[4] && !fflush(stdout) ? 0 : 5;
}
