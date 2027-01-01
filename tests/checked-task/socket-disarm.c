// Linux x64 test only. Observe the installed wait boundary without sending packets.
#include <assert.h>
#include <poll.h>
#include <stdint.h>

typedef uint64_t H;
extern H r6_alloc(uint64_t), r6_atomic_new(int64_t), r6_udp_bind(H,int64_t);
extern int64_t r6_free(H), r6_atomic_free(H), r6_atomic_store(H,int64_t);
extern int64_t r6_set8(H,uint64_t,int64_t), r6_set64(H,uint64_t,int64_t);
extern int64_t r6_get64(H,uint64_t), r6_net_close(H);
extern int64_t r6_net_wait_v1(H,int64_t,int64_t,H);
extern int __real_poll(struct pollfd *,nfds_t,int);
static H owner, cancel;
static int polls;

int __wrap_poll(struct pollfd *fds, nfds_t n, int ms) {
    assert(n == 1 && ms == 0 && fds[0].events == POLLOUT);
    assert(r6_net_close(owner) == -1); // still pinned
    int rc = __real_poll(fds,n,ms);
    assert(rc == 1);
    if (++polls == 2) assert(r6_atomic_store(cancel,1) == 0);
    return rc;
}

int64_t runelle_stage6_entry(void) {
    H host = r6_alloc(9), rows = r6_alloc(64*24);
    cancel = r6_atomic_new(0);
    assert(host && rows && cancel);
    for (unsigned i=0; i<9; ++i) r6_set8(host,i,"127.0.0.1"[i]);
    H stale = 0;
    for (int i=0; i<4; ++i) {
        owner = r6_udp_bind(host,0);
        assert(owner && owner != stale);
        if (stale) {
            assert((uint32_t)owner == (uint32_t)stale);
            assert(r6_net_close(stale) == -1);
            assert(r6_net_wait_v1(rows,1,0,cancel) == -3);
            assert(r6_get64(rows,2) == 0);
        }
        r6_set64(rows,0,owner);
        r6_set64(rows,1,2);
        r6_set64(rows,2,99);
        if (i == 0) {
            assert(r6_net_wait_v1(rows,1,0,cancel) == 1);
            assert(r6_get64(rows,2) == 2);
        } else if (i == 1) {
            assert(r6_net_wait_v1(rows,1,0,cancel) == -1);
            assert(r6_atomic_store(cancel,0) == 0);
        } else if (i == 2) {
            assert(r6_net_wait_v1(rows,1,1,cancel) == 0); // expired
        } else {
            r6_set64(rows,3,owner);
            r6_set64(rows,4,1);
            assert(r6_net_wait_v1(rows,2,0,cancel) == -3); // duplicate pin
            assert(r6_get64(rows,5) == 0);
        }
        if (i) assert(r6_get64(rows,2) == 0);
        assert(r6_net_close(owner) == 0);
        assert(r6_net_close(owner) == -1);
        stale = owner;
    }
    assert(polls == 2);
    r6_atomic_free(cancel);
    r6_free(rows);
    r6_free(host);
    return 0;
}
