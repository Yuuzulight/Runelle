#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
typedef struct {uint32_t version,n; uint8_t b[256];} Frame;
typedef struct {uint64_t word,spent;} Result;
_Static_assert(sizeof(Frame)==264 && sizeof(Result)==16,"ABI");
extern unsigned char text_copy[64];
