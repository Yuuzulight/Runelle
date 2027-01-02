// Observation link only. The checked cleanup reads task_status exactly once.
#include <assert.h>
#include <stdint.h>
#include <stdio.h>

extern int __real_close(int);
extern int64_t __real_task_status(uint64_t);
extern uint64_t __real_open_udp_local_v2(void);
extern uint64_t __real_r6_net_rekey_exclusive_v2(uint64_t);
extern int64_t __real_r6_net_drop_owned_v2(uint64_t);
static uint64_t issued, moved;
static unsigned closes, cleanups, drops, snapshots;
extern int64_t cancel_is_cancelled(uint64_t);

// Only the client's relocation is redirected. Provider polls remain private.
int64_t observe_snapshot(uint64_t token) {
    assert(issued && !moved && !drops && token != issued);
    ++snapshots;
    return cancel_is_cancelled(token);
}

uint64_t __wrap_open_udp_local_v2(void) {
    assert(!issued);
    issued = __real_open_udp_local_v2();
    assert(issued);
    return issued;
}
uint64_t __wrap_r6_net_rekey_exclusive_v2(uint64_t token) {
    assert(issued && issued == token && !moved && !drops);
    moved = __real_r6_net_rekey_exclusive_v2(token);
    assert(moved && moved != issued);
    return moved;
}
int64_t __wrap_r6_net_drop_owned_v2(uint64_t token) {
    ++drops;
    assert(issued && token == (moved ? moved : issued) && drops == 1);
    return __real_r6_net_drop_owned_v2(token);
}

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
    assert(drops == 1 && cleanups == (moved != 0));
    printf("%u %u %u\n", closes, cleanups, snapshots);
}
