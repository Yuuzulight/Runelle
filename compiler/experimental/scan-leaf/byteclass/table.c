#include "../compare/scan.h"
#define ITEM(c) (2*((c)<97?19:21)+5*(((c)>=65&&(c)<=90)||((c)>=97&&(c)<=122)))
#define ROW(n) ITEM((n)+0),ITEM((n)+1),ITEM((n)+2),ITEM((n)+3),ITEM((n)+4),ITEM((n)+5),ITEM((n)+6),ITEM((n)+7),ITEM((n)+8),ITEM((n)+9),ITEM((n)+10),ITEM((n)+11),ITEM((n)+12),ITEM((n)+13),ITEM((n)+14),ITEM((n)+15)
static const unsigned char table[256]={ROW(0),ROW(16),ROW(32),ROW(48),ROW(64),ROW(80),ROW(96),ROW(112),ROW(128),ROW(144),ROW(160),ROW(176),ROW(192),ROW(208),ROW(224),ROW(240)};
Result read256(Snapshot s) {
    if(s.length>256) return (Result){2147483651,0};
    uint32_t pos=0, visits=9;
    for(uint32_t i=0;i<s.length;i++) {
        visits+=5;
        if(i!=pos) continue;
        unsigned c=s.bytes[i];
        visits+=c<48?10:12;
        if(c>=48&&c<58) { pos=i+1; visits+=2; }
    }
    for(uint32_t i=0;i<s.length;i++) {
        if(i!=pos) { visits+=5; continue; }
        unsigned t=table[s.bytes[i]];
        visits+=t>>1;
        pos+=t&1;
    }
    return (Result){pos,visits};
}
