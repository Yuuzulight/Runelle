#include "../bootstrap/linux/x64/stage6/runtime-stage6-vheap.c"
#include <assert.h>

int64_t runelle_stage6_entry(void) {
    assert(r6_argc() == 4);
    const char *mode = g_r6_argv[3];
    uint64_t host = io_bytes(g_r6_argv[1], strlen(g_r6_argv[1]));
    int port = atoi(g_r6_argv[2]);
    uint64_t bad = io_bytes("localhost\0x", 11);
    assert(!r6_tls_connect(bad, port));
    assert(!r6_tls_connect(host, 65536));
    assert(!r6_tls_read(host, 1));
    assert(r6_tls_close(host) == -1);
    r6_free(bad);
    uint64_t h = r6_tls_connect(host, port);
    r6_free(host);
    if (!strcmp(mode, "reject")) {
        assert(!h);
        return 0;
    }
    assert(h);
    assert(!r6_tls_read(h, 0) && !r6_tls_read(h, 1048577));
    uint64_t msg = io_bytes("a\0b", 3);
    assert(r6_tls_write(h, msg) == 3);
    if (!strcmp(mode, "truncated")) {
        assert(!r6_tls_read(h, 3));
        assert(r6_tls_write(h, msg) == -1);
        assert(r6_tls_close(h) == -1);
    } else {
        for (int i = 0; i < 3; ++i) {
            uint64_t byte = r6_tls_read(h, 1);
            assert(byte && r6_len(byte) == 1 && r6_get8(byte, 0) == r6_get8(msg, i));
            r6_free(byte);
        }
        uint64_t eof = r6_tls_read(h, 1);
        assert(eof && r6_len(eof) == 0);
        r6_free(eof);
        assert(r6_tls_close(h) == 0);
    }
    assert(r6_tls_close(h) == -1 && r6_tls_write(h, msg) == -1);
    r6_free(msg);
    return 0;
}
