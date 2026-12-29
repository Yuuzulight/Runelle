#define _GNU_SOURCE
#include "bench.h"
#include <assert.h>
#include <stdio.h>
#include <time.h>
#include <sched.h>

enum { N=576 };
static frame wire[N], owned[N];
#ifdef FUEL_COMPARE
extern result classic(const unsigned char *) __attribute__((visibility("hidden")));
extern result special(const unsigned char *) __attribute__((visibility("hidden")));
static kernel kernels[] = {classic,extract,special};
static const char *names[] = {"original","grouped","specialized","snapshot"};
#else
static kernel kernels[] = {extract,checked_c,checked_rust};
static const char *names[] = {"runelle","c","rust","snapshot"};
#endif
static volatile uint64_t sink;

static __attribute__((noinline)) int snapshot(const unsigned char *src, size_t size, frame dst) {
    if (size!=264) return -2;
    memcpy(dst,src,264);
    __asm__ volatile("" : : "r"(dst) : "memory");
    uint32_t version;
    int32_t n;
    memcpy(&version,dst,4);
    memcpy(&n,dst+4,4);
    if (version!=1 || n < -1 || n>256) return -2;
    for (int i=n<0?0:n; i<256; ++i) if (dst[8+i]) return -2;
    return n;
}

static uint64_t now(void) {
    struct timespec ts;
    assert(clock_gettime(CLOCK_MONOTONIC_RAW,&ts)==0);
    return (uint64_t)ts.tv_sec*1000000000+ts.tv_nsec;
}

static uint64_t measure(int k,int batches,uint64_t *elapsed) {
    uint64_t sum=0;
    frame tmp;
    uint64_t start=now();
    if (k==3) {
        for (int j=0;j<batches;j++) for (int i=0;i<N;i++)
            { int n=snapshot(wire[i],264,tmp); sum+=n+tmp[8]; }
    } else {
        kernel call=kernels[k];
        for (int j=0;j<batches;j++) for (int i=0;i<N;i++) {
            result r=call(owned[i]);
            sum+=r.counters+(uint64_t)r.value;
        }
    }
    *elapsed=now()-start;
    sink=sum;
    return sum;
}

int main(void) {
    cpu_set_t cpus;
    assert(sched_getaffinity(0,sizeof cpus,&cpus)==0);
    int cpu=0;
    while(cpu<CPU_SETSIZE && !CPU_ISSET(cpu,&cpus)) ++cpu;
    assert(cpu<CPU_SETSIZE);
    CPU_ZERO(&cpus);
    CPU_SET(cpu,&cpus);
    assert(sched_setaffinity(0,sizeof cpus,&cpus)==0);
    uint64_t check=0, host=0;
    for (int i=0;i<N+15;i++) {
        unsigned char raw[265];
        frame copy;
        uint32_t size;
        result expected;
        assert(fread(&size,4,1,stdin)==1 && size<=265);
        assert(fread(raw,1,size,stdin)==size);
        int n=snapshot(raw,size,copy);
        if (i>N) { assert(n==-2); continue; }
        assert(fread(&expected,16,1,stdin)==1);
        if (i==N) {
            assert(n==-1 && expected.value==2147483652 && !expected.counters);
            continue;
        }
        assert(n>=0);
        memcpy(wire[i],raw,264);
        memcpy(owned[i],copy,264);
        for (int k=0;k<3;k++) {
            result r=kernels[k](owned[i]);
            assert(r.value==expected.value && r.counters==expected.counters);
            assert(!memcmp(raw,owned[i],264));
        }
        check+=expected.value+expected.counters;
        host+=n+raw[8];
    }
    assert(getchar()==EOF && !ferror(stdin));
    uint64_t elapsed;
    for(int k=0;k<4;k++) measure(k,16,&elapsed);
    puts("cpu,round,position,mode,calls,elapsed_ns,checksum");
    for(int round=0;round<ROUNDS;round++) for(int pos=0;pos<4;pos++) {
        int k=(round+pos)%4;
#ifdef FUEL_COMPARE
        int batches=k==3?512:128;
#elif defined(GROUPED_COMPARE)
        int batches=256;
#else
        int batches=k==0?64:512;
#endif
        uint64_t sum=measure(k,batches,&elapsed);
        assert(sum==(k==3?host:check)*batches);
        printf("%d,%d,%d,%s,%d,%lu,%lu\n",cpu,round+1,pos+1,names[k],N*batches,elapsed,sum);
    }
}
