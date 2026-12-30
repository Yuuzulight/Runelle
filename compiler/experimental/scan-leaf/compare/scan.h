#include <stdint.h>
typedef struct {uint32_t length; uint8_t bytes[256];} Snapshot;
typedef struct {int64_t value; uint64_t visits;} Result;
_Static_assert(sizeof(Snapshot)==260 && sizeof(Result)==16,"ABI");
extern Result read256(Snapshot);
