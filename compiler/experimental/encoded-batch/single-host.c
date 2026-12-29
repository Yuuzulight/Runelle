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

int main(void) {
    if (!count || count>12000) return 2;
    for (unsigned i=0;i<count;i++) {
        const unsigned char *p=vectors+536*i;
        struct input in;
        struct guarded g;
        uint32_t budget,cap;
        memcpy(&in,p,sizeof in);
        memcpy(&budget,p+528,4);
        memcpy(&cap,p+532,4);
        memset(&g,0xa5,sizeof g);
        uint32_t status=2;
        if (valid(in.data)) {
            status=extract(&in,&g.out,budget,cap);
            if (status>1) return 3;
        } else memset(&g.out,0,sizeof g.out);
        if (memcmp(&in,p,sizeof in)) return 4;
        for (unsigned j=0;j<17;j++) if (g.left[j]!=0xa5 || g.right[j]!=0xa5) return 5;
        if (putchar((int)status)==EOF || fwrite(&g.out,sizeof g.out,1,stdout)!=1) return 6;
    }
    return 0;
}
