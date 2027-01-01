// Observation link only. The checked cleanup reads task_status exactly once.
#include <assert.h>
#include <stdint.h>
#include <stdio.h>

extern int __real_close(int);
extern int64_t __real_task_status(uint64_t);
static unsigned closes, cleanups;

int __wrap_close(int fd) {
    int rc = __real_close(fd);
    assert(rc == 0 && ++closes == 1);
    return rc;
}
int64_t __wrap_task_status(uint64_t frame) {
    assert(closes == 1 && ++cleanups == 1);
    return __real_task_status(frame);
}
__attribute__((destructor)) static void report(void) {
    printf("%u %u\n", closes, cleanups);
}
