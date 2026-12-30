#include "scan.h"
#include <string.h>
// Separate translation unit to materialize every snapshot, without LTO.
int prepare(Snapshot *dst, const uint8_t *bytes, uint32_t size) {
    if(size>sizeof dst->bytes) return 0;
    dst->length=size;
    memcpy(dst->bytes,bytes,size);
    memset(dst->bytes+size,0,sizeof dst->bytes-size);
    return 1;
}
