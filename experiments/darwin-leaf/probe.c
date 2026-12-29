#include <stdint.h>
#include <stdio.h>

typedef struct { uint64_t state, value; } Result;
extern Result probe(uint32_t fuel);

int main(void) {
    const uint32_t budgets[] = {0, 2, 3, 4, 5, 6, 8, 9, 11, 12, 10000};
    for (unsigned i = 0; i < sizeof budgets / sizeof budgets[0]; i++) {
        Result r = probe(budgets[i]);
        printf("%u %u %u %d\n", budgets[i], (uint32_t)r.state,
               (uint32_t)(r.state >> 32), (int32_t)(uint32_t)r.value);
    }
    return 0;
}
