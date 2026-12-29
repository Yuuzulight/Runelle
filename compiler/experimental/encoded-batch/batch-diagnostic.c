#define _POSIX_C_SOURCE 200809L
#include <time.h>
#include <stdlib.h>
#include "scan-host.h"
extern uint32_t classic(const struct input *,struct output *,uint32_t,uint32_t)
    __attribute__((visibility("hidden")));

struct work {
    struct input batch, one[4];
    struct output expected;
    unsigned budget;
};

static unsigned u16(const unsigned char *p) { return p[0]+256u*p[1]; }
static void setup(struct work *w,const unsigned char *src) {
    memcpy(&w->batch,src,528);
    memcpy(&w->expected,src+528,128);
    w->budget=u16(src+656);
    if (!valid(w->batch.data) || src[4]!=4 || w->budget>256) abort();
    unsigned from=16;
    for (unsigned i=0;i<4;i++) {
        unsigned n=u16(src+8+2*i);
        unsigned char *p=w->one[i].data;
        memset(p,0,528);
        memcpy(p,"EB01",4);
        p[4]=1;
        memset(p+8,255,8);
        memcpy(p+8,src+8+2*i,2);
        if (n!=65535) {
            memcpy(p+16,src+from,2*n);
            from+=2*n;
        }
        if (!valid(p)) abort();
    }
}

// Prevalidated single frames, sequentially fold results under one budget.
static void singles(const struct work *w,struct output *out) {
    unsigned left=w->budget;
    unsigned char *p=out->data;
    memset(p,0,128);
    for (unsigned i=0;i<4;i++) {
        struct output item;
        if (classic(w->one+i,&item,left,24)) abort();
        unsigned spent=u16(item.data+10);
        if (spent>left) abort();
        left-=spent;
        if (item.data[4]==2) {
            memset(p+16,0,112);
            p[4]=2;
            p[12]=i;
            p[13]=item.data[13];
            break;
        }
        memcpy(p+16+28*i,item.data+16,28);
    }
    if (!p[4]) { p[4]=1; p[5]=4; }
    memcpy(p,"ER01",4);
    p[6]=24;
    p[8]=w->budget;
    p[9]=w->budget>>8;
    p[10]=w->budget-left;
    p[11]=(w->budget-left)>>8;
}
static void batch(const struct work *w,struct output *out) {
    if (extract(&w->batch,out,w->budget,24)) abort();
}
static uint64_t now(void) {
    struct timespec t;
    if (clock_gettime(CLOCK_MONOTONIC,&t)) abort();
    return (uint64_t)t.tv_sec*1000000000+t.tv_nsec;
}
static double measure(const struct work *w,void (*fn)(const struct work *,struct output *)) {
    enum { reps=32768 };
    struct output out;
    uint64_t sum=0,expected=0;
    for (unsigned i=0;i<128;i++) expected+=w->expected.data[i];
    const uint64_t start=now();
    for (unsigned j=0;j<reps;j++) {
        fn(w,&out);
        sum+=out.data[j%128];
    }
    const uint64_t elapsed=now()-start;
    if (sum!=expected*(reps/128) || memcmp(&out,&w->expected,sizeof out)) abort();
    return (double)elapsed/reps;
}
int main(void) {
    struct work cases[4];
    if (count!=4) return 1;
    for (unsigned i=0;i<count;i++) {
        setup(cases+i,vectors+658*i);
        struct output a,b;
        singles(cases+i,&a);
        batch(cases+i,&b);
        if (memcmp(&a,&b,sizeof a) || memcmp(&a,&cases[i].expected,sizeof a)) return 2;
    }
    puts("case,round,first,singles_ns,batch_ns");
    const char *names[]={"short","full","mixed","late_limit"};
    for (unsigned i=0;i<count;i++) {
        measure(cases+i,batch);
        measure(cases+i,singles);
        for (unsigned r=0;r<6;r++) {
            double a,b;
            if (r%2) { a=measure(cases+i,singles); b=measure(cases+i,batch); }
            else { b=measure(cases+i,batch); a=measure(cases+i,singles); }
            printf("%s,%u,%s,%.3f,%.3f\n",names[i],r+1,r%2?"singles":"batch",a,b);
        }
    }
}
