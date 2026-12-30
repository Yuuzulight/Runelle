// Compile-only comparison with the SDL2 header used by the helpers.
// C11 function-pointer compatibility is stricter than size checks.
#include "sdl2.h"
#define CHECK(fn, result, ...) \
    _Static_assert(_Generic(&(fn), result (SDLCALL *)(__VA_ARGS__): 1, default: 0), #fn)

CHECK(SDL_ClearQueuedAudio, void, uint32_t);
CHECK(SDL_CloseAudioDevice, void, uint32_t);
CHECK(SDL_CreateRenderer, SDL_Renderer *, SDL_Window *, int, uint32_t);
CHECK(SDL_CreateTexture, SDL_Texture *, SDL_Renderer *, uint32_t, int, int, int);
CHECK(SDL_CreateWindow, SDL_Window *, const char *, int, int, int, int, uint32_t);
CHECK(SDL_Delay, void, uint32_t);
CHECK(SDL_DestroyRenderer, void, SDL_Renderer *);
CHECK(SDL_DestroyTexture, void, SDL_Texture *);
CHECK(SDL_DestroyWindow, void, SDL_Window *);
CHECK(SDL_FlushEvent, void, uint32_t);
CHECK(SDL_GetAudioDeviceStatus, SDL_AudioStatus, SDL_AudioDeviceID);
CHECK(SDL_GetCurrentAudioDriver, const char *, void);
CHECK(SDL_GetCurrentVideoDriver, const char *, void);
CHECK(SDL_GetQueuedAudioSize, uint32_t, uint32_t);
CHECK(SDL_GetRendererOutputSize, int, SDL_Renderer *, int *, int *);
CHECK(SDL_GetWindowFromID, SDL_Window *, uint32_t);
CHECK(SDL_GetWindowID, uint32_t, SDL_Window *);
CHECK(SDL_GetWindowSize, void, SDL_Window *, int *, int *);
CHECK(SDL_Init, int, uint32_t);
CHECK(SDL_OpenAudioDevice, uint32_t, const char *, int, const SDL_AudioSpec *, SDL_AudioSpec *, int);
CHECK(SDL_PauseAudioDevice, void, uint32_t, int);
CHECK(SDL_PeepEvents, int, SDL_Event *, int, SDL_eventaction, uint32_t, uint32_t);
CHECK(SDL_PushEvent, int, SDL_Event *);
CHECK(SDL_QueueAudio, int, uint32_t, const void *, uint32_t);
CHECK(SDL_Quit, void, void);
CHECK(SDL_RegisterEvents, uint32_t, int);
CHECK(SDL_RenderClear, int, SDL_Renderer *);
CHECK(SDL_RenderCopy, int, SDL_Renderer *, SDL_Texture *, const SDL_Rect *, const SDL_Rect *);
CHECK(SDL_RenderFillRect, int, SDL_Renderer *, const SDL_Rect *);
CHECK(SDL_RenderPresent, void, SDL_Renderer *);
CHECK(SDL_RenderReadPixels, int, SDL_Renderer *, const SDL_Rect *, uint32_t, void *, int);
CHECK(SDL_RenderSetViewport, int, SDL_Renderer *, const SDL_Rect *);
CHECK(SDL_SetRenderDrawColor, int, SDL_Renderer *, uint8_t, uint8_t, uint8_t, uint8_t);
CHECK(SDL_SetTextureBlendMode, int, SDL_Texture *, SDL_BlendMode);
CHECK(SDL_SetWindowSize, void, SDL_Window *, int, int);
CHECK(SDL_UpdateTexture, int, SDL_Texture *, const SDL_Rect *, const void *, int);
CHECK(SDL_WasInit, uint32_t, uint32_t);
CHECK(SDL_setenv, int, const char *, const char *, int);
