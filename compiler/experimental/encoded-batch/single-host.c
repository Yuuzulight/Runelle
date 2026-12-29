#include "scan-host.h"

int main(void) {
    if (!count || count>12000) return 2;
    struct guarded g;
    memset(&g,0xa5,sizeof g);
    for (unsigned i=0;i<count;i++) {
        const unsigned char *p=vectors+536*i;
        struct input in;
        uint32_t budget,cap;
        memcpy(&in,p,sizeof in);
        memcpy(&budget,p+528,4);
        memcpy(&cap,p+532,4);
        memset(&g.out,0xa5,sizeof g.out);
        uint32_t status=2;
        if (valid(in.data)) {
            status=extract(&in,&g.out,budget,cap);
            if (status>1) return 3;
#ifdef RESET_CHECK
            // Reuse the same output with a different budget, then replay.
            struct output original=g.out;
            uint32_t other=extract(&in,&g.out,budget?0:256,cap);
            if (other>1 || extract(&in,&g.out,budget,cap)!=status ||
                memcmp(&original,&g.out,sizeof original)) return 7;
#endif
        } else memset(&g.out,0,sizeof g.out);
        if (memcmp(&in,p,sizeof in)) return 4;
        for (unsigned j=0;j<17;j++) if (g.left[j]!=0xa5 || g.right[j]!=0xa5) return 5;
        if (putchar((int)status)==EOF || fwrite(&g.out,sizeof g.out,1,stdout)!=1) return 6;
    }
    return 0;
}
