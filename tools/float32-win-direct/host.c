#if !defined(_M_X64) || defined(_M_ARM64EC)
#error Native Windows x64 required
#endif
#include <stdio.h>
#include <stdint.h>
#include <io.h>
#include <fcntl.h>
#include <xmmintrin.h>

extern int64_t rnslots(uint32_t row);

int main(void) {
    int64_t results[272];
    for (unsigned i=0;i<272;i++) {
        unsigned saved=_mm_getcsr();
        _mm_setcsr(0xffa1);
        unsigned before=_mm_getcsr();
        results[i]=rnslots(i==271 ? UINT32_MAX : i);
        unsigned after=_mm_getcsr();
        _mm_setcsr(saved);
        if (before!=0xffa1 || after!=before || _mm_getcsr()!=saved) return 1;
    }
    if (_setmode(_fileno(stdout),_O_BINARY)==-1) return 2;
    return fwrite(results,sizeof results,1,stdout)==1 ? 0 : 3;
}
