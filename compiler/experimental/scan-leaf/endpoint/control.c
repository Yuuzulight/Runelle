#include "../compare/scan.h"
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
        visits+=5;
        if(i!=pos) continue;
        unsigned c=s.bytes[i];
        visits+=c<97?14:16;
        if((c>=65&&c<=90)||(c>=97&&c<=122)) { pos=i+1; visits+=2; }
    }
    return (Result){pos,visits};
}
