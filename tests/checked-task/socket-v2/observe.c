/* Trusted native observer. Only this test inspects provider-private words. */
#include <assert.h>
#include <errno.h>
#include <poll.h>
#include <stdint.h>
#include <stdio.h>

typedef uint64_t H;
typedef int64_t I;
typedef I (*Role)(H);
extern H loop_new(H,I,I), open_udp_local_v2(void), r6_net_rekey_exclusive_v2(H);
extern I loop_add_socket_v2(H,Role,Role,I,H,I), loop_run(H);
extern I task_wait_owned_v2(H,I,I), task_context(H), task_pc(H), task_status(H);
extern H cancel_new(void), r6_vheap_live_handles(void);
extern I cancel(H), cancel_free(H), r6_get64(H,H), r6_net_drop_owned_v2(H);
extern I r6_net_close(H), r6_net_poll(H,I,I), r6_net_port(H);
extern int __real_close(int), __real_poll(struct pollfd *,nfds_t,int);

enum Case { CAPACITY, CANCELLED, EXPIRED, BEFORE_STEP, DURING_WAIT, DEADLINE,
            STEP_ERROR, SIBLING, CLOSE_ERROR, BOTH_ERRORS, WAIT_ERROR };
static enum Case mode;
static I step(H), cleanup(H);
static H scope, tok, pinned, retired, moved[64];
static int closes, cleanups, steps[64], done[64], polls;
static I status[64];

int __wrap_close(int fd) {
    ++closes;
    assert(__real_close(fd) == 0);
    if (mode == CLOSE_ERROR || mode == BOTH_ERRORS) {
        errno = EIO;
        return -1;
    }
    return 0;
}

int __wrap_poll(struct pollfd *fds, nfds_t n, int ms) {
    if (pinned) {
        assert(!r6_net_rekey_exclusive_v2(pinned));
        if (mode == CAPACITY) {
            H live = r6_vheap_live_handles();
            assert(loop_add_socket_v2(scope,step,cleanup,0,pinned,4000) == -1);
            assert(!r6_get64(scope,0) && r6_vheap_live_handles() == live);
        }
        assert(r6_net_close(pinned) == -1);
        return __real_poll(fds,n,ms);
    }
    ++polls;
    int rc = __real_poll(fds,n,ms);
    if (mode == DURING_WAIT) {
        assert(rc == 1 && n == 1);
        cancel(tok);
    }
    if (mode == WAIT_ERROR) { errno = EIO; return -1; }
    return rc;
}

static void cleared(H f) {
    assert(!r6_get64(f,7) && !r6_get64(f,8) && !r6_get64(f,13));
}

static I step(H f) {
    I i = task_context(f);
    assert(i >= 0 && i < 64);
    cleared(f);
    ++steps[i];
    if (mode == STEP_ERROR || mode == BOTH_ERRORS || (mode == SIBLING && i == 1))
        return 23;
    if (task_pc(f) == 2) return 0;
    return task_wait_owned_v2(f,task_pc(f)+1,mode == DEADLINE ? 1 : 2);
}

static I cleanup(H f) {
    I i = task_context(f);
    assert(i >= 0 && i < 64 && !done[i]++);
    cleared(f);
    assert(!r6_get64(f,14) && r6_get64(f,5) == 5);
    assert(r6_net_close(moved[i]) == -1);
    assert(closes > cleanups);
    status[i] = task_status(f);
    ++cleanups;
    return 0;
}

static void trial(enum Case which, I expected) {
    mode = which;
    H before = r6_vheap_live_handles();
    tok = cancel_new();
    scope = loop_new(tok,mode == EXPIRED ? 0 : 5000,1);
    assert(scope);
    if (mode == CANCELLED) cancel(tok);
    closes = cleanups = polls = 0;
    int accepted = mode == CAPACITY ? 64 : mode == SIBLING ? 2 :
                   mode == CANCELLED || mode == EXPIRED ? 0 : 1;
    int refused = accepted == 64 || accepted == 0;
    for (int i = 0; i < accepted + refused; ++i) {
        H h = open_udp_local_v2();
        I port = r6_net_port(h);
        assert(h && port > 0);
        if (i == 0 && retired) {
            assert((uint32_t)retired == (uint32_t)h && retired != h);
            assert(r6_net_close(retired) == -1 && !r6_net_rekey_exclusive_v2(retired));
        }
        if (i == 0) {
            pinned = h;
            assert(r6_net_poll(h,2,0) == 2);
            pinned = 0;
        }
        I index = loop_add_socket_v2(scope,step,cleanup,i,h,mode == DEADLINE ? 25 : 4000);
        if (i == accepted) {
            assert(index == -1 && r6_net_port(h) == port && !cleanups && !closes);
            assert(r6_net_drop_owned_v2(h) == 0);
            assert(r6_net_close(h) == -1);
            if (!i) retired = h;
            continue;
        }
        assert(index == i);
        done[i] = steps[i] = 0;
        H frame = r6_get64(scope,6+i);
        moved[i] = r6_get64(frame,14);
        assert(moved[i] == h + (UINT64_C(1)<<40) && !r6_get64(frame,15));
        assert(r6_net_port(moved[i]) == port && !r6_net_rekey_exclusive_v2(moved[i]));
        assert(r6_net_close(h) == -1 && r6_net_poll(h,2,0) == -1);
        assert(!r6_net_rekey_exclusive_v2(h));
        if (!i) retired = moved[i];
    }
    if (mode == BEFORE_STEP) cancel(tok);
    assert(loop_run(scope) == expected);
    assert(cleanups == accepted && closes == accepted + refused);
    for (int i = 0; i < accepted; ++i) {
        assert(done[i] == 1);
        assert(status[i] == (mode == SIBLING && !i ? -1 : expected));
        assert(steps[i] == (mode == BEFORE_STEP ? 0 :
                            mode == CAPACITY || mode == CLOSE_ERROR ? 3 : 1));
    }
    if (mode == DURING_WAIT || mode == DEADLINE || mode == WAIT_ERROR) assert(polls);
    cancel_free(tok);
    assert(r6_vheap_live_handles() == before);
    printf("case %d result %ld closes %d cleanups %d\n", mode,(long)expected,closes,cleanups);
}

int64_t runelle_stage6_entry(void) {
    trial(CAPACITY,0);
    trial(CANCELLED,0);
    trial(EXPIRED,0);
    trial(BEFORE_STEP,-1);
    trial(DURING_WAIT,-1);
    trial(DEADLINE,-2);
    trial(STEP_ERROR,23);
    trial(SIBLING,23);
    trial(CLOSE_ERROR,-4);
    trial(BOTH_ERRORS,23);
    trial(WAIT_ERROR,-3);
    return 0;
}
