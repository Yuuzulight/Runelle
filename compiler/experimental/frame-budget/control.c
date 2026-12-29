#include <stdint.h>
#include <string.h>
#ifndef FORMULA
static int32_t high(double d) {
  uint64_t bits;
  memcpy(&bits,&d,8);
  return (int32_t)(bits>>32);
}
#endif
int64_t pairi32(int32_t h,int32_t l) {
#ifdef FORMULA
  uint64_t bits=((uint64_t)(uint32_t)h<<32)|(uint32_t)l;
  double d;
  memcpy(&d,&bits,8);
  if (!(d>0)) return 8;
  if (d>=100) return 20;
  double raw=d/5;
  int n=(int)raw;
  n+=(raw-n>=0.5);
  if (n<8) n=8;
  int cap=(int)(d*2);
  if (cap<1) cap=1;
  return n<cap?n:cap;
#else
  if (h<0) return 8;
  if (h==0) return l==0?8:1;
  if (h>=0x7ff00000) return h==0x7ff00000 && l==0?20:8;
  if (h<high(52.5)) {
    if (h<high(3)) {
      if (h<high(1.5)) return h<high(1)?1:2;
      return h<high(2)?3:h<high(2.5)?4:5;
    }
    if (h<high(4)) return h<high(3.5)?6:7;
    return h<high(42.5)?8:h<high(47.5)?9:10;
  }
  if (h<high(77.5)) {
    if (h<high(62.5)) return h<high(57.5)?11:12;
    return h<high(67.5)?13:h<high(72.5)?14:15;
  }
  if (h<high(87.5)) return h<high(82.5)?16:17;
  return h<high(92.5)?18:h<high(97.5)?19:20;
#endif
}
