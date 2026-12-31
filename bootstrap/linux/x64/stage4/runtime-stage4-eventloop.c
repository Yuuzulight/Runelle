#if defined(_WIN32)
#ifndef _CRT_SECURE_NO_WARNINGS
#define _CRT_SECURE_NO_WARNINGS
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <limits.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#ifdef _MSC_VER
#pragma comment(lib, "ws2_32.lib")
#endif
#else
#if defined(__APPLE__)
#define _DARWIN_C_SOURCE
#else
#define _POSIX_C_SOURCE 200809L
#endif
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <netinet/in.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <time.h>
#include <unistd.h>
#if defined(__APPLE__)
#include <sys/event.h>
#include <sys/time.h>
#elif defined(__linux__)
#include <sys/epoll.h>
#else
#error "Unsupported POSIX platform for runtime-stage4-eventloop.c"
#endif
#endif

/* ============================================================================
 * Runelle Stage-4 Portable Non-Blocking I/O & Timer Event Loop Runtime (C11)
 *
 * Platform backends:
 *   - Linux   : epoll_create1(EPOLL_CLOEXEC) / epoll_ctl / epoll_wait +
 *               MSG_NOSIGNAL (glibc libc.so.6 only, zero extra libs)
 *   - macOS   : kqueue() / kevent() + EVFILT_READ/EVFILT_WRITE + SO_NOSIGPIPE
 *               (coalesces READ + WRITE events per fd_h in each poll batch)
 *   - Windows : WSAPoll + ioctlsocket(FIONBIO) + lazy WSAStartup(2, 2)
 *               (MSVC /std:c11 /W4 /WX clean, links ws2_32.lib)
 *
 * Interop with runtime-stage4(-portable).o strictly via public helpers:
 *   r4_len, r4_get8, r4_set8
 *
 * Generational handle layout (matching runtime-stage4.c, positive 31-bit i32):
 *   bits  0..16 (17 bits): slot in [1 .. 131071]
 *   bits 17..30 (14 bits): generation in [1 .. 16383]
 *   bit  31              : 0
 *
 * Disjoint slot partitions enforce wrong-kind trapping across separate tables:
 *   - loops   : slots [    1 ..  4096] (max  4096 live loops)
 *   - sockets : slots [ 4097 .. 20480] (max 16384 live sockets)
 *   - timers  : slots [20481 .. 36864] (max 16384 live timers)
 *
 * Event kind bitmask:
 *   READ=1, WRITE=2, ERR=4, HUP=8, TIMER=16
 *
 * Deterministic trap codes:
 *   exit 2: invalid/0/negative/wrong-gen/wrong-kind handle, UAF, double-free,
 *           double-close, double-cancel, wrong-loop timer cancel, fd already
 *           watched on another loop, OOB event/buffer index, bad argument.
 *   exit 3: fatal OS error, handle-table exhaustion, or OOM.
 * ============================================================================
 */

extern int32_t r4_len(int32_t h);
extern int32_t r4_get8(int32_t h, int32_t idx);
extern int32_t r4_set8(int32_t h, int32_t idx, int32_t v);

#if defined(_MSC_VER)
#define R4EV_NORETURN __declspec(noreturn)
#else
#define R4EV_NORETURN _Noreturn
#endif

static R4EV_NORETURN void r4ev_trap_safety(void) {
    _exit(2);
}

static R4EV_NORETURN void r4ev_trap_fatal(void) {
    _exit(3);
}

enum {
    R4_EV_READ  = 1,
    R4_EV_WRITE = 2,
    R4_EV_ERR   = 4,
    R4_EV_HUP   = 8,
    R4_EV_TIMER = 16
};

enum {
    R4EV_SLOT_BITS       = 17U,
    R4EV_SLOT_MASK       = (1U << 17) - 1U,
    R4EV_GEN_MAX         = 16383U,
    R4EV_LOOP_SLOT_BASE  = 1U,
    R4EV_LOOP_MAX_COUNT  = 4096U,
    R4EV_SOCK_SLOT_BASE  = 4097U,
    R4EV_SOCK_MAX_COUNT  = 16384U,
    R4EV_TIMER_SLOT_BASE = 20481U,
    R4EV_TIMER_MAX_COUNT = 16384U,
    R4EV_STACK_BUF_BYTES = 4096U,
    R4EV_OS_BATCH_MIN    = 64U,
    R4EV_OS_BATCH_MAX    = 1024U
};

#define R4EV_INVALID_POS 0xffffffffU

/* ============================================================================
 * 1. Platform Primitives (Clock, Sockets, Non-Blocking, SIGPIPE Prevention)
 * ============================================================================
 */

#if defined(_WIN32)

typedef SOCKET r4ev_os_sock_t;
typedef int    r4ev_socklen_t;
#define R4EV_INVALID_SOCK INVALID_SOCKET

static int g_r4ev_wsa_ready = 0;

static int r4ev_net_init(void) {
    if (!g_r4ev_wsa_ready) {
        WSADATA wsa;
        if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
            return -1;
        }
        g_r4ev_wsa_ready = 1;
    }
    return 0;
}

static uint64_t r4ev_mono_ms(void) {
    return (uint64_t)GetTickCount64();
}

static void r4ev_os_sock_close(r4ev_os_sock_t s) {
    (void)closesocket(s);
}

static int r4ev_os_sock_configure(r4ev_os_sock_t s) {
    u_long nb = 1UL;
    if (ioctlsocket(s, FIONBIO, &nb) != 0) {
        return -1;
    }
    (void)SetHandleInformation((HANDLE)s, HANDLE_FLAG_INHERIT, 0);
    return 0;
}

static int r4ev_os_err_intr(void) {
    return (WSAGetLastError() == WSAEINTR) ? 1 : 0;
}

static int r4ev_os_err_wouldblock(void) {
    int e = WSAGetLastError();
    return (e == WSAEWOULDBLOCK || e == WSAEINPROGRESS) ? 1 : 0;
}

static int r4ev_os_err_connect_pending(void) {
    int e = WSAGetLastError();
    return (e == WSAEWOULDBLOCK || e == WSAEINPROGRESS || e == WSAEALREADY) ? 1 : 0;
}

static int32_t r4ev_os_recv(r4ev_os_sock_t s, uint8_t *buf, int32_t len) {
    for (;;) {
        int n = recv(s, (char *)buf, (int)len, 0);
        if (n == SOCKET_ERROR) {
            if (r4ev_os_err_intr()) continue;
            if (r4ev_os_err_wouldblock()) return -1;
            return -2;
        }
        return (int32_t)n;
    }
}

static int32_t r4ev_os_send(r4ev_os_sock_t s, const uint8_t *buf, int32_t len) {
    for (;;) {
        int n = send(s, (const char *)buf, (int)len, 0);
        if (n == SOCKET_ERROR) {
            if (r4ev_os_err_intr()) continue;
            if (r4ev_os_err_wouldblock()) return -1;
            return -2;
        }
        return (int32_t)n;
    }
}

static int32_t r4ev_os_sendto(
    r4ev_os_sock_t s,
    const uint8_t *buf,
    int32_t len,
    const struct sockaddr_in *addr
) {
    for (;;) {
        int n = sendto(s, (const char *)buf, (int)len, 0,
            (const struct sockaddr *)addr, (int)sizeof(*addr));
        if (n == SOCKET_ERROR) {
            if (r4ev_os_err_intr()) continue;
            if (r4ev_os_err_wouldblock()) return -1;
            return -2;
        }
        return (int32_t)n;
    }
}

static int32_t r4ev_os_recvfrom(
    r4ev_os_sock_t s,
    uint8_t *buf,
    int32_t max_len,
    struct sockaddr_in *from
) {
    for (;;) {
        int fromlen = (int)sizeof(*from);
        memset(from, 0, sizeof(*from));
        int n = recvfrom(s, (char *)buf, (int)max_len, 0,
            (struct sockaddr *)from, &fromlen);
        if (n == SOCKET_ERROR) {
            if (r4ev_os_err_intr()) continue;
            if (r4ev_os_err_wouldblock()) return -1;
            return -2;
        }
        return (int32_t)n;
    }
}

#else /* POSIX: Linux (epoll) and macOS (kqueue) */

typedef int       r4ev_os_sock_t;
typedef socklen_t r4ev_socklen_t;
#define R4EV_INVALID_SOCK (-1)

