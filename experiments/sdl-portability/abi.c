// Compile only. Inherit #254's 38 declaration checks, then cover the
// additional SDL calls in the demo and the platform startup prerequisite.
#include "../sdl2-check.c"
#include <stddef.h>
CHECK(SDL_GetRenderer, SDL_Renderer *, SDL_Window *);
CHECK(SDL_GetVersion, void, SDL_version *);
CHECK(SDL_SetMainReady, void, void);

#define REQUIRE(expr) _Static_assert((expr), #expr)
REQUIRE(sizeof(void *) == 8 && sizeof(int) == 4 && sizeof(size_t) == 8);
REQUIRE(SDL_BYTEORDER == SDL_LIL_ENDIAN);
REQUIRE(sizeof(SDL_version) == 3 && offsetof(SDL_version, patch) == 2);
REQUIRE(sizeof(SDL_Rect) == 16 && offsetof(SDL_Rect, h) == 12);
REQUIRE(sizeof(SDL_AudioDeviceID) == 4 && sizeof(SDL_AudioFormat) == 2);
REQUIRE(offsetof(SDL_AudioSpec, freq) == 0 && offsetof(SDL_AudioSpec, format) == 4);
REQUIRE(offsetof(SDL_AudioSpec, channels) == 6 && offsetof(SDL_AudioSpec, samples) == 8);
REQUIRE(offsetof(SDL_AudioSpec, size) == 12 && offsetof(SDL_AudioSpec, callback) == 16);
REQUIRE(offsetof(SDL_AudioSpec, userdata) == 24 && _Alignof(SDL_AudioSpec) == 8);
REQUIRE(SDL_AUDIO_PAUSED == 2 && SDL_AUDIO_PLAYING == 1 && AUDIO_S16LSB == 0x8010);
REQUIRE(SDL_INIT_AUDIO == 0x10 && SDL_INIT_VIDEO == 0x20);
REQUIRE(SDL_WINDOW_HIDDEN == 8 && SDL_RENDERER_SOFTWARE == 1);
REQUIRE(SDL_TEXTUREACCESS_STATIC == 0 && SDL_BLENDMODE_BLEND == 1);
REQUIRE(SDL_PIXELFORMAT_ABGR8888 == 0x16762004 && SDL_PIXELFORMAT_RGB24 == 0x17101803);
REQUIRE(SDL_PIXELFORMAT_RGBA32 == SDL_PIXELFORMAT_ABGR8888);

#if defined(EXPECT_ARM64) && !defined(__aarch64__)
#error Expected arm64
#endif
#if defined(EXPECT_X64) && !defined(__x86_64__) && !defined(_M_X64)
#error Expected x86_64
#endif
#ifdef EXPECT_WINDOWS
REQUIRE(sizeof(long) == 4);
#ifndef _WIN64
#error Expected Windows x64
#endif
#endif
#ifdef EXPECT_DARWIN
REQUIRE(sizeof(long) == 8);
#ifndef __MACH__
#error Expected Darwin
#endif
#endif

#ifdef BAD_LAYOUT
REQUIRE(offsetof(SDL_AudioSpec, size) == 8);
#endif
#ifdef BAD_SIGNATURE
CHECK(SDL_GetVersion, int, SDL_version *);
#endif
