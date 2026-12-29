// Trusted fixed synthetic frames only. No foreign inputs, pointers or code.
#include <stdint.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>

struct input { unsigned char data[528]; };
struct output { unsigned char data[128]; };
struct guarded { unsigned char before[17]; struct output out; unsigned char after[17]; };
_Static_assert(sizeof(struct input)==528 && sizeof(struct output)==128,"record size");
_Static_assert(offsetof(struct guarded,out)==17 && offsetof(struct guarded,after)==145,"guards");
extern uint32_t extract(const struct input *,struct output *,uint32_t,uint32_t)
    __attribute__((visibility("hidden")));

static int check(const struct input *in) {
    static const unsigned char header[16]={'E','B','0','1',1,0,0,0,4,0,255,255,255,255,255,255};
    if (memcmp(in->data,header,16)) return 0;
    for (int i=24;i<528;i++) if (in->data[i]) return 0;
    return 1;
}

int main(void) {
    const char *cases[]={"AAAA","QUJD","ZZZZ","!ABC","A!BC","AB!C","ABC!","aBCD"};
    const uint32_t budgets[]={0,1,2,3,4,5,256};
    struct guarded g;
    for (size_t k=0;k<sizeof cases/sizeof *cases;k++) {
        struct input in={{'E','B','0','1',1,0,0,0,4,0,255,255,255,255,255,255}};
        for (int i=0;i<4;i++) in.data[16+2*i]=(unsigned char)cases[k][i];
        if (!check(&in)) return 2;
        struct input original=in;
        for (unsigned cap=0;cap<=24;cap++) for (size_t j=0;j<sizeof budgets/sizeof *budgets;j++) {
            memset(&g,0xa5,sizeof g);
            const uint32_t status=extract(&in,&g.out,budgets[j],cap);
            if (status>1 || memcmp(&in,&original,sizeof in)) return 3;
            for (unsigned i=0;i<17;i++)
                if (g.before[i]!=0xa5 || g.after[i]!=0xa5) return 4;
            if (putchar((int)status)==EOF || fwrite(&g.out,sizeof g.out,1,stdout)!=1) return 5;
        }
    }
    return 0;
}
