#include "../compare/scan.h"
#ifdef TABLE
#define ITEM(c) ((c)<48?28*256+255:(c)<58?35*256+(c)-48:30*256+255)
#define ROW(n) ITEM(n),ITEM(n+1),ITEM(n+2),ITEM(n+3),ITEM(n+4),ITEM(n+5),ITEM(n+6),ITEM(n+7)
#define BLOCK(n) ROW(n),ROW(n+8),ROW(n+16),ROW(n+24)
static const uint16_t table[256]={BLOCK(0),BLOCK(32),BLOCK(64),BLOCK(96),
    BLOCK(128),BLOCK(160),BLOCK(192),BLOCK(224)};
#endif
Result read256(Snapshot s) {
    if(s.length>256) return (Result){2147483651,0};
    if(!s.length) return (Result){1,6};
    int32_t value=0;
    uint32_t visits=9;
    for(uint32_t i=0;i<s.length;i++) {
        if(value>0) { visits+=5; continue; }
        int32_t c=s.bytes[i];
#ifdef TABLE
        unsigned t=table[c];
        visits+=t>>8;
        int32_t digit=t&255, product;
        if(digit==255) { value=1; continue; }
#else
        if(c<48||c>=58) {
            visits+=c<48?28:30;
            value=1;
            continue;
        }
        int32_t digit=c-48, product;
        visits+=35;
#endif
        if(__builtin_mul_overflow(value,10,&product)) return (Result){2147483648,visits};
        visits++;
        if(__builtin_sub_overflow(product,digit,&value)) return (Result){2147483648,visits};
    }
    return (Result){value,visits};
}
