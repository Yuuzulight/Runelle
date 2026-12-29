#include "abi.h"

// Bounded 256-byte input, count <= 256, sum <= 2304, visits <= 9210.
// Publish each pair only after the full checked block charge.
SCAN(cscan){
    W n=f->n, spent=22, count=0, sum=0;
    if(f->version!=1 || n>256) return UINT32_MAX;
    for(W i=n;i<256;i++) if(f->data[i]) return UINT32_MAX;
    for(W start=0;start<=n;start+=16){
        W len=n-start<16?n-start:16;
        spent+=len==16?426:24+25*len;
        for(W j=0;j<len;j++){
            W x=f->data[start+j];
            if(x>=48){
                spent+=2;
                if(x<=57){ spent+=7; count++; sum+=x-48; }
            }
        }
        if(spent>(W)fuel) return (U)(0x30000u+(W)fuel)<<32;
        history[start/16]=((U)sum<<32)|count;
    }
    return ((U)spent<<32)|count;
}

FORMAT(cformat){
    W spent=args->status&65535, tag=args->status>>16, len=0;
    if(!tag){
        spent+=10;
        if(spent>(W)fuel){ spent=(W)fuel; tag=3; }
    }
    if(!tag){
        for(W i=0;i<65;i++){
            W token=pattern[i];
            if(token==255) break;
            if(token<252){
                if(len>=64) return UINT32_MAX;
                out->data[len++]=(B)token;
            }else{
                W x=token==252?args->n:token==253?args->count:args->sum;
                if(x>INT32_MAX){
                    if(len>=64) return UINT32_MAX;
                    out->data[len++]='-';
                    x=0u-x;
                }
                B temp[10]; W k=0;
                do { temp[k++]=(B)(48+x%10); x/=10; } while(x);
                while(k){
                    if(len>=64) return UINT32_MAX;
                    out->data[len++]=temp[--k];
                }
            }
        }
        if(spent+len>(W)fuel) tag=3;
        else spent+=len;
    }
    if(tag) len=0;
    memset(out->data+len,0,64-len);
    out->spent=spent;
    out->word=tag?0x7fffffffu+tag:len;
    return out->word;
}
