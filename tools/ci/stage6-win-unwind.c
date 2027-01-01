// Windows SDK proof for stage6-debug-windows.runelle only. Never jumps to
// synthetic context PCs. Ask the OS to unwind a copy of each frame state.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

extern long long runelle_stage6_entry(void);
void r6_abort(int reason) { exit(reason ? reason : 1); }

#define CHECK(x) do { if (!(x)) { fprintf(stderr,"unwind check failed at line %d, PC +%u\n", __LINE__, pc); exit(1); } } while (0)
static unsigned checks;

static void check_frame(unsigned start, unsigned end, unsigned pc, unsigned size,
                        unsigned saved, unsigned released, unsigned popped) {
    __declspec(align(16)) DWORD64 stack[128] = {0};
    DWORD64 *fp = stack + 96;
    DWORD64 caller = (DWORD64)(ULONG_PTR)&runelle_stage6_entry;
    DWORD64 ip = caller + start + pc;
    DWORD64 image = 0, establisher = 0;
    PVOID handler = NULL;
    PRUNTIME_FUNCTION fn = RtlLookupFunctionEntry(ip, &image, NULL);
    CONTEXT c = {0};
    CHECK(fn && image + fn->BeginAddress == caller + start);
    CHECK(image + fn->EndAddress == caller + end);
    CHECK(size <= 512 && size >= 272 && size % 16 == 0);
    fp[1] = caller + 9;
    fp[0] = 0x1122;
    fp[-1] = 0x3344;
    fp[-26] = 0x5566; fp[-25] = 0x7788;
    fp[-28] = 0x99aa; fp[-27] = 0xbbcc;
    c.ContextFlags = CONTEXT_FULL;
    c.Rip = ip;
    c.Rbp = pc < 4 || popped ? fp[0] : (DWORD64)(ULONG_PTR)fp;
    c.Rsp = (DWORD64)(ULONG_PTR)fp + ((pc == 0 || popped) ? 8 : 0);
    if (pc >= 11 && !released) c.Rsp -= size;
    // Saved homes have been clobbered in the body and restored before add.
    if (!(saved & 1)) c.Rbx = fp[-1];
    if (!(saved & 2)) { c.Xmm14.Low = fp[-26]; c.Xmm14.High = fp[-25]; }
    if (!(saved & 4)) { c.Xmm15.Low = fp[-28]; c.Xmm15.High = fp[-27]; }
    RtlVirtualUnwind(UNW_FLAG_NHANDLER, image, ip, fn, &c, &handler, &establisher, NULL);
    CHECK(c.Rip == fp[1] && c.Rsp == (DWORD64)(ULONG_PTR)(fp + 2));
    CHECK(c.Rbp == fp[0] && c.Rbx == fp[-1]);
    CHECK(c.Xmm14.Low == fp[-26] && c.Xmm14.High == fp[-25]);
    CHECK(c.Xmm15.Low == fp[-28] && c.Xmm15.High == fp[-27]);
    ++checks;
}

int main(void) {
#include "frame-stops.inc"
    if (runelle_stage6_entry() != 0) return 1;
    printf("Windows unwind checks %u\n", checks);
    return 0;
}
