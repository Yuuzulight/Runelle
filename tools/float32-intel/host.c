#if !defined(__APPLE__) || !defined(__x86_64__)
#error Requires native Intel macOS
#endif
#include <stdio.h>
#include <stdint.h>
#include <xmmintrin.h>

extern int64_t guard(uint32_t row);

int main(void) {
    int64_t results[272];
    for (unsigned i=0;i<272;i++) {
        unsigned saved=_mm_getcsr();
        _mm_setcsr(0xffa1);
        unsigned before=_mm_getcsr();
        results[i]=guard(i==271 ? UINT32_MAX : i);
        unsigned after=_mm_getcsr();
        _mm_setcsr(saved);
        if (before!=0xffa1 || after!=before || _mm_getcsr()!=saved) return 1;
    }
    return fwrite(results,sizeof results,1,stdout)==1 ? 0 : 3;
}
