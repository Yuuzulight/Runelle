// Numeric adaptation of Argos Calendar::key. See README.md and Argos.NOTICE.
#include <stdint.h>
static int days(int y,int m) {
  static const int lengths[]={31,28,31,30,31,30,31,31,30,31,30,31};
  return lengths[m-1]+(m==2 && y%4==0 && (y%100!=0 || y%400==0));
}
// Input is a validated proleptic Gregorian date and any Int32 key.
int64_t pairi32(int32_t v,int32_t k) {
  if (k<37 || k>40) return -(int64_t)v;
  int y=v/512,m=v/32%16,d=v%32;
  int n=d+(k==37?-1:k==38?-7:k==39?1:7);
  if (n<1) {
    if (--m==0) { m=12; --y; }
    n+=days(y,m);
  } else if (n>days(y,m)) {
    n-=days(y,m);
    if (++m==13) {m=1; ++y;}
  }
  return y*512+m*32+n;
}
