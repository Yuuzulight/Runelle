#include "../bootstrap/linux/x64/stage6/runtime-stage6-vheap.c"
#include <assert.h>

static int64_t cancel_read(int64_t flag) {
    assert(r6_net_end() == -1); /* A scope belongs to the initiating thread. */
    r6_sleep_ms(100);
    return r6_atomic_store((uint64_t)flag, 1);
}

int64_t runelle_stage6_entry(void) {
    if (r6_argc() == 2 && !strcmp(g_r6_argv[1], "dependency")) {
#ifdef R6_OPENSSL
        /* Check the library actually loaded, independently of the CLI. */
        assert(OPENSSL_VERSION_MAJOR == 3 && OPENSSL_version_major() == 3);
        printf("headers %s, linked %s\n", OPENSSL_VERSION_TEXT,
               OpenSSL_version(OPENSSL_VERSION));
#else
        puts("TLS disabled");
#endif
        return 0;
    }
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
    int stall = !strcmp(mode, "stall"), trickle = !strcmp(mode, "trickle");
    int cancel = !strcmp(mode, "cancel");
    int scoped = !strcmp(mode, "scoped");
    uint64_t flag = cancel ? r6_atomic_new(0) : 0;
    uint64_t start = r6_clock_ns();
    if (stall || trickle || cancel || scoped) {
        assert(r6_net_begin((cancel || scoped) ? 5000 : 1000, flag) == 0);
        assert(r6_net_begin(10000, 0) == -1);
    }
    uint64_t h = r6_tls_connect(host, port);
    r6_free(host);
    if (stall) {
        assert(!h && r6_net_end() == 1);
        uint64_t elapsed = r6_clock_ns() - start;
        assert(elapsed >= 950000000ULL && elapsed < 3000000000ULL);
        return 0;
    }
    if (!strcmp(mode, "reject")) {
        assert(!h);
        return 0;
    }
    assert(h);
    assert(!r6_tls_read(h, 0) && !r6_tls_read(h, 1048577));
    uint64_t msg = io_bytes("a\0b", 3);
    assert(r6_tls_write(h, msg) == 3);
    if (trickle || cancel) {
        uint64_t worker = 0;
        if (cancel) {
            r6_thread_fn_t fn = cancel_read;
            uintptr_t raw = 0;
            memcpy(&raw, &fn, sizeof fn);
            worker = r6_thread_spawn(raw, (int64_t)flag);
        }
        int count = 0;
        for (;;) {
            uint64_t byte = r6_tls_read(h, 1);
            if (!byte) break;
            assert(trickle && r6_len(byte) == 1 && r6_get8(byte, 0) == 'x');
            r6_free(byte);
            assert(++count < 16);
        }
        uint64_t elapsed = r6_clock_ns() - start;
        assert(elapsed < 3000000000ULL);
        assert(r6_net_end() == (cancel ? 2 : 1));
        if (cancel) {
            assert(r6_thread_join(worker) == 0);
            assert(r6_atomic_free(flag) == 0);
        } else {
            assert(count > 0 && elapsed >= 950000000ULL);
        }
        /* Clearing the scope cannot revive an interrupted TLS stream. */
        assert(!r6_tls_read(h, 1) && r6_tls_write(h, msg) == -1);
        assert(r6_tls_close(h) == -1);
        assert(r6_net_begin(1000, 0) == 0 && r6_net_end() == 0);
    } else if (!strcmp(mode, "truncated")) {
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
        if (scoped) assert(r6_net_end() == 0);
    }
    assert(r6_tls_close(h) == -1 && r6_tls_write(h, msg) == -1);
    r6_free(msg);
    return 0;
}
