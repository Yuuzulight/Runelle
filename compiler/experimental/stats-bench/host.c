#define _POSIX_C_SOURCE 200809L
#include "common.h"
#include <time.h>

unsigned char text_copy[64];
typedef Result (*Entry)(uint32_t,Frame);
extern Result probe(uint32_t,Frame), probe_c(uint32_t,Frame), probe_rust(uint32_t,Frame);
#ifdef SINGLE_IMPL
static Entry entries[]={probe};
#else
static Entry entries[]={probe,probe_c,probe_rust};
#endif
enum { IMPLEMENTATIONS=sizeof entries / sizeof entries[0] };
enum { GROUP=12, ROWS=36, CUTS=16 };
typedef struct {uint32_t n; uint8_t b[256];} Raw;
static Raw data[ROWS];
static Frame ready[ROWS];

static uint64_t now(void) {
    struct timespec t;
    if (clock_gettime(CLOCK_MONOTONIC_RAW,&t)) abort();
    return 1000000000ull*t.tv_sec+t.tv_nsec;
}

static int valid(const Frame *f) {
    if (f->version!=1 || f->n>256) return 0;
    for (unsigned i=f->n;i<256;i++) if (f->b[i]) return 0;
    return 1;
}
__attribute__((noinline)) static Frame prepare(const Raw *r) {
    if (r->n>256) abort();
    Frame f={1,r->n,{0}};
    memcpy(f.b,r->b,r->n);
    // Keep the validation boundary visible even with an optimizing compiler.
    __asm__ volatile("" : "+m"(f));
    if (!valid(&f)) abort();
    return f;
}
__attribute__((noinline)) static uint64_t consume(Result r) {
    unsigned char owned[64];
    memcpy(owned,text_copy,64);
    __asm__ volatile("" : "+m"(owned));
    if (!r.word || r.word>64 || r.spent<=r.word || r.spent>10000) abort();
    uint64_t hash=r.word+r.spent;
    for (unsigned i=0;i<r.word;i++) {
        if (owned[i]<32 || owned[i]>126) abort(); // statistics is printable ASCII
        hash+=owned[i];
    }
    for (unsigned i=r.word;i<64;i++) if (owned[i]) abort();
    return hash;
}
static uint64_t timed(Entry fn,int group,int full,int repeats) {
    uint64_t hash=0;
    for (int j=0;j<repeats;j++) for (int i=group*GROUP;i<(group+1)*GROUP;i++) {
        Result r=full?fn(10000,prepare(data+i)):fn(10000,ready[i]);
        hash+=full?consume(r):r.spent+r.word+text_copy[0];
    }
    return hash;
}

int main(int argc,char **argv) {
    if (argc==1) return 0;
    if (fread(data,sizeof(Raw),ROWS,stdin)!=ROWS) abort();
    for (int i=0;i<ROWS;i++) ready[i]=prepare(data+i);
    if (argc==2) {
        Frame bad={2,0,{0}};
        if (valid(&bad)) abort();
        bad.version=1;bad.n=257;
        if (valid(&bad)) abort();
        bad.n=255;bad.b[255]=1;
        if (valid(&bad)) abort();
        for (int i=0;i<ROWS;i++) for (int j=0;j<CUTS;j++) {
            uint32_t fuel;
            if (fread(&fuel,4,1,stdin)!=1 || fuel>10000) abort();
            for (unsigned k=0;k<IMPLEMENTATIONS;k++) {
                memset(text_copy,0xff,64);
                Result r=entries[k](fuel,ready[i]);
                if (fuel==10000) consume(r);
                if (fwrite(&r,16,1,stdout)!=1 || fwrite(text_copy,64,1,stdout)!=1) abort();
            }
        }
        return 0;
    }
    if (argc!=5) abort();
    int impl=atoi(argv[1]),g=atoi(argv[2]),mode=atoi(argv[3]),n=atoi(argv[4]);
    if ((unsigned)impl>=IMPLEMENTATIONS || (unsigned)g>2 || (unsigned)mode>1 || n<1 || n>100000) abort();
    uint64_t warm=timed(entries[impl],g,mode,12);
    uint64_t start=now();
    uint64_t hash=timed(entries[impl],g,mode,n);
    uint64_t elapsed=now()-start;
    if (hash*12!=warm*n) abort();
    printf("%llu %llu\n",(unsigned long long)elapsed,(unsigned long long)(hash/n));
    return 0;
}
