/* Additional test link only. The fixed positive fixture reads status exactly
 * once per cleanup and pc at least once per step. Observe existing calls. */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

extern int64_t __real_task_status(uint64_t);
extern int64_t __real_task_pc(uint64_t);
static uint64_t finished[64];
static size_t count;

static void fresh(uint64_t frame) {
    for (size_t i = 0; i < count; ++i) {
        if (finished[i] == frame) abort();
    }
}

int64_t __wrap_task_status(uint64_t frame) {
    fresh(frame);
    if (count == 64) abort();
    finished[count++] = frame;
    int64_t result = __real_task_status(frame);
    printf("drop %lld\n", (long long)result);
    return result;
}

int64_t __wrap_task_pc(uint64_t frame) {
    fresh(frame);
    puts("read");
    return __real_task_pc(frame);
}
