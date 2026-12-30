#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <stddef.h>
typedef struct {uint32_t length; uint8_t bytes[256];} Snapshot;
typedef struct {int64_t value; uint64_t visits;} Result;
_Static_assert(sizeof(Snapshot)==260 && offsetof(Snapshot,bytes)==4,"layout");
_Static_assert(sizeof(Result)==16,"result");
extern Result read256(Snapshot);
extern Result probe256(Snapshot);
int main(void) {
    Snapshot data;
    size_t n;
    while ((n=fread(&data,1,sizeof data,stdin))!=0) {
        if(n!=sizeof data) return 4;
        Snapshot copy=data;
        Result r=read256(data);
        Result probe=probe256(data);
        if(r.value!=probe.value||r.visits!=probe.visits) return 3;
        if(memcmp(&data,&copy,sizeof data)||r.visits>10000) return 1;
        if(fwrite(&r,1,sizeof r,stdout)!=sizeof r) return 2;
    }
    return ferror(stdin)!=0;
}
