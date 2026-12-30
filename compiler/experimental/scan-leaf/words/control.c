#include "../compare/scan.h"
#ifdef TABLE
#define YES(c) (((c)>=48&&(c)<=57)||((c)>=65&&(c)<=90)||(c)==95||((c)>=97&&(c)<=122))
#define ITEM(c) (2*((c)<48?25:(c)<65?27:(c)<91?19:21)+5*YES(c))
#define ROW(n) ITEM(n),ITEM(n+1),ITEM(n+2),ITEM(n+3),ITEM(n+4),ITEM(n+5),ITEM(n+6),ITEM(n+7)
#define BLOCK(n) ROW(n),ROW(n+8),ROW(n+16),ROW(n+24)
static const unsigned char table[256]={BLOCK(0),BLOCK(32),BLOCK(64),BLOCK(96),
    BLOCK(128),BLOCK(160),BLOCK(192),BLOCK(224)};
#endif
Result read256(Snapshot s) {
    if(s.length>256) return (Result){2147483651,0};
    uint32_t pos=0, visits=7;
    for(uint32_t i=0;i<s.length;i++) {
        if(i!=pos) { visits+=5; continue; }
        unsigned c=s.bytes[i];
#ifdef TABLE
        unsigned t=table[c];
        visits+=t>>1;
        pos+=t&1;
#else
        if(c<65) {
            visits+=c<48?25:27;
            if(c>=48&&c<=57) { visits+=2; pos++; }
        } else if(c<=90) { visits+=21; pos++; }
        else {
            visits+=21;
            if(c==95||(c>=97&&c<=122)) { visits+=2; pos++; }
        }
#endif
    }
    return (Result){pos,visits};
}