#if defined(__linux__)
#define R4EV_SEND_FLAGS MSG_NOSIGNAL
#else
#define R4EV_SEND_FLAGS 0
#endif

static int r4ev_net_init(void) {
    return 0;
}

static uint64_t r4ev_mono_ms(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0) {
        r4ev_trap_fatal();
    }
    return (uint64_t)ts.tv_sec * 1000ULL + (uint64_t)ts.tv_nsec / 1000000ULL;
}

static void r4ev_os_sock_close(r4ev_os_sock_t s) {
    (void)close(s);
}

static int r4ev_os_sock_configure(r4ev_os_sock_t s) {
    int fl = fcntl(s, F_GETFL, 0);
    if (fl < 0) return -1;
    if (fcntl(s, F_SETFL, fl | O_NONBLOCK) < 0) return -1;
    int fd_fl = fcntl(s, F_GETFD, 0);
    if (fd_fl >= 0) {
        (void)fcntl(s, F_SETFD, fd_fl | FD_CLOEXEC);
    }
#if defined(__APPLE__)
    int one = 1;
    (void)setsockopt(s, SOL_SOCKET, SO_NOSIGPIPE, &one, (socklen_t)sizeof(one));
#endif
    return 0;
}

static int r4ev_os_err_intr(void) {
    return (errno == EINTR) ? 1 : 0;
}

static int r4ev_os_err_wouldblock(void) {
    return (errno == EAGAIN || errno == EWOULDBLOCK) ? 1 : 0;
}

static int r4ev_os_err_connect_pending(void) {
    return (errno == EINPROGRESS || errno == EINTR || errno == EALREADY) ? 1 : 0;
}

static int32_t r4ev_os_recv(r4ev_os_sock_t s, uint8_t *buf, int32_t len) {
    for (;;) {
        ssize_t n = recv(s, buf, (size_t)len, 0);
        if (n < 0) {
            if (r4ev_os_err_intr()) continue;
            if (r4ev_os_err_wouldblock()) return -1;
            return -2;
        }
        return (int32_t)n;
    }
}

static int32_t r4ev_os_send(r4ev_os_sock_t s, const uint8_t *buf, int32_t len) {
    for (;;) {
        ssize_t n = send(s, buf, (size_t)len, R4EV_SEND_FLAGS);
        if (n < 0) {
            if (r4ev_os_err_intr()) continue;
            if (r4ev_os_err_wouldblock()) return -1;
            return -2;
        }
        return (int32_t)n;
    }
}

static int32_t r4ev_os_sendto(
    r4ev_os_sock_t s,
    const uint8_t *buf,
    int32_t len,
    const struct sockaddr_in *addr
) {
    for (;;) {
        ssize_t n = sendto(s, buf, (size_t)len, R4EV_SEND_FLAGS,
            (const struct sockaddr *)addr, (socklen_t)sizeof(*addr));
        if (n < 0) {
            if (r4ev_os_err_intr()) continue;
            if (r4ev_os_err_wouldblock()) return -1;
            return -2;
        }
        return (int32_t)n;
    }
}

static int32_t r4ev_os_recvfrom(
    r4ev_os_sock_t s,
    uint8_t *buf,
    int32_t max_len,
    struct sockaddr_in *from
) {
    for (;;) {
        socklen_t fromlen = (socklen_t)sizeof(*from);
        memset(from, 0, sizeof(*from));
        ssize_t n = recvfrom(s, buf, (size_t)max_len, 0,
            (struct sockaddr *)from, &fromlen);
        if (n < 0) {
            if (r4ev_os_err_intr()) continue;
            if (r4ev_os_err_wouldblock()) return -1;
            return -2;
        }
        return (int32_t)n;
    }
}

#endif

/* ============================================================================
 * 2. Generational Tables for Loops, Sockets, and Timers
 * ============================================================================
 */

typedef struct {
    int32_t handle;
    int32_t kind;
    int32_t tag;
} R4EvEvent;

typedef struct {
#if !defined(_WIN32)
    int      os_fd;
#endif
    int32_t *watches;
    uint32_t watch_count;
    uint32_t watch_cap;

    int32_t *timers;
    uint32_t timer_count;
    uint32_t timer_cap;

    R4EvEvent *events;
    uint32_t   event_count;
    uint32_t   event_cap;

#if defined(__linux__)
    struct epoll_event *ep_events;
    uint32_t            ep_cap;
#elif defined(__APPLE__)
    struct kevent *kq_events;
    uint32_t       kq_cap;
    uint32_t       poll_epoch;
#elif defined(_WIN32)
    WSAPOLLFD *wsa_pfds;
    int32_t   *wsa_fdhs;
    uint32_t   wsa_cap;
#endif

    uint16_t gen;
    uint8_t  alive;
} R4EvLoop;

typedef struct {
    r4ev_os_sock_t os_fd;
    uint32_t       loop_slot; /* 0 = unwatched, else loop_idx + 1 */
    uint16_t       loop_gen;
    uint32_t       watch_pos;
    uint32_t       watch_interest;
    int32_t        watch_tag;
#if defined(__APPLE__)
    uint32_t       last_poll_epoch;
    uint32_t       last_ev_idx;
#endif
    uint16_t       gen;
    uint8_t        alive;
    uint8_t        is_udp;
} R4EvSock;

typedef struct {
    uint64_t deadline_ms;
    uint64_t repeat_ms;
    uint32_t loop_slot; /* loop_idx + 1 */
    uint16_t loop_gen;
    uint32_t loop_pos;
    int32_t  tag;
    uint16_t gen;
    uint8_t  alive;
    uint8_t  fired;
} R4EvTimer;

typedef struct {
    uint32_t *items;
    uint32_t  cap;
    uint32_t  head;
    uint32_t  tail;
    uint32_t  count;
} R4EvFreeQ;

static R4EvLoop *g_loops = NULL;
static uint32_t  g_loop_cap = 0;
static uint32_t  g_loop_next = 0;
static R4EvFreeQ g_loop_freeq = { NULL, 0, 0, 0, 0 };

static R4EvSock *g_socks = NULL;
static uint32_t  g_sock_cap = 0;
static uint32_t  g_sock_next = 0;
static R4EvFreeQ g_sock_freeq = { NULL, 0, 0, 0, 0 };

static R4EvTimer *g_timers = NULL;
static uint32_t   g_timer_cap = 0;
static uint32_t   g_timer_next = 0;
static R4EvFreeQ  g_timer_freeq = { NULL, 0, 0, 0, 0 };

static uint16_t r4ev_next_gen(uint16_t g) {
    return (uint16_t)((g >= R4EV_GEN_MAX) ? 1U : (uint32_t)g + 1U);
}

static int32_t r4ev_pack_handle(uint32_t base, uint32_t idx, uint16_t gen) {
    uint32_t slot = base + idx;
    return (int32_t)(((uint32_t)gen << R4EV_SLOT_BITS) | (slot & R4EV_SLOT_MASK));
}

static int r4ev_unpack_handle(
    int32_t h,
    uint32_t base,
    uint32_t max_count,
    uint32_t cur_cap,
    uint32_t *out_idx,
    uint16_t *out_gen
) {
    if (h <= 0) return 0;
    uint32_t u = (uint32_t)h;
    uint32_t slot = u & R4EV_SLOT_MASK;
    uint32_t gen = u >> R4EV_SLOT_BITS;
    if (gen < 1U || gen > R4EV_GEN_MAX) return 0;
    if (slot < base) return 0;
    uint32_t idx = slot - base;
    if (idx >= max_count || idx >= cur_cap) return 0;
    *out_idx = idx;
    *out_gen = (uint16_t)gen;
    return 1;
}

static void r4ev_freeq_push(R4EvFreeQ *q, uint32_t idx, uint32_t max_count) {
    if (q->count == q->cap) {
        uint32_t new_cap = q->cap ? q->cap * 2U : 64U;
        if (new_cap > max_count) new_cap = max_count;
        if (new_cap <= q->cap) r4ev_trap_fatal();
        uint32_t *nq = (uint32_t *)malloc((size_t)new_cap * sizeof(uint32_t));
        if (!nq) r4ev_trap_fatal();
        for (uint32_t i = 0; i < q->count; i++) {
            nq[i] = q->items[(q->head + i) % q->cap];
        }
        free(q->items);
        q->items = nq;
        q->cap = new_cap;
        q->head = 0;
        q->tail = q->count;
    }
    q->items[q->tail] = idx;
    q->tail = (q->tail + 1U) % q->cap;
    q->count++;
}

