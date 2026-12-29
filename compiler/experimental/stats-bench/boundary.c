// Compile only the host helpers. The unused timing main and probes are
// discarded by --gc-sections. No Runelle objects enter this diagnostic.
#define main paired_main
#include "host.c"
#undef main


int main(void) {
    enum { REPS=5000 };
    Result answers[ROWS];
    unsigned char payloads[ROWS][64];
    if (fread(data,sizeof(Raw),ROWS,stdin)!=ROWS) abort();
    for (int i=0;i<ROWS;i++) {
        if (fread(&answers[i],16,1,stdin)!=1 || fread(payloads[i],64,1,stdin)!=1) abort();
        memcpy(text_copy,payloads[i],64);
        consume(answers[i]);
        ready[i]=prepare(data+i);
    }
    puts("round,group,helper,calls,elapsed_ns,ns_per_call,checksum");
    for (int round=1;round<=7;round++) for (int g=0;g<3;g++) for (int side=0;side<2;side++) {
        int input=(round+g+side)%2;
        uint64_t hash=0,start=now();
        for (int j=0;j<REPS;j++) for (int i=g*GROUP;i<(g+1)*GROUP;i++) {
            if (input) {
                Frame f=prepare(data+i);
                hash+=f.n+f.b[0];
            } else {
                memcpy(text_copy,payloads[i],64);
                hash+=consume(answers[i]);
            }
        }
        uint64_t elapsed=now()-start;
        printf("%d,%s,%s,%d,%llu,%.3f,%llu\n",round,
            g==0?"small":g==1?"middle":"large",input?"prepare":"capture_consume",
            REPS*GROUP,(unsigned long long)elapsed,(double)elapsed/(REPS*GROUP),
            (unsigned long long)(hash/REPS));
    }
}
