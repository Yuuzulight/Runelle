#include <stdint.h>
#include <stdio.h>
#include <inttypes.h>

extern int64_t execute(void);
int main(void) {
    int64_t v = execute();
    if (v >= 2147483648LL && v <= 2147483650LL) {
        const char *faults[] = {"Overflow", "Division", "Limit"};
        fprintf(stderr, "%s\n", faults[v - 2147483648LL]);
        return 1;
    }
    printf("%" PRId64 "\n", v);
    return 0;
}