static uint32_t r4ev_freeq_pop(R4EvFreeQ *q) {
    uint32_t idx = q->items[q->head];
    q->head = (q->head + 1U) % q->cap;
    q->count--;
    return idx;
}

static uint32_t r4ev_alloc_loop_idx(void) {
    if (g_loop_freeq.count > 0U) {
        return r4ev_freeq_pop(&g_loop_freeq);
    }
    if (g_loop_next >= R4EV_LOOP_MAX_COUNT) r4ev_trap_fatal();
    if (g_loop_next >= g_loop_cap) {
        uint32_t new_cap = g_loop_cap ? g_loop_cap * 2U : 16U;
        if (new_cap > R4EV_LOOP_MAX_COUNT) new_cap = R4EV_LOOP_MAX_COUNT;
        R4EvLoop *nl = (R4EvLoop *)realloc(g_loops, (size_t)new_cap * sizeof(R4EvLoop));
        if (!nl) r4ev_trap_fatal();
        memset(nl + g_loop_cap, 0, (size_t)(new_cap - g_loop_cap) * sizeof(R4EvLoop));
        g_loops = nl;
        g_loop_cap = new_cap;
    }
    uint32_t idx = g_loop_next++;
    g_loops[idx].gen = 1U;
    return idx;
}

static uint32_t r4ev_alloc_sock_idx(void) {
    if (g_sock_freeq.count > 0U) {
        return r4ev_freeq_pop(&g_sock_freeq);
    }
    if (g_sock_next >= R4EV_SOCK_MAX_COUNT) r4ev_trap_fatal();
    if (g_sock_next >= g_sock_cap) {
        uint32_t new_cap = g_sock_cap ? g_sock_cap * 2U : 64U;
        if (new_cap > R4EV_SOCK_MAX_COUNT) new_cap = R4EV_SOCK_MAX_COUNT;
        R4EvSock *ns = (R4EvSock *)realloc(g_socks, (size_t)new_cap * sizeof(R4EvSock));
        if (!ns) r4ev_trap_fatal();
        memset(ns + g_sock_cap, 0, (size_t)(new_cap - g_sock_cap) * sizeof(R4EvSock));
        g_socks = ns;
        g_sock_cap = new_cap;
    }
    uint32_t idx = g_sock_next++;
    g_socks[idx].gen = 1U;
    return idx;
}

static uint32_t r4ev_alloc_timer_idx(void) {
    if (g_timer_freeq.count > 0U) {
        return r4ev_freeq_pop(&g_timer_freeq);
    }
    if (g_timer_next >= R4EV_TIMER_MAX_COUNT) r4ev_trap_fatal();
    if (g_timer_next >= g_timer_cap) {
        uint32_t new_cap = g_timer_cap ? g_timer_cap * 2U : 64U;
        if (new_cap > R4EV_TIMER_MAX_COUNT) new_cap = R4EV_TIMER_MAX_COUNT;
        R4EvTimer *nt = (R4EvTimer *)realloc(g_timers, (size_t)new_cap * sizeof(R4EvTimer));
        if (!nt) r4ev_trap_fatal();
        memset(nt + g_timer_cap, 0, (size_t)(new_cap - g_timer_cap) * sizeof(R4EvTimer));
        g_timers = nt;
        g_timer_cap = new_cap;
    }
    uint32_t idx = g_timer_next++;
    g_timers[idx].gen = 1U;
    return idx;
}

static R4EvLoop *r4ev_resolve_loop(int32_t ev_h, uint32_t *out_idx) {
    uint32_t idx = 0;
    uint16_t gen = 0;
    if (!r4ev_unpack_handle(ev_h, R4EV_LOOP_SLOT_BASE, R4EV_LOOP_MAX_COUNT, g_loop_cap, &idx, &gen)) {
        r4ev_trap_safety();
    }
    R4EvLoop *lp = &g_loops[idx];
    if (!lp->alive || lp->gen != gen) r4ev_trap_safety();
    if (out_idx) *out_idx = idx;
    return lp;
}

static R4EvSock *r4ev_resolve_sock(int32_t fd_h, uint32_t *out_idx) {
    uint32_t idx = 0;
    uint16_t gen = 0;
    if (!r4ev_unpack_handle(fd_h, R4EV_SOCK_SLOT_BASE, R4EV_SOCK_MAX_COUNT, g_sock_cap, &idx, &gen)) {
        r4ev_trap_safety();
    }
    R4EvSock *sk = &g_socks[idx];
    if (!sk->alive || sk->gen != gen) r4ev_trap_safety();
    if (out_idx) *out_idx = idx;
    return sk;
}

static R4EvSock *r4ev_resolve_udp(int32_t udp_h, uint32_t *out_idx) {
    R4EvSock *sk = r4ev_resolve_sock(udp_h, out_idx);
    if (!sk->is_udp) r4ev_trap_safety();
    return sk;
}

static R4EvSock *r4ev_try_resolve_sock(int32_t fd_h) {
    uint32_t idx = 0;
    uint16_t gen = 0;
    if (!r4ev_unpack_handle(fd_h, R4EV_SOCK_SLOT_BASE, R4EV_SOCK_MAX_COUNT, g_sock_cap, &idx, &gen)) {
        return NULL;
    }
    R4EvSock *sk = &g_socks[idx];
    if (!sk->alive || sk->gen != gen) return NULL;
    return sk;
}

static R4EvTimer *r4ev_resolve_timer(int32_t timer_h, uint32_t *out_idx) {
    uint32_t idx = 0;
    uint16_t gen = 0;
    if (!r4ev_unpack_handle(timer_h, R4EV_TIMER_SLOT_BASE, R4EV_TIMER_MAX_COUNT, g_timer_cap, &idx, &gen)) {
        r4ev_trap_safety();
    }
    R4EvTimer *tm = &g_timers[idx];
    if (!tm->alive || tm->gen != gen) r4ev_trap_safety();
    if (out_idx) *out_idx = idx;
    return tm;
}

static R4EvTimer *r4ev_try_resolve_timer(int32_t timer_h, uint32_t *out_idx) {
    uint32_t idx = 0;
    uint16_t gen = 0;
    if (!r4ev_unpack_handle(timer_h, R4EV_TIMER_SLOT_BASE, R4EV_TIMER_MAX_COUNT, g_timer_cap, &idx, &gen)) {
        return NULL;
    }
    R4EvTimer *tm = &g_timers[idx];
    if (!tm->alive || tm->gen != gen) return NULL;
    if (out_idx) *out_idx = idx;
    return tm;
}

static int32_t r4ev_register_sock(r4ev_os_sock_t os_fd, uint8_t is_udp) {
    uint32_t idx = r4ev_alloc_sock_idx();
    R4EvSock *sk = &g_socks[idx];
    sk->os_fd = os_fd;
    sk->loop_slot = 0;
    sk->loop_gen = 0;
    sk->watch_pos = R4EV_INVALID_POS;
    sk->watch_interest = 0;
    sk->watch_tag = 0;
#if defined(__APPLE__)
    sk->last_poll_epoch = 0;
    sk->last_ev_idx = 0;
#endif
    sk->is_udp = is_udp;
    sk->alive = 1;
    return r4ev_pack_handle(R4EV_SOCK_SLOT_BASE, idx, sk->gen);
}

static void r4ev_ensure_loop_events(R4EvLoop *lp, uint32_t needed) {
    if (needed <= lp->event_cap) return;
    uint32_t new_cap = lp->event_cap ? lp->event_cap : 64U;
    while (new_cap < needed) {
        if (new_cap > (UINT32_MAX / 2U)) r4ev_trap_fatal();
        new_cap *= 2U;
    }
    R4EvEvent *ne = (R4EvEvent *)realloc(lp->events, (size_t)new_cap * sizeof(R4EvEvent));
    if (!ne) r4ev_trap_fatal();
    lp->events = ne;
    lp->event_cap = new_cap;
}

static uint32_t r4ev_push_event(R4EvLoop *lp, int32_t handle, int32_t kind, int32_t tag) {
    if (lp->event_count == (uint32_t)INT32_MAX) r4ev_trap_fatal();
    r4ev_ensure_loop_events(lp, lp->event_count + 1U);
    uint32_t pos = lp->event_count++;
    lp->events[pos].handle = handle;
    lp->events[pos].kind = kind;
    lp->events[pos].tag = tag;
    return pos;
}

