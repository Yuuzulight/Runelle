// Fixed qualification only. Compiled with the local Windows SDK and MSVC.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <fcntl.h>
#include <io.h>
#include "cases.h"

extern uint64_t rnslots(uint32_t);
typedef struct {
    uint64_t lanes[28];  // 8 GPRs, 10 pairs of XMM halves
    uint64_t before, after;
} capture;
extern uint64_t abi_probe(uint32_t, const capture *, capture *);

// Supply a stack-local context at real PCs in the linked function table.
// These records model the instruction boundaries, not an exception dispatch.
static int unwind_frame(DWORD64 start, DWORD64 end) {
    const DWORD64 pcs[] = {start,start+1,start+8,start+16,end-9,end-2,end-1};
#ifdef WIDE_FRAME
    __declspec(align(16)) DWORD64 stack[96] = {0};
    DWORD64 *entry = stack+47;
    const DWORD64 allocation = 288+8;
#else
    __declspec(align(16)) DWORD64 stack[64] = {0};
    DWORD64 *entry = stack+31;
    const DWORD64 allocation = 224+8;
#endif
    const DWORD64 saved = 0x123456789abcde00ULL;
    entry[-1] = saved;
    entry[0] = (DWORD64)&unwind_frame;
    for (unsigned i=0; i<7; ++i) {
        DWORD64 pc=pcs[i],base=0,establisher=0;
        PVOID handler=NULL;
        PRUNTIME_FUNCTION rf=RtlLookupFunctionEntry(pc,&base,NULL);
        if (!rf || base+rf->BeginAddress!=start || base+rf->EndAddress!=end) return 1;
        CONTEXT ctx={0};
        ctx.ContextFlags=CONTEXT_FULL;
        ctx.Rip=pc;
        ctx.Rsp=(DWORD64)entry;
        if (i==1 || i==5) ctx.Rsp-=8;
        if (i>=2 && i<=4) ctx.Rsp-=allocation;
        ctx.Rbp=(i>=3 && i<=5)?(DWORD64)(entry-1):saved;
        if (RtlVirtualUnwind(UNW_FLAG_NHANDLER,base,pc,rf,&ctx,&handler,&establisher,NULL)!=NULL ||
            ctx.Rip!=entry[0] || ctx.Rsp!=(DWORD64)(entry+1) || ctx.Rbp!=saved) {
            fprintf(stderr,"unwind boundary %u failed\n",i);
            return 2;
        }
    }
    return 0;
}

int main(void) {
    const DWORD64 first=(DWORD64)&rnslots;
    for (size_t i=1; i<sizeof bounds/sizeof bounds[0]; ++i) {
        if (unwind_frame(first+bounds[i-1],first+bounds[i])) return 10;
    }
    if (_setmode(_fileno(stdout),_O_BINARY)==-1) return 11;
    for (size_t i=0; i<sizeof fuels/sizeof fuels[0]; ++i) {
        capture seed={0},actual={0};
        for (size_t j=0; j<28; ++j)
            seed.lanes[j]=0x123456789abcdef0ULL ^ ((1+i*28+j)*0x1000100010001ULL);
        uint64_t result=abi_probe(fuels[i],&seed,&actual);
        if (memcmp(seed.lanes,actual.lanes,sizeof seed.lanes)!=0) return 12;
        if (!actual.before || (actual.before&15)!=0 || actual.after!=actual.before) return 13;
        if (fwrite(&result,sizeof result,1,stdout)!=1) return 14;
    }
    return fflush(stdout)!=0;
}
