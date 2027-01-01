/* Linux-only deterministic interleavings around a real poll(2). Compile with
 * cc -std=c11 -O2 tests/stage6-wait-v1/wait.c -Wl,--wrap=poll -pthread -o wait-v1
 * and run under timeout 15. No test hooks in production. */
#define R6_NO_MAIN
#include "runtime.c"
#include <assert.h>
#ifdef NDEBUG
#error "wait acceptance requires assertions"
#endif

static uint64_t sockets[64], flag, rows;
static int mode, calls;
static nfds_t width;
int __real_poll(struct pollfd *, nfds_t, int);

static void *cancel_pinned(void *unused) {
    (void)unused;
    assert(r6_net_close(sockets[0]) == -1);
    assert(r6_net_close(sockets[63]) == -1);
    assert(r6_atomic_store(flag, 1) == 0);
    return NULL;
}

static void signal_cancel(void) {
    pthread_t t;
    assert(!pthread_create(&t, NULL, cancel_pinned, NULL));
    assert(!pthread_join(t, NULL));
}

int __wrap_poll(struct pollfd *fds, nfds_t n, int ms) {
    ++calls;
    width = n;
    assert(ms >= 0 && ms <= 5);
    if (mode == 1) signal_cancel();
    if (mode == 3) { errno = EINTR; return -1; }
    if (mode == 4) { errno = EIO; return -1; }
    int rc = __real_poll(fds, n, ms);
    if (mode == 2) {
        assert(rc == 2);
        signal_cancel();
    }
    return rc;
}

static void register_row(int i, uint64_t token) {
    r6_set64(rows, 3*i, (int64_t)token);
    r6_set64(rows, 3*i+1, 1);
    r6_set64(rows, 3*i+2, 99);
}

static void check_release(void) {
    for (int i = 0; i < 64; ++i) {
        assert(net_pool[sockets[i] % NET_CAP].active == 0);
        assert(r6_get64(rows, 3*i+2) == 0);
    }
}

static uint64_t bind_one(void) {
    return net_install(net_prepare(socket(AF_INET, SOCK_DGRAM, 0)), NET_UDP, AF_INET);
}

static void send_local(uint64_t token) {
    struct sockaddr_in a = {0};
    a.sin_family = AF_INET;
    a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    int fd = net_pool[token % NET_CAP].fd;
    assert(!bind(fd, (struct sockaddr *)&a, sizeof a));
    socklen_t size = sizeof a;
    assert(!getsockname(fd, (struct sockaddr *)&a, &size));
    assert(sendto(fd, "x", 1, 0, (struct sockaddr *)&a, size) == 1);
}

int main(void) {
    uint64_t before = r6_vheap_live_handles();
    rows = r6_alloc(1536);
    flag = r6_atomic_new(0);
    for (int i = 0; i < 64; ++i) {
        sockets[i] = bind_one();
        assert(sockets[i]);
        register_row(i, sockets[i]);
    }
    uint64_t small = r6_alloc(8);
    assert(r6_net_wait_v1(small, 1, 0, flag) == -3);
    r6_free(small);
    assert(r6_net_wait_v1(rows, 65, 0, flag) == -3);
    assert(r6_net_wait_v1(rows, 0, 0, flag) == -3);
    assert(r6_net_wait_v1(rows, 64, -1, flag) == -3);
    assert(r6_net_wait_v1(rows, 64, 0, 0) == -3);
    register_row(63, sockets[0]);
    assert(r6_net_wait_v1(rows, 64, 0, flag) == -3);
    check_release();
    register_row(63, sockets[63]);
    r6_set64(rows, 190, 4);
    assert(r6_net_wait_v1(rows, 64, 0, flag) == -3);
    check_release();
    register_row(63, sockets[63]);
    assert(r6_net_begin(1000, 0) == 0);
    assert(r6_net_wait_v1(rows, 64, 0, flag) == -3);
    assert(r6_net_end() == 0);
    assert(r6_net_wait_v1(rows, 64, 1, flag) == 0 && calls == 0);
    assert(r6_net_wait_v1(rows, 64, r6_clock_ns()+1000000000, flag) == 0);
    assert(calls == 1 && width == 64);
    check_release();
    send_local(sockets[3]);
    send_local(sockets[63]);
    assert(r6_net_wait_v1(rows, 64, 0, flag) == 2 && calls == 2);
    for (int i = 0; i < 64; ++i)
        assert(r6_get64(rows, 3*i+2) == (i == 3 || i == 63));
    r6_atomic_store(flag, 1);
    assert(r6_net_wait_v1(rows, 64, 0, flag) == -1 && calls == 2);
    check_release();
    for (mode = 1; mode <= 4; ++mode) {
        r6_atomic_free(flag);
        flag = r6_atomic_new(0);
        int expected = mode < 3 ? -1 : mode == 3 ? 0 : -3;
        assert(r6_net_wait_v1(rows, 64, 0, flag) == expected);
        check_release();
    }
    mode = 0;
    uint64_t old = sockets[63];
    int fd = net_pool[old % NET_CAP].fd;
    assert(!r6_net_close(old));
    sockets[63] = bind_one();
    assert(sockets[63] && sockets[63] != old && sockets[63] % NET_CAP == old % NET_CAP);
    assert(net_pool[sockets[63] % NET_CAP].fd == fd);
    assert(r6_net_wait_v1(rows, 64, 0, flag) == -3);
    check_release();
    register_row(63, sockets[63]);
    assert(r6_net_wait_v1(rows, 64, 0, flag) == 1);
    assert(!r6_get64(rows, 191));
    r6_set64(rows, 190, 2);
    assert(r6_net_wait_v1(rows, 64, 0, flag) == 2 && r6_get64(rows, 191) == 2);
    r6_atomic_free(flag);
    assert(r6_net_wait_v1(rows, 64, 0, flag) == -3);
    check_release();
    for (int i = 0; i < 64; ++i) assert(!r6_net_close(sockets[i]));
    r6_free(rows);
    assert(r6_vheap_live_handles() == before);
    puts("PASS 64 sockets, pinned close, cancellation, EINTR, failed poll, generation reuse");
    return 0;
}