static void r4ev_ensure_loop_watches(R4EvLoop *lp, uint32_t needed) {
    if (needed <= lp->watch_cap) return;
    uint32_t new_cap = lp->watch_cap ? lp->watch_cap : 32U;
    while (new_cap < needed) {
        if (new_cap > (UINT32_MAX / 2U)) r4ev_trap_fatal();
        new_cap *= 2U;
    }
    int32_t *nw = (int32_t *)realloc(lp->watches, (size_t)new_cap * sizeof(int32_t));
    if (!nw) r4ev_trap_fatal();
    lp->watches = nw;
    lp->watch_cap = new_cap;
}

static void r4ev_ensure_loop_timers(R4EvLoop *lp, uint32_t needed) {
    if (needed <= lp->timer_cap) return;
    uint32_t new_cap = lp->timer_cap ? lp->timer_cap : 16U;
    while (new_cap < needed) {
        if (new_cap > (UINT32_MAX / 2U)) r4ev_trap_fatal();
        new_cap *= 2U;
    }
    int32_t *nt = (int32_t *)realloc(lp->timers, (size_t)new_cap * sizeof(int32_t));
    if (!nt) r4ev_trap_fatal();
    lp->timers = nt;
    lp->timer_cap = new_cap;
}

static void r4ev_swap_remove_watch(R4EvLoop *lp, uint32_t pos) {
    uint32_t last = lp->watch_count - 1U;
    if (pos < last) {
        int32_t moved_h = lp->watches[last];
        lp->watches[pos] = moved_h;
        R4EvSock *moved_sk = r4ev_try_resolve_sock(moved_h);
        if (moved_sk) {
            moved_sk->watch_pos = pos;
        }
    }
    lp->watch_count = last;
}

static void r4ev_swap_remove_timer(R4EvLoop *lp, uint32_t pos) {
    uint32_t last = lp->timer_count - 1U;
    if (pos < last) {
        int32_t moved_h = lp->timers[last];
        lp->timers[pos] = moved_h;
        R4EvTimer *moved_tm = r4ev_try_resolve_timer(moved_h, NULL);
        if (moved_tm) {
            moved_tm->loop_pos = pos;
        }
    }
    lp->timer_count = last;
}

static int r4ev_compute_wait_ms(int has_deadline, uint64_t wait_deadline) {
    if (!has_deadline) return -1;
    uint64_t cur = r4ev_mono_ms();
    if (cur >= wait_deadline) return 0;
    uint64_t rem = wait_deadline - cur;
    return (rem > (uint64_t)INT_MAX) ? INT_MAX : (int)rem;
}

/* ============================================================================
 * 3. Platform Poller Operations (epoll / kqueue / WSAPoll)
 * ============================================================================
 */

#if defined(__linux__)

static uint32_t r4ev_interest_to_epoll(uint32_t interest) {
    uint32_t ev = 0;
    if (interest & (uint32_t)R4_EV_READ) {
        ev |= EPOLLIN;
#ifdef EPOLLRDHUP
        ev |= EPOLLRDHUP;
#endif
    }
    if (interest & (uint32_t)R4_EV_WRITE) {
        ev |= EPOLLOUT;
    }
    return ev;
}

static void r4ev_backend_add_or_mod(
    R4EvLoop *lp,
    R4EvSock *sk,
    int32_t fd_h,
    uint32_t new_interest,
    int is_add
) {
    struct epoll_event ev;
    memset(&ev, 0, sizeof(ev));
    ev.events = r4ev_interest_to_epoll(new_interest);
    ev.data.u64 = (uint64_t)(uint32_t)fd_h;
    int op = is_add ? EPOLL_CTL_ADD : EPOLL_CTL_MOD;
    if (epoll_ctl(lp->os_fd, op, sk->os_fd, &ev) != 0) {
        r4ev_trap_fatal();
    }
}

static void r4ev_backend_del(R4EvLoop *lp, R4EvSock *sk) {
    if (epoll_ctl(lp->os_fd, EPOLL_CTL_DEL, sk->os_fd, NULL) != 0) {
        if (errno != ENOENT && errno != EBADF) {
            r4ev_trap_fatal();
        }
    }
}

static void r4ev_backend_poll(R4EvLoop *lp, uint32_t loop_idx, int has_deadline, uint64_t wait_deadline) {
    uint32_t want_cap = lp->watch_count;
    if (want_cap < R4EV_OS_BATCH_MIN) want_cap = R4EV_OS_BATCH_MIN;
    if (want_cap > R4EV_OS_BATCH_MAX) want_cap = R4EV_OS_BATCH_MAX;
    if (lp->ep_cap < want_cap) {
        struct epoll_event *nb = (struct epoll_event *)realloc(
            lp->ep_events, (size_t)want_cap * sizeof(struct epoll_event));
        if (!nb) r4ev_trap_fatal();
        lp->ep_events = nb;
        lp->ep_cap = want_cap;
    }

    int n = 0;
    for (;;) {
        int wait_ms = r4ev_compute_wait_ms(has_deadline, wait_deadline);
        n = epoll_wait(lp->os_fd, lp->ep_events, (int)lp->ep_cap, wait_ms);
        if (n < 0) {
            if (r4ev_os_err_intr()) continue;
            r4ev_trap_fatal();
        }
        break;
    }

    uint32_t loop_slot = loop_idx + 1U;
    for (int i = 0; i < n; i++) {
        int32_t fd_h = (int32_t)(uint32_t)lp->ep_events[i].data.u64;
        R4EvSock *sk = r4ev_try_resolve_sock(fd_h);
        if (!sk || sk->loop_slot != loop_slot || sk->loop_gen != lp->gen) continue;
        uint32_t evm = lp->ep_events[i].events;
        int32_t kind = 0;
        if (evm & EPOLLIN) kind |= R4_EV_READ;
        if (evm & EPOLLOUT) kind |= R4_EV_WRITE;
        if (evm & EPOLLERR) kind |= R4_EV_ERR;
        if (evm & EPOLLHUP) kind |= R4_EV_HUP;
#ifdef EPOLLRDHUP
        if (evm & EPOLLRDHUP) kind |= R4_EV_HUP;
#endif
        if (kind != 0) {
            (void)r4ev_push_event(lp, fd_h, kind, sk->watch_tag);
        }
    }
}

#elif defined(__APPLE__)

static void r4ev_backend_add_or_mod(
    R4EvLoop *lp,
    R4EvSock *sk,
    int32_t fd_h,
    uint32_t new_interest,
    int is_add
) {
    uint32_t old_interest = is_add ? 0U : sk->watch_interest;
    struct kevent changes[2];
    int nchanges = 0;
    void *ud = (void *)(uintptr_t)(uint32_t)fd_h;

    if ((new_interest & (uint32_t)R4_EV_READ) && !(old_interest & (uint32_t)R4_EV_READ)) {
        EV_SET(&changes[nchanges++], (uintptr_t)sk->os_fd, EVFILT_READ, EV_ADD | EV_ENABLE, 0, 0, ud);
    } else if (!(new_interest & (uint32_t)R4_EV_READ) && (old_interest & (uint32_t)R4_EV_READ)) {
        EV_SET(&changes[nchanges++], (uintptr_t)sk->os_fd, EVFILT_READ, EV_DELETE, 0, 0, NULL);
    }

    if ((new_interest & (uint32_t)R4_EV_WRITE) && !(old_interest & (uint32_t)R4_EV_WRITE)) {
        EV_SET(&changes[nchanges++], (uintptr_t)sk->os_fd, EVFILT_WRITE, EV_ADD | EV_ENABLE, 0, 0, ud);
    } else if (!(new_interest & (uint32_t)R4_EV_WRITE) && (old_interest & (uint32_t)R4_EV_WRITE)) {
        EV_SET(&changes[nchanges++], (uintptr_t)sk->os_fd, EVFILT_WRITE, EV_DELETE, 0, 0, NULL);
    }

    if (nchanges > 0) {
        if (kevent(lp->os_fd, changes, nchanges, NULL, 0, NULL) < 0) {
            r4ev_trap_fatal();
        }
    }
}

