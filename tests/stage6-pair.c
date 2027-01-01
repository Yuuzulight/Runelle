#define R6_NO_MAIN
#include "../bootstrap/linux/x64/stage6/runtime-stage6-vheap.c"
#include <assert.h>

int main(int argc,char **argv) {
    assert(argc==3);
    uint64_t path=io_bytes(argv[1],strlen(argv[1]));
    uint64_t discovery=r6_dlopen(path);
    assert(discovery && !r6_pair_call(discovery,1,2) && r6_pair_close(discovery)==-1);
    assert(!r6_dlclose(discovery));
    r6_free(path);
    uint64_t lib=r6_pair_open();
    if (!strcmp(argv[2],"reject")) {
        assert(!lib);
        return 0;
    }
    assert(lib && r6_dlclose(lib)==-1 && !r6_pair_call(lib^1,1,2));
    assert(io_acquire(6,lib));
    assert(!r6_pair_call(lib,1,2) && r6_pair_close(lib)==-1);
    io_release(lib);
    uint64_t value=r6_pair_call(lib,INT64_MIN,42);
    assert(value && r6_len(value)==8 && r6_get64(value,0)==INT64_MIN+42);
    assert(!r6_pair_close(lib) && !r6_pair_call(lib,1,2) && r6_pair_close(lib)==-1);
    r6_free(value);
    assert(!r6_vheap_live_handles());
    return 0;
}
