// Exactly one untrusted data frame on stdin. No address or control input.
#include <stdint.h>
#include <stdio.h>
#include <string.h>

struct result { int64_t word; uint64_t counters; };
_Static_assert(sizeof(struct result) == 16, "SysV integer pair");
extern struct result extract(const unsigned char *)
    __attribute__((visibility("hidden")));

int main(void) {
    unsigned char wire[264], owned[264];
    if (fread(wire, 1, sizeof wire, stdin) != sizeof wire ||
        getchar() != EOF || ferror(stdin)) return 2;
    memcpy(owned, wire, sizeof owned);
    uint32_t version;
    int32_t length;
    memcpy(&version, owned, 4);
    memcpy(&length, owned + 4, 4);
    if (version != 1 || length < -1 || length > 256) return 2;
    for (int i = length < 0 ? 0 : length; i < 256; ++i)
        if (owned[8+i]) return 2;

    struct result out = { INT64_C(2147483652), 0 }; // MissingInput
    if (length >= 0) out = extract(owned);
    return fwrite(&out, sizeof out, 1, stdout) != 1;
}