static void r4ev_backend_del(R4EvLoop *lp, R4EvSock *sk) {
    struct kevent changes[2];
    int nchanges = 0;
    if (sk->watch_interest & (uint32_t)R4_EV_READ) {
        EV_SET(&changes[nchanges++], (uintptr_t)sk->os_fd, EVFILT_READ, EV_DELETE, 0, 0, NULL);
    }
    if (sk->watch_interest & (uint32_t)R4_EV_WRITE) {
        EV_SET(&changes[nchanges++], (uintptr_t)sk->os_fd, EVFILT_WRITE, EV_DELETE, 0, 0, NULL);
    }
    for (int i = 0; i < nchanges; i++) {
        if (kevent(lp->os_fd, &changes[i], 1, NULL, 0, NULL) < 0) {
            if (errno != ENOENT && errno != EBADF) {
                r4ev_trap_fatal();
            }
        }
    }
}

static void r4ev_backend_poll(R4EvLoop *lp, uint32_t loop_idx, int has_deadline, uint64_t wait_deadline) {
    uint32_t want_cap = lp->watch_count * 2U;
    if (want_cap < R4EV_OS_BATCH_MIN) want_cap = R4EV_OS_BATCH_MIN;
    if (want_cap > R4EV_OS_BATCH_MAX) want_cap = R4EV_OS_BATCH_MAX;
    if (lp->kq_cap < want_cap) {
        struct kevent *nb = (struct kevent *)realloc(
            lp->kq_events, (size_t)want_cap * sizeof(struct kevent));
        if (!nb) r4ev_trap_fatal();
        lp->kq_events = nb;
        lp->kq_cap = want_cap;
    }

    int n = 0;
    for (;;) {
        int wait_ms = r4ev_compute_wait_ms(has_deadline, wait_deadline);
        struct timespec ts;
        struct timespec *ts_ptr = NULL;
        if (wait_ms >= 0) {
            ts.tv_sec = (time_t)(wait_ms / 1000);
            ts.tv_nsec = (long)(wait_ms % 1000) * 1000000L;
            ts_ptr = &ts;
        }
        n = kevent(lp->os_fd, NULL, 0, lp->kq_events, (int)lp->kq_cap, ts_ptr);
        if (n < 0) {
            if (r4ev_os_err_intr()) continue;
            r4ev_trap_fatal();
        }
        break;
    }

    lp->poll_epoch++;
    if (lp->poll_epoch == 0U) {
        lp->poll_epoch = 1U;
        for (uint32_t i = 0; i < lp->watch_count; i++) {
            R4EvSock *ws = r4ev_try_resolve_sock(lp->watches[i]);
            if (ws) ws->last_poll_epoch = 0U;
        }
    }

    uint32_t loop_slot = loop_idx + 1U;
    for (int i = 0; i < n; i++) {
        const struct kevent *ke = &lp->kq_events[i];
        int32_t fd_h = (int32_t)(uint32_t)(uintptr_t)ke->udata;
        R4EvSock *sk = r4ev_try_resolve_sock(fd_h);
        if (!sk || sk->loop_slot != loop_slot || sk->loop_gen != lp->gen) continue;

        int32_t kind = 0;
        if (ke->filter == EVFILT_READ) kind |= R4_EV_READ;
        if (ke->filter == EVFILT_WRITE) kind |= R4_EV_WRITE;
        if (ke->flags & EV_EOF) kind |= R4_EV_HUP;
        if (ke->flags & EV_ERROR) kind |= R4_EV_ERR;
        if (kind == 0) continue;

        if (sk->last_poll_epoch == lp->poll_epoch) {
            lp->events[sk->last_ev_idx].kind |= kind;
        } else {
            uint32_t ev_idx = r4ev_push_event(lp, fd_h, kind, sk->watch_tag);
            sk->last_poll_epoch = lp->poll_epoch;
            sk->last_ev_idx = ev_idx;
        }
    }
}

#elif defined(_WIN32)

static void r4ev_backend_add_or_mod(
    R4EvLoop *lp,
    R4EvSock *sk,
    int32_t fd_h,
    uint32_t new_interest,
    int is_add
) {
    (void)lp;
    (void)sk;
    (void)fd_h;
    (void)new_interest;
    (void)is_add;
}

static void r4ev_backend_del(R4EvLoop *lp, R4EvSock *sk) {
    (void)lp;
    (void)sk;
}

static void r4ev_backend_poll(R4EvLoop *lp, uint32_t loop_idx, int has_deadline, uint64_t wait_deadline) {
    uint32_t nfds = lp->watch_count;
    if (nfds == 0U) {
        int wait_ms = r4ev_compute_wait_ms(has_deadline, wait_deadline);
        if (wait_ms > 0) {
            Sleep((DWORD)wait_ms);
        }
        return;
    }

    if (r4ev_net_init() != 0) r4ev_trap_fatal();

    if (lp->wsa_cap < nfds) {
        uint32_t new_cap = lp->wsa_cap ? lp->wsa_cap : 32U;
        while (new_cap < nfds) {
            if (new_cap > (UINT32_MAX / 2U)) r4ev_trap_fatal();
            new_cap *= 2U;
        }
        WSAPOLLFD *np = (WSAPOLLFD *)realloc(lp->wsa_pfds, (size_t)new_cap * sizeof(WSAPOLLFD));
        if (!np) r4ev_trap_fatal();
        lp->wsa_pfds = np;
        int32_t *nh = (int32_t *)realloc(lp->wsa_fdhs, (size_t)new_cap * sizeof(int32_t));
        if (!nh) r4ev_trap_fatal();
        lp->wsa_fdhs = nh;
        lp->wsa_cap = new_cap;
    }

    uint32_t loop_slot = loop_idx + 1U;
    uint32_t active = 0U;
    for (uint32_t i = 0; i < nfds; i++) {
        int32_t fd_h = lp->watches[i];
        R4EvSock *sk = r4ev_try_resolve_sock(fd_h);
        if (!sk || sk->loop_slot != loop_slot || sk->loop_gen != lp->gen) continue;
        short evm = 0;
        if (sk->watch_interest & (uint32_t)R4_EV_READ) evm = (short)(evm | POLLIN);
        if (sk->watch_interest & (uint32_t)R4_EV_WRITE) evm = (short)(evm | POLLOUT);
        lp->wsa_pfds[active].fd = sk->os_fd;
        lp->wsa_pfds[active].events = evm;
        lp->wsa_pfds[active].revents = 0;
        lp->wsa_fdhs[active] = fd_h;
        active++;
    }

    if (active == 0U) {
        int wait_ms = r4ev_compute_wait_ms(has_deadline, wait_deadline);
        if (wait_ms > 0) {
            Sleep((DWORD)wait_ms);
        }
        return;
    }

    int n = 0;
    for (;;) {
        int wait_ms = r4ev_compute_wait_ms(has_deadline, wait_deadline);
        n = WSAPoll(lp->wsa_pfds, (ULONG)active, wait_ms);
        if (n == SOCKET_ERROR) {
            if (r4ev_os_err_intr()) continue;
            r4ev_trap_fatal();
        }
        break;
    }

    if (n <= 0) return;
    for (uint32_t i = 0; i < active; i++) {
        short rev = lp->wsa_pfds[i].revents;
        if (rev == 0) continue;
        int32_t fd_h = lp->wsa_fdhs[i];
        R4EvSock *sk = r4ev_try_resolve_sock(fd_h);
        if (!sk || sk->loop_slot != loop_slot || sk->loop_gen != lp->gen) continue;
        int32_t kind = 0;
        if (rev & (POLLIN | POLLRDNORM)) kind |= R4_EV_READ;
        if (rev & (POLLOUT | POLLWRNORM)) kind |= R4_EV_WRITE;
        if (rev & (POLLERR | POLLNVAL)) kind |= R4_EV_ERR;
        if (rev & POLLHUP) kind |= R4_EV_HUP;
        if (kind != 0) {
            (void)r4ev_push_event(lp, fd_h, kind, sk->watch_tag);
        }
    }
}

#endif

/* ============================================================================
 * 4. Exported Stage-4 Event Loop ABI (19 symbols)
 * ============================================================================
 */

