/* Test only. The selected library is rebuilt between processes. */
#define R6_NO_MAIN
#include "../bootstrap/linux/x64/stage6/runtime-stage6-vheap.c"
#include <assert.h>

int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "reject")) {
        for (int i = 0; i < 8; ++i) assert(!r6_pair_open());
    } else {
        uint64_t handles[sizeof(io_table) / sizeof(io_table[0])];
        size_t count = sizeof(handles) / sizeof(handles[0]);
        for (size_t i = 0; i < count; ++i) {
            handles[i] = r6_pair_open();
            assert(handles[i]);
        }
        assert(!r6_pair_open());
        uint64_t stale = handles[0];
        assert(!r6_pair_close(stale));
        uint64_t h = handles[0] = r6_pair_open();
        assert(h && !r6_pair_call(stale, 0, 0) && r6_pair_close(stale) == -1);
        for (int status = 2; status <= 3; ++status) {
            uint64_t fault = r6_pair_call(h, INT64_MAX, status);
            assert(fault && r6_len(fault) == 16 && r6_get64(fault, 0) == status);
            assert(!r6_get64(fault, 1));
            r6_free(fault);
        }
        assert(!r6_pair_call(h, INT64_MIN, -1));
        uint64_t value = r6_pair_call(h, INT64_MIN, 0);
        for (size_t i = 0; i < count; ++i) assert(!r6_pair_close(handles[i]));
        assert(value && !r6_get64(value, 0) && r6_get64(value, 1) == INT64_MIN);
        r6_free(value);
    }
    for (size_t i = 0; i < sizeof(io_table) / sizeof(io_table[0]); ++i)
        assert(!io_table[i].ptr && !io_table[i].busy);
    assert(!r6_vheap_live_handles());
    return 0;
}
