#include "scan.h"
// Loop visits include the inactive tail after the first failed test.
Result read256(Snapshot data) {
    if (data.length > 256) return (Result){2147483651,0};
    uint32_t width=0, fuel=8;
    for (uint32_t i=0; i<data.length; i++) {
        fuel+=5; // if eq(width,i)
        if (width!=i) { fuel++; continue; }
        fuel+=5; // if, call, byte, input, i
        unsigned c=data.bytes[i];
        if (c<48) { fuel+=6; continue; }
        fuel+=7;
        if (c<58) {
            ++width;
            fuel+=7;
        } else fuel++;
    }
    if (data.length==0) return (Result){0,fuel+7};
    if (width==0) return (Result){-1,fuel+18};
    return (Result){width,fuel+14};
}
