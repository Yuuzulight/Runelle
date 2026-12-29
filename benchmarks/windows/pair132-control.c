#include <stdint.h>
#include <limits.h>
int64_t pairi32(int32_t n,int32_t x){
  if((uint32_t)n>10000u)return INT64_C(2147483650);
  for(int32_t i=0;i<n;i++){
    if(i>=1427)return INT64_C(2147483650);
    if(x>=0){
      if(x>INT32_MAX-i)return INT64_C(2147483648);
      x+=i;
    }else{
      if(x==INT32_MIN)return INT64_C(2147483648);
      x-=1;
    }
  }
  return (int64_t)x;
}