int32_t r4_ev_new(void) {
    uint32_t idx = r4ev_alloc_loop_idx();
    R4EvLoop *lp = &g_loops[idx];
    uint16_t gen = lp->gen;
    memset(lp, 0, sizeof(*lp));
    lp->gen = gen;
#if defined(__linux__)
    int ep = epoll_create1(EPOLL_CLOEXEC);
    if (ep < 0) {
        r4ev_freeq_push(&g_loop_freeq, idx, R4EV_LOOP_MAX_COUNT);
        r4ev_trap_fatal();
    }
    lp->os_fd = ep;
#elif defined(__APPLE__)
    int kq = kqueue();
    if (kq < 0) {
        r4ev_freeq_push(&g_loop_freeq, idx, R4EV_LOOP_MAX_COUNT);
        r4ev_trap_fatal();
    }
    int fd_fl = fcntl(kq, F_GETFD, 0);
    if (fd_fl >= 0) {
        (void)fcntl(kq, F_SETFD, fd_fl | FD_CLOEXEC);
    }
    lp->os_fd = kq;
    lp->poll_epoch = 1U;
#endif
    lp->alive = 1;
    return r4ev_pack_handle(R4EV_LOOP_SLOT_BASE, idx, lp->gen);
}

int32_t r4_ev_free(int32_t ev_h) {
    uint32_t loop_idx = 0;
    R4EvLoop *lp = r4ev_resolve_loop(ev_h, &loop_idx);
    uint32_t loop_slot = loop_idx + 1U;

    /* Clear loop back-pointers on watched sockets so later r4_ev_close is safe. */
    for (uint32_t i = 0; i < lp->watch_count; i++) {
        R4EvSock *sk = r4ev_try_resolve_sock(lp->watches[i]);
        if (sk && sk->loop_slot == loop_slot && sk->loop_gen == lp->gen) {
            sk->loop_slot = 0U;
            sk->loop_gen = 0U;
            sk->watch_pos = R4EV_INVALID_POS;
            sk->watch_interest = 0U;
            sk->watch_tag = 0;
        }
    }

    /* Invalidate all timers belonging to this loop (including fired one-shots). */
    for (uint32_t i = 0; i < lp->timer_count; i++) {
        uint32_t tidx = 0;
        R4EvTimer *tm = r4ev_try_resolve_timer(lp->timers[i], &tidx);
        if (tm && tm->loop_slot == loop_slot && tm->loop_gen == lp->gen) {
            tm->alive = 0;
            tm->fired = 0;
            tm->loop_slot = 0U;
            tm->loop_gen = 0U;
            tm->loop_pos = R4EV_INVALID_POS;
            tm->gen = r4ev_next_gen(tm->gen);
            r4ev_freeq_push(&g_timer_freeq, tidx, R4EV_TIMER_MAX_COUNT);
        }
    }

#if !defined(_WIN32)
    if (lp->os_fd >= 0) {
        (void)close(lp->os_fd);
        lp->os_fd = -1;
    }
#endif
    free(lp->watches);
    lp->watches = NULL;
    lp->watch_count = 0;
    lp->watch_cap = 0;

    free(lp->timers);
    lp->timers = NULL;
    lp->timer_count = 0;
    lp->timer_cap = 0;

    free(lp->events);
    lp->events = NULL;
    lp->event_count = 0;
    lp->event_cap = 0;

#if defined(__linux__)
    free(lp->ep_events);
    lp->ep_events = NULL;
    lp->ep_cap = 0;
#elif defined(__APPLE__)
    free(lp->kq_events);
    lp->kq_events = NULL;
    lp->kq_cap = 0;
#elif defined(_WIN32)
    free(lp->wsa_pfds);
    lp->wsa_pfds = NULL;
    free(lp->wsa_fdhs);
    lp->wsa_fdhs = NULL;
    lp->wsa_cap = 0;
#endif

    lp->alive = 0;
    lp->gen = r4ev_next_gen(lp->gen);
    r4ev_freeq_push(&g_loop_freeq, loop_idx, R4EV_LOOP_MAX_COUNT);
    return 0;
}

int32_t r4_ev_tcp_listen(int32_t port, int32_t backlog) {
    if (port < 0 || port > 65535 || backlog < 1) r4ev_trap_safety();
    if (r4ev_net_init() != 0) return -1;

    r4ev_os_sock_t s = socket(AF_INET, SOCK_STREAM, 0);
    if (s == R4EV_INVALID_SOCK) return -1;

    int yes = 1;
    (void)setsockopt(s, SOL_SOCKET, SO_REUSEADDR, (const char *)&yes, (r4ev_socklen_t)sizeof(yes));

    if (r4ev_os_sock_configure(s) != 0) {
        r4ev_os_sock_close(s);
        return -1;
    }

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = htons((uint16_t)port);

    if (bind(s, (struct sockaddr *)&addr, (r4ev_socklen_t)sizeof(addr)) != 0) {
        r4ev_os_sock_close(s);
        return -1;
    }
    if (listen(s, (int)backlog) != 0) {
        r4ev_os_sock_close(s);
        return -1;
    }
    return r4ev_register_sock(s, 0U);
}

int32_t r4_ev_tcp_local_port(int32_t fd_h) {
    R4EvSock *sk = r4ev_resolve_sock(fd_h, NULL);
    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    r4ev_socklen_t alen = (r4ev_socklen_t)sizeof(addr);
    if (getsockname(sk->os_fd, (struct sockaddr *)&addr, &alen) != 0) {
        return -1;
    }
    return (int32_t)ntohs(addr.sin_port);
}

int32_t r4_ev_tcp_accept(int32_t listen_fd_h) {
    R4EvSock *lsk = r4ev_resolve_sock(listen_fd_h, NULL);
    r4ev_os_sock_t cfd;
    for (;;) {
        cfd = accept(lsk->os_fd, NULL, NULL);
        if (cfd == R4EV_INVALID_SOCK) {
            if (r4ev_os_err_intr()) continue;
            if (r4ev_os_err_wouldblock()) return 0;
            return -1;
        }
        break;
    }
    if (r4ev_os_sock_configure(cfd) != 0) {
        r4ev_os_sock_close(cfd);
        return -1;
    }
    return r4ev_register_sock(cfd, 0U);
}

static int r4ev_is_localhost_ascii(const char *s, int32_t len) {
    static const char k_local[] = "localhost";
    if (len != 9) return 0;
    for (int32_t i = 0; i < 9; i++) {
        char c = s[i];
        if (c >= 'A' && c <= 'Z') c = (char)(c + ('a' - 'A'));
        if (c != k_local[i]) return 0;
    }
    return 1;
}

static int r4ev_parse_ipv4_host(int32_t host_h, int32_t port, struct sockaddr_in *out_addr) {
    int32_t hlen = r4_len(host_h);
    if (hlen <= 0 || hlen >= 256) return -1;

    char host[256];
    for (int32_t i = 0; i < hlen; i++) {
        int32_t b = r4_get8(host_h, i);
        if (b == 0) return -1;
        host[i] = (char)(uint8_t)b;
    }
    host[hlen] = '\0';

    memset(out_addr, 0, sizeof(*out_addr));
    out_addr->sin_family = AF_INET;
    out_addr->sin_port = htons((uint16_t)port);

    if (r4ev_is_localhost_ascii(host, hlen)) {
        out_addr->sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        return 0;
    }
    if (inet_pton(AF_INET, host, &out_addr->sin_addr) != 1) {
        return -1;
    }
    return 0;
}

int32_t r4_ev_tcp_connect(int32_t host_h, int32_t port) {
    if (port < 1 || port > 65535) r4ev_trap_safety();
    struct sockaddr_in addr;
    if (r4ev_parse_ipv4_host(host_h, port, &addr) != 0) return -1;

    if (r4ev_net_init() != 0) return -1;

    r4ev_os_sock_t s = socket(AF_INET, SOCK_STREAM, 0);
    if (s == R4EV_INVALID_SOCK) return -1;
    if (r4ev_os_sock_configure(s) != 0) {
        r4ev_os_sock_close(s);
        return -1;
    }

    int rc = connect(s, (struct sockaddr *)&addr, (r4ev_socklen_t)sizeof(addr));
    if (rc != 0) {
        if (!r4ev_os_err_connect_pending()) {
            r4ev_os_sock_close(s);
            return -1;
        }
    }
    return r4ev_register_sock(s, 0U);
}

