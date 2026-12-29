#include <stdint.h>
#include <limits.h>
int64_t pairi32(int32_t n,int32_t x){
  if((uint32_t)n>10000u)return INT64_C(2147483650);
  if(n<=3331){
    int32_t delta=n*(n-1)/2; // n<=3331, product <= 11092230.
    if(x<=INT32_MAX-delta)return (int64_t)(x+delta);
  }
  for(int32_t i=0;i<n;i++){
    if(i>=3331)return INT64_C(2147483650);
    if(x>INT32_MAX-i)return INT64_C(2147483648);
    x+=i;
  }
  return (int64_t)x;
}
