#include <stdint.h>
int64_t pairi32(int32_t a, int32_t b) {
  if (b<1 || b>255 || a<b || a>8192) return -1;
  uint32_t q=(uint32_t)a/(uint32_t)b;
#ifdef FORMULA
  return q<4 ? 0 : 30-__builtin_clz(q);
#else
  if (q<128) {
    if (q<16) return q<4 ? 0 : q<8 ? 1 : 2;
    return q<32 ? 3 : q<64 ? 4 : 5;
  }
  if (q<1024) return q<256 ? 6 : q<512 ? 7 : 8;
  if (q<4096) return q<2048 ? 9 : 10;
  return q<8192 ? 11 : 12;
#endif
}
