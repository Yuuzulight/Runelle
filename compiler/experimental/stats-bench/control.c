#include "common.h"
#include <limits.h>

static int add(int a,int b) {
    int out;
    if (__builtin_add_overflow(a,b,&out)) abort(); // unreachable for 256 bytes
    return out;
}

Result checked_c(unsigned fuel, Frame input) {
    int n=input.n,count=0,sum=0;
    if (input.version!=1 || input.n>256 || fuel>10000) abort();
    unsigned spent=0,slots=4096;
    char text[64]={0};
    memset(text_copy,0,64);
    // All operations in each charge are total under the checked input bound.
    #define PAY(cost) do { spent+=(cost); if (spent>fuel) return (Result){2147483650u,fuel}; } while(0)
    PAY(22);
    for (int start=0;start<=n;start+=16) {
        int block=n-start>=16?16:n-start;
        PAY(block==16?16:14);
        int sample[16],kept[16],values[16],k=0;
        for (int i=0;i<block;i++) {
            PAY(13);
            int pos=add(start,i);
            if (pos>=n || i>=16 || slots<(unsigned)i+1) abort();
            sample[i]=input.b[pos];
            slots-=i+1;
        }
        for (int i=0;i<block;i++) {
            int x=sample[i];
            PAY(x<48?12:14);
            if (48<=x && x<58) {
                if (!slots || k>=16) abort();
                slots--;
                kept[k++]=x;
            }
        }
        for (int i=0;i<k;i++) {
            PAY(4);
            if (!slots) abort();
            slots--;
            values[i]=add(kept[i],-48);
        }
        PAY(10);
        count=add(count,k);
        for (int i=0;i<k;i++) {
            PAY(3);
            sum=add(sum,values[i]);
        }
    }
    PAY(10);
    int length=snprintf(text,sizeof text,"bytes=%d digits=%d digitSum=%d",n,count,sum);
    if (length<0 || length>=64) abort();
    if (spent+length>fuel) return (Result){2147483650u,spent};
    memcpy(text_copy,text,64);
    return (Result){length,spent+length};
}
