#include <stdint.h>
#include <unistd.h>

extern int64_t __real_runelle_stage6_entry(void);
extern uint64_t r6_vheap_alloc_count(void), r6_vheap_live_handles(void), r6_vheap_live_bytes(void);

// The program parses a single argument before timing. Its own guard checks
// the allocation delta inside the timer. Verify the whole call independently.
int64_t __wrap_runelle_stage6_entry(void) {
    uint64_t before = r6_vheap_alloc_count();
    int64_t rc = __real_runelle_stage6_entry();
    if (r6_vheap_alloc_count() - before != 1 ||
        r6_vheap_live_bytes() || r6_vheap_live_handles()) _exit(4);
    return rc;
}
