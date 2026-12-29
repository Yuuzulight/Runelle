#include <stdint.h>
#include <string.h>
typedef struct { int64_t value; uint64_t counters; } result;
typedef unsigned char frame[264];
typedef result (*kernel)(const unsigned char *);
extern result extract(const unsigned char *) __attribute__((visibility("hidden")));
extern result checked_c(const unsigned char *);
extern result checked_rust(const unsigned char *);