int32_t r4_ev_watch(int32_t ev_h, int32_t fd_h, int32_t interest, int32_t tag) {
    uint32_t loop_idx = 0;
    R4EvLoop *lp = r4ev_resolve_loop(ev_h, &loop_idx);
    R4EvSock *sk = r4ev_resolve_sock(fd_h, NULL);
    if (interest < 1 || interest > 3) r4ev_trap_safety();

    uint32_t loop_slot = loop_idx + 1U;
    uint32_t uinterest = (uint32_t)interest;

    if (sk->loop_slot != 0U) {
        if (sk->loop_slot != loop_slot || sk->loop_gen != lp->gen) {
            r4ev_trap_safety();
        }
        r4ev_backend_add_or_mod(lp, sk, fd_h, uinterest, 0);
        sk->watch_interest = uinterest;
        sk->watch_tag = tag;
        return 0;
    }

    r4ev_ensure_loop_watches(lp, lp->watch_count + 1U);
    r4ev_backend_add_or_mod(lp, sk, fd_h, uinterest, 1);
    uint32_t pos = lp->watch_count++;
    lp->watches[pos] = fd_h;
    sk->loop_slot = loop_slot;
    sk->loop_gen = lp->gen;
    sk->watch_pos = pos;
    sk->watch_interest = uinterest;
    sk->watch_tag = tag;
    return 0;
}

int32_t r4_ev_unwatch(int32_t ev_h, int32_t fd_h) {
    uint32_t loop_idx = 0;
    R4EvLoop *lp = r4ev_resolve_loop(ev_h, &loop_idx);
    R4EvSock *sk = r4ev_resolve_sock(fd_h, NULL);

    uint32_t loop_slot = loop_idx + 1U;
    if (sk->loop_slot != loop_slot || sk->loop_gen != lp->gen) {
        return 0;
    }

    r4ev_backend_del(lp, sk);
    r4ev_swap_remove_watch(lp, sk->watch_pos);
    sk->loop_slot = 0U;
    sk->loop_gen = 0U;
    sk->watch_pos = R4EV_INVALID_POS;
    sk->watch_interest = 0U;
    sk->watch_tag = 0;
    return 0;
}

int32_t r4_ev_poll(int32_t ev_h, int32_t timeout_ms) {
    uint32_t loop_idx = 0;
    R4EvLoop *lp = r4ev_resolve_loop(ev_h, &loop_idx);
    if (timeout_ms < -1) r4ev_trap_safety();

    lp->event_count = 0U;

    uint64_t now = r4ev_mono_ms();
    int has_expired = 0;
    int has_pending = 0;
    uint64_t min_deadline = UINT64_MAX;
    uint32_t loop_slot = loop_idx + 1U;

    for (uint32_t i = 0; i < lp->timer_count; i++) {
        R4EvTimer *tm = r4ev_try_resolve_timer(lp->timers[i], NULL);
        if (!tm || tm->fired || tm->loop_slot != loop_slot || tm->loop_gen != lp->gen) continue;
        if (tm->deadline_ms <= now) {
            has_expired = 1;
        } else {
            has_pending = 1;
            if (tm->deadline_ms < min_deadline) min_deadline = tm->deadline_ms;
        }
    }

    int has_deadline = 0;
    uint64_t wait_deadline = 0U;
    if (has_expired) {
        has_deadline = 1;
        wait_deadline = now;
    } else {
        if (timeout_ms >= 0) {
            has_deadline = 1;
            wait_deadline = now + (uint64_t)timeout_ms;
        }
        if (has_pending && (!has_deadline || min_deadline < wait_deadline)) {
            has_deadline = 1;
            wait_deadline = min_deadline;
        }
    }

    r4ev_backend_poll(lp, loop_idx, has_deadline, wait_deadline);

    uint64_t after = r4ev_mono_ms();
    for (uint32_t i = 0; i < lp->timer_count; i++) {
        int32_t th = lp->timers[i];
        R4EvTimer *tm = r4ev_try_resolve_timer(th, NULL);
        if (!tm || tm->fired || tm->loop_slot != loop_slot || tm->loop_gen != lp->gen) continue;
        if (tm->deadline_ms <= after) {
            (void)r4ev_push_event(lp, th, R4_EV_TIMER, tm->tag);
            if (tm->repeat_ms > 0U) {
                if (UINT64_MAX - tm->deadline_ms < tm->repeat_ms) {
                    tm->deadline_ms = UINT64_MAX;
                } else {
                    tm->deadline_ms += tm->repeat_ms;
                }
                if (tm->deadline_ms <= after) {
                    if (UINT64_MAX - after < tm->repeat_ms) {
                        tm->deadline_ms = UINT64_MAX;
                    } else {
                        tm->deadline_ms = after + tm->repeat_ms;
                    }
                }
            } else {
                tm->fired = 1U;
            }
        }
    }

    return (int32_t)lp->event_count;
}

int32_t r4_ev_event_count(int32_t ev_h) {
    R4EvLoop *lp = r4ev_resolve_loop(ev_h, NULL);
    return (int32_t)lp->event_count;
}

int32_t r4_ev_event_fd(int32_t ev_h, int32_t idx) {
    R4EvLoop *lp = r4ev_resolve_loop(ev_h, NULL);
    if (idx < 0 || (uint32_t)idx >= lp->event_count) r4ev_trap_safety();
    return lp->events[(uint32_t)idx].handle;
}

int32_t r4_ev_event_kind(int32_t ev_h, int32_t idx) {
    R4EvLoop *lp = r4ev_resolve_loop(ev_h, NULL);
    if (idx < 0 || (uint32_t)idx >= lp->event_count) r4ev_trap_safety();
    return lp->events[(uint32_t)idx].kind;
}

int32_t r4_ev_event_tag(int32_t ev_h, int32_t idx) {
    R4EvLoop *lp = r4ev_resolve_loop(ev_h, NULL);
    if (idx < 0 || (uint32_t)idx >= lp->event_count) r4ev_trap_safety();
    return lp->events[(uint32_t)idx].tag;
}

int32_t r4_ev_read(int32_t fd_h, int32_t buf_h, int32_t off, int32_t max_len) {
    R4EvSock *sk = r4ev_resolve_sock(fd_h, NULL);
    int32_t blen = r4_len(buf_h);
    if (blen < 0 || off < 0 || max_len < 0 || off > blen || max_len > blen - off) {
        r4ev_trap_safety();
    }
    if (max_len == 0) return 0;

    uint8_t stack_buf[R4EV_STACK_BUF_BYTES];
    uint8_t *tmp = stack_buf;
    int heap_alloc = 0;
    if ((uint32_t)max_len > R4EV_STACK_BUF_BYTES) {
        tmp = (uint8_t *)malloc((size_t)max_len);
        if (!tmp) r4ev_trap_fatal();
        heap_alloc = 1;
    }

    int32_t n = r4ev_os_recv(sk->os_fd, tmp, max_len);
    if (n > 0) {
        for (int32_t i = 0; i < n; i++) {
            (void)r4_set8(buf_h, off + i, (int32_t)tmp[i]);
        }
    }
    if (heap_alloc) free(tmp);
    return n;
}

int32_t r4_ev_write(int32_t fd_h, int32_t buf_h, int32_t off, int32_t len) {
    R4EvSock *sk = r4ev_resolve_sock(fd_h, NULL);
    int32_t blen = r4_len(buf_h);
    if (blen < 0 || off < 0 || len < 0 || off > blen || len > blen - off) {
        r4ev_trap_safety();
    }
    if (len == 0) return 0;

    uint8_t stack_buf[R4EV_STACK_BUF_BYTES];
    uint8_t *tmp = stack_buf;
    int heap_alloc = 0;
    if ((uint32_t)len > R4EV_STACK_BUF_BYTES) {
        tmp = (uint8_t *)malloc((size_t)len);
        if (!tmp) r4ev_trap_fatal();
        heap_alloc = 1;
    }

    for (int32_t i = 0; i < len; i++) {
        tmp[i] = (uint8_t)(r4_get8(buf_h, off + i) & 0xff);
    }

    int32_t n = r4ev_os_send(sk->os_fd, tmp, len);
    if (heap_alloc) free(tmp);
    return n;
}

