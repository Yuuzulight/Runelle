#include <stdint.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>

static int32_t checked(int64_t n) {
    if (n < INT32_MIN || n > INT32_MAX) abort();
    return (int32_t)n;
}
int main(void) {
    int32_t x = 7;
    for (int32_t i = 0; i < 512; ++i) {
        if (i < 256) x = checked((int64_t)x + checked((int64_t)i * 3));
        else x = checked((int64_t)x - i / 3);
    }
    printf("%d\n", (int)x);
    return 0;
}
