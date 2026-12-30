#include <stdint.h>
int64_t pairi32(int32_t x,int32_t i) {
    int32_t rest=x,width=x<=0;
    if (x!=0) for(int j=0;j<10;j++) {
        if(rest) {rest/=10; width++;}
    }
    if(i<0 || i>=width) return -1;
    if(!i && x<0) return 45;
    for(int j=width-1-i;j>0;j--) x/=10;
    int32_t r=x%10;
    return 48+(r<0?-r:r);
}