static int32_t r4ev_close_sock_slot(R4EvSock *sk, uint32_t sidx) {
    if (sk->loop_slot != 0U) {
        uint32_t lidx = sk->loop_slot - 1U;
        if (lidx < g_loop_cap && g_loops[lidx].alive && g_loops[lidx].gen == sk->loop_gen) {
            R4EvLoop *lp = &g_loops[lidx];
            r4ev_backend_del(lp, sk);
            r4ev_swap_remove_watch(lp, sk->watch_pos);
        }
    }

    r4ev_os_sock_close(sk->os_fd);
    sk->os_fd = R4EV_INVALID_SOCK;
    sk->loop_slot = 0U;
    sk->loop_gen = 0U;
    sk->watch_pos = R4EV_INVALID_POS;
    sk->watch_interest = 0U;
    sk->watch_tag = 0;
#if defined(__APPLE__)
    sk->last_poll_epoch = 0U;
    sk->last_ev_idx = 0U;
#endif
    sk->is_udp = 0U;
    sk->alive = 0;
    sk->gen = r4ev_next_gen(sk->gen);
    r4ev_freeq_push(&g_sock_freeq, sidx, R4EV_SOCK_MAX_COUNT);
    return 0;
}

int32_t r4_ev_close(int32_t fd_h) {
    uint32_t sidx = 0;
    R4EvSock *sk = r4ev_resolve_sock(fd_h, &sidx);
    return r4ev_close_sock_slot(sk, sidx);
}

int32_t r4_ev_timer_add(int32_t ev_h, int32_t delay_ms, int32_t repeat_ms, int32_t tag) {
    uint32_t loop_idx = 0;
    R4EvLoop *lp = r4ev_resolve_loop(ev_h, &loop_idx);
    if (delay_ms < 0 || repeat_ms < 0) r4ev_trap_safety();

    r4ev_ensure_loop_timers(lp, lp->timer_count + 1U);
    uint32_t tidx = r4ev_alloc_timer_idx();
    R4EvTimer *tm = &g_timers[tidx];
    uint64_t now = r4ev_mono_ms();
    uint64_t d = (uint64_t)delay_ms;
    tm->deadline_ms = (UINT64_MAX - now < d) ? UINT64_MAX : (now + d);
    tm->repeat_ms = (uint64_t)repeat_ms;
    tm->loop_slot = loop_idx + 1U;
    tm->loop_gen = lp->gen;
    tm->loop_pos = lp->timer_count;
    tm->tag = tag;
    tm->fired = 0U;
    tm->alive = 1U;

    int32_t th = r4ev_pack_handle(R4EV_TIMER_SLOT_BASE, tidx, tm->gen);
    lp->timers[lp->timer_count++] = th;
    return th;
}

int32_t r4_ev_timer_cancel(int32_t ev_h, int32_t timer_h) {
    uint32_t loop_idx = 0;
    R4EvLoop *lp = r4ev_resolve_loop(ev_h, &loop_idx);
    uint32_t tidx = 0;
    R4EvTimer *tm = r4ev_resolve_timer(timer_h, &tidx);

    uint32_t loop_slot = loop_idx + 1U;
    if (tm->loop_slot != loop_slot || tm->loop_gen != lp->gen) {
        r4ev_trap_safety();
    }

    r4ev_swap_remove_timer(lp, tm->loop_pos);
    tm->alive = 0;
    tm->fired = 0;
    tm->loop_slot = 0U;
    tm->loop_gen = 0U;
    tm->loop_pos = R4EV_INVALID_POS;
    tm->gen = r4ev_next_gen(tm->gen);
    r4ev_freeq_push(&g_timer_freeq, tidx, R4EV_TIMER_MAX_COUNT);
    return 0;
}

int32_t r4_ev_now_ms(void) {
    return (int32_t)(r4ev_mono_ms() & 0x7fffffffULL);
}

/* ============================================================================
 * 5. Portable Non-Blocking IPv4 UDP Socket Primitives (5 symbols)
 *    Handles share R4EvSock so r4_ev_watch/unwatch/poll work identically.
 * ============================================================================
 */

int32_t r4_ev_udp_bind(int32_t port) {
    if (port < 0 || port > 65535) r4ev_trap_safety();
    if (r4ev_net_init() != 0) return -1;

    r4ev_os_sock_t s = socket(AF_INET, SOCK_DGRAM, 0);
    if (s == R4EV_INVALID_SOCK) return -1;

    int yes = 1;
    (void)setsockopt(s, SOL_SOCKET, SO_REUSEADDR, (const char *)&yes, (r4ev_socklen_t)sizeof(yes));

    if (r4ev_os_sock_configure(s) != 0) {
        r4ev_os_sock_close(s);
        return -1;
    }

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = htons((uint16_t)port);

    if (bind(s, (struct sockaddr *)&addr, (r4ev_socklen_t)sizeof(addr)) != 0) {
        r4ev_os_sock_close(s);
        return -1;
    }
    return r4ev_register_sock(s, 1U);
}

int32_t r4_ev_udp_local_port(int32_t udp_h) {
    R4EvSock *sk = r4ev_resolve_udp(udp_h, NULL);
    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    r4ev_socklen_t alen = (r4ev_socklen_t)sizeof(addr);
    if (getsockname(sk->os_fd, (struct sockaddr *)&addr, &alen) != 0) {
        return -1;
    }
    return (int32_t)ntohs(addr.sin_port);
}

int32_t r4_ev_udp_send(
    int32_t udp_h,
    int32_t host_h,
    int32_t port,
    int32_t buf_h,
    int32_t off,
    int32_t len
) {
    R4EvSock *sk = r4ev_resolve_udp(udp_h, NULL);
    if (port < 1 || port > 65535) r4ev_trap_safety();

    int32_t blen = r4_len(buf_h);
    if (blen < 0 || off < 0 || len < 0 || off > blen || len > blen - off) {
        r4ev_trap_safety();
    }

    struct sockaddr_in addr;
    if (r4ev_parse_ipv4_host(host_h, port, &addr) != 0) return -1;

    uint8_t stack_buf[R4EV_STACK_BUF_BYTES];
    uint8_t *tmp = stack_buf;
    int heap_alloc = 0;
    if ((uint32_t)len > R4EV_STACK_BUF_BYTES) {
        tmp = (uint8_t *)malloc((size_t)len);
        if (!tmp) r4ev_trap_fatal();
        heap_alloc = 1;
    }

    for (int32_t i = 0; i < len; i++) {
        tmp[i] = (uint8_t)(r4_get8(buf_h, off + i) & 0xff);
    }

    int32_t n = r4ev_os_sendto(sk->os_fd, tmp, len, &addr);
    if (heap_alloc) free(tmp);
    return n;
}

int32_t r4_ev_udp_recv(
    int32_t udp_h,
    int32_t buf_h,
    int32_t off,
    int32_t max_len,
    int32_t meta_h
) {
    R4EvSock *sk = r4ev_resolve_udp(udp_h, NULL);
    int32_t blen = r4_len(buf_h);
    if (blen < 0 || off < 0 || max_len < 0 || off > blen || max_len > blen - off) {
        r4ev_trap_safety();
    }
    if (meta_h < 0) r4ev_trap_safety();
    if (meta_h > 0) {
        int32_t mlen = r4_len(meta_h);
        if (mlen < 4) r4ev_trap_safety();
    }
    if (max_len == 0) return 0;

    uint8_t stack_buf[R4EV_STACK_BUF_BYTES];
    uint8_t *tmp = stack_buf;
    int heap_alloc = 0;
    if ((uint32_t)max_len > R4EV_STACK_BUF_BYTES) {
        tmp = (uint8_t *)malloc((size_t)max_len);
        if (!tmp) r4ev_trap_fatal();
        heap_alloc = 1;
    }

    struct sockaddr_in from;
    int32_t n = r4ev_os_recvfrom(sk->os_fd, tmp, max_len, &from);
    if (n >= 0) {
        for (int32_t i = 0; i < n; i++) {
            (void)r4_set8(buf_h, off + i, (int32_t)tmp[i]);
        }
        if (meta_h > 0) {
            uint32_t pv = (from.sin_family == AF_INET) ? (uint32_t)ntohs(from.sin_port) : 0U;
            (void)r4_set8(meta_h, 0, (int32_t)(pv & 0xffU));
            (void)r4_set8(meta_h, 1, (int32_t)((pv >> 8) & 0xffU));
            (void)r4_set8(meta_h, 2, (int32_t)((pv >> 16) & 0xffU));
            (void)r4_set8(meta_h, 3, (int32_t)((pv >> 24) & 0xffU));
        }
    }
    if (heap_alloc) free(tmp);
    return n;
}

int32_t r4_ev_udp_close(int32_t udp_h) {
    uint32_t sidx = 0;
    R4EvSock *sk = r4ev_resolve_udp(udp_h, &sidx);
    return r4ev_close_sock_slot(sk, sidx);
}
