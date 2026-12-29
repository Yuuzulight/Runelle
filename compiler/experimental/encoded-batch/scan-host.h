// Fixed, read-only synthetic vectors supplied at link time only.
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <stddef.h>

struct input { unsigned char data[528]; };
struct output { unsigned char data[128]; };
struct guarded { unsigned char left[17]; struct output out; unsigned char right[17]; };
_Static_assert(sizeof(struct input)==528 && sizeof(struct output)==128,"frame sizes");
_Static_assert(offsetof(struct guarded,out)==17 && offsetof(struct guarded,right)==145,"guards");
extern uint32_t extract(const struct input *,struct output *,uint32_t,uint32_t)
    __attribute__((visibility("hidden")));
extern const unsigned char vectors[];
extern const uint32_t count;

static int valid(const unsigned char *p) {
    if (memcmp(p,"EB01",4) || p[4]>4 || p[5] || p[6] || p[7]) return 0;
    size_t used=0;
    for (unsigned i=0;i<4;i++) {
        unsigned n=p[8+i*2]+256u*p[9+i*2];
        if (n==65535) continue;
        if (i>=p[4] || n>128 || n>256-used) return 0;
        used+=n;
    }
    for (size_t j=16+2*used;j<528;j++) if (p[j]) return 0;
    return 1;
}
