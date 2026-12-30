#define _POSIX_C_SOURCE 200809L
#include "scan.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <inttypes.h>

#ifdef LARGE_BATCH
enum { N=1024, PASSES=256 };
#else
enum { N=256, PASSES=256 };
#endif
extern Result probe256(Snapshot);
extern Result staged(Snapshot,unsigned);
extern Result envelope(Snapshot);
static Snapshot data[N];
extern int prepare(Snapshot *,const uint8_t *,uint32_t);
static uint64_t now(void) {
    struct timespec t;
    if(clock_gettime(CLOCK_MONOTONIC_RAW,&t)) abort();
    return (uint64_t)t.tv_sec*1000000000+t.tv_nsec;
}
static uint64_t digest(Result r) {
    return (uint64_t)r.value*UINT64_C(4294967291)+r.visits;
}
static int verify(void) {
    Snapshot s;
    size_t n;
    while ((n=fread(&s,1,sizeof s,stdin))!=0) {
        if(n!=sizeof s) return 4;
        Snapshot copy=s;
        Result r=read256(s), p=probe256(s), b=staged(s,3);
        if(r.value!=p.value||r.visits!=p.visits||r.visits>10000||
           r.value*3!=b.value||r.visits*3!=b.visits||memcmp(&copy,&s,sizeof s)) return 5;
        if(fwrite(&r,1,sizeof r,stdout)!=sizeof r) return 6;
    }
    return ferror(stdin)!=0;
}
int main(int argc,char **argv) {
    if(argc==1) return puts("ready")<0;
    if(argc!=2) return 1;
    if(!strcmp(argv[1],"verify")) return verify();
    if(strcmp(argv[1],"batch")||fread(data,sizeof data,1,stdin)!=1||getc(stdin)!=EOF) return 2;
    uint64_t sum=0,abi=0,hot=0,warm=0;
    for(unsigned i=0;i<N;i++) {
        if(data[i].length>256) return 3;
        warm+=digest(read256(data[i]));
    }
    uint64_t t0=now();
    for(unsigned j=0;j<PASSES;j++) for(unsigned i=0;i<N;i++)
        sum+=digest(read256(data[i]));
    uint64_t t1=now();
    for(unsigned i=0;i<N;i++) hot+=digest(staged(data[i],PASSES));
    uint64_t t2=now();
    for(unsigned j=0;j<PASSES;j++) for(unsigned i=0;i<N;i++)
        abi+=digest(envelope(data[i]));
    uint64_t t3=now();
    uint64_t copied=0;
    for(unsigned j=0;j<PASSES;j++) for(unsigned i=0;i<N;i++) {
        Snapshot out;
        if(!prepare(&out,data[i].bytes,data[i].length)) return 8;
        copied+=digest((Result){out.length,out.bytes[0]});
    }
    uint64_t t4=now();
    if(copied!=abi) return 9;
    if(sum!=hot||sum!=warm*PASSES) return 7;
    printf("%"PRIu64" %"PRIu64" %"PRIu64" %"PRIu64" %"PRIu64" %"PRIu64"\n",
           sum,abi,t1-t0,t2-t1,t3-t2,t4-t3);
    return 0;
}
