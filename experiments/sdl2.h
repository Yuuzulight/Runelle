#ifndef RUNELLE_EXPERIMENTS_SDL2_H
#define RUNELLE_EXPERIMENTS_SDL2_H

// Use SDL's own records, calling conventions, enum types and prototypes.
// The launchers still require Linux x64 and force the dummy drivers.
#define SDL_MAIN_HANDLED
#if __has_include(<SDL2/SDL.h>)
#include <SDL2/SDL.h>
#else
#include "sdl2-2.32.4/include/SDL.h"
#endif
#if SDL_MAJOR_VERSION != 2 || SDL_MINOR_VERSION != 32 || SDL_PATCHLEVEL != 4
#error "The dummy qualification requires SDL2 2.32.4 headers"
#endif

_Static_assert(sizeof(SDL_AudioSpec) == 32, "expected SDL2 x64 audio ABI");
_Static_assert(sizeof(SDL_Event) == 56 && sizeof(SDL_UserEvent) == 32, "expected SDL2 x64 event ABI");
#endif
