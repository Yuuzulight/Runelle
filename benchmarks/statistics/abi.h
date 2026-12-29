#include <stdint.h>
#include <string.h>
typedef uint64_t U;
typedef uint32_t W;
typedef uint8_t B;
typedef struct { W version,n; B data[256]; } Frame;
typedef struct { W n,count,sum,status; } Args;
typedef struct { U word,spent; B data[64]; } Text;
#ifdef _WIN32
#define ABI
#else
#define ABI __attribute__((ms_abi))
#endif
#define SCAN(name) U ABI name(U fuel,const Frame *f,U *history)
#define FORMAT(name) U ABI name(U fuel,const Args *args,Text *out,const B *pattern)
