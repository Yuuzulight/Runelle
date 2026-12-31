#if defined(_WIN32)
#ifndef _CRT_SECURE_NO_WARNINGS
#define _CRT_SECURE_NO_WARNINGS
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef SECURITY_WIN32
#define SECURITY_WIN32
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <security.h>
#include <schannel.h>
#include <wincrypt.h>
#include <errno.h>
#include <limits.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef _MSC_VER
#pragma comment(lib, "ws2_32.lib")
#pragma comment(lib, "secur32.lib")
#pragma comment(lib, "crypt32.lib")
#endif
#else
#if defined(__APPLE__)
#define _DARWIN_C_SOURCE
#else
#define _POSIX_C_SOURCE 200809L
#endif
#include <arpa/inet.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <math.h>
#include <netdb.h>
#include <netinet/in.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#endif

/* ============================================================================
 * Runelle Stage-4 Portable Agent, TLS, Subprocess, IEEE-754 f64 & Virtual-I/O
 * Companion Runtime (Pure C11)
 *
 * Supported targets:
 *   - Linux x64 / ARM64 : POSIX sockets + poll() + fork/execvp + OpenSSL dlopen
 *                         (zero extra link flags; NEEDED stays libc.so.6 only)
 *   - macOS ARM64 / x64 : POSIX sockets + poll() + fork/execvp + OpenSSL dlopen
 *                         (Homebrew/local/system dylib probing, graceful absent)
 *   - Windows x64 (MSVC): WinSock2 + WSAPoll + Windows Schannel SSPI (TLS 1.2/1.3
 *                         with exclusive PEM CA & hostname validation via
 *                         CryptoAPI) + Win32 CreatePipe/CreateProcessA
 *
 * Links cleanly alongside runtime-stage4-portable.c (or runtime-stage4.c)
 * strictly through public r4_* handle helpers:
 *   r4_alloc, r4_free, r4_len, r4_get8, r4_set8, r4_get32, r4_set32, r4_clock_ms
 *
 * Deterministic trap codes (matching Stage-4 runtime conventions):
 *   exit 2: invalid/freed handle, bounds/argument error, double-free.
 *   exit 3: NaN/Inf on checked f64 ops, overflow, OOM / fatal error.
 * ============================================================================
 */

/* Public handle-interop functions exported by runtime-stage4(-portable).o */
extern int32_t r4_alloc(int32_t bytes);
extern int32_t r4_free(int32_t h);
extern int32_t r4_len(int32_t h);
extern int32_t r4_get8(int32_t h, int32_t idx);
extern int32_t r4_set8(int32_t h, int32_t idx, int32_t v);
extern int32_t r4_get32(int32_t h, int32_t idx);
extern int32_t r4_set32(int32_t h, int32_t idx, int32_t v);
extern int32_t r4_clock_ms(void);

#if defined(_MSC_VER)
#define R4A_NORETURN __declspec(noreturn)
#else
#define R4A_NORETURN _Noreturn
#endif

static R4A_NORETURN void agent_trap_safety(void) {
    _exit(2);
}

static R4A_NORETURN void agent_trap_fatal(void) {
    _exit(3);
}

/* ============================================================================
 * 0. Platform Primitives (Time, Sockets, Polling)
 * ============================================================================
 */

#if defined(_WIN32)
typedef SOCKET r4a_sock_t;
typedef int    r4a_socklen_t;
#define R4A_INVALID_SOCK INVALID_SOCKET
#define R4A_SEND_FLAGS   0

static int g_wsa_inited = 0;

static int agent_net_init(void) {
    if (!g_wsa_inited) {
        WSADATA wsa;
        if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) return -1;
        g_wsa_inited = 1;
    }
    return 0;
}

static int64_t monotonic_now_ms(void) {
    return (int64_t)GetTickCount64();
}

static void sock_close_raw(r4a_sock_t fd) {
    (void)closesocket(fd);
}

static int sock_set_nonblock(r4a_sock_t fd, int enable) {
    u_long mode = enable ? 1UL : 0UL;
    return (ioctlsocket(fd, FIONBIO, &mode) == 0) ? 0 : -1;
}

static void sock_configure(r4a_sock_t fd) {
    (void)SetHandleInformation((HANDLE)fd, HANDLE_FLAG_INHERIT, 0);
}

static int sock_last_err_wouldblock(void) {
    int e = WSAGetLastError();
    return (e == WSAEWOULDBLOCK || e == WSAEINPROGRESS) ? 1 : 0;
}

static int sock_last_err_intr(void) {
    return (WSAGetLastError() == WSAEINTR) ? 1 : 0;
}

static int poll_fd_events(r4a_sock_t fd, short events, int timeout_ms) {
    WSAPOLLFD pfd;
    pfd.fd = fd;
    pfd.events = events;
    pfd.revents = 0;
    int64_t deadline = (timeout_ms > 0) ? (monotonic_now_ms() + (int64_t)timeout_ms) : 0;
    for (;;) {
        int wait_ms = timeout_ms;
        if (timeout_ms > 0) {
            int64_t rem = deadline - monotonic_now_ms();
            if (rem <= 0) return 0;
            wait_ms = (rem > (int64_t)INT_MAX) ? INT_MAX : (int)rem;
        } else if (timeout_ms < 0) {
            wait_ms = -1;
        }
        int rc = WSAPoll(&pfd, 1, wait_ms);
        if (rc == SOCKET_ERROR) {
            if (sock_last_err_intr()) continue;
            return -1;
        }
        if (rc == 0) return 0;
        if (pfd.revents & POLLNVAL) return -1;
        return 1;
    }
}

/* Uses select() with writefds+exceptfds to avoid legacy WSAPoll connect quirks. */
static int win32_wait_connect(r4a_sock_t fd, int timeout_ms) {
    if (timeout_ms <= 0) return 0;
    int64_t deadline = monotonic_now_ms() + (int64_t)timeout_ms;
    for (;;) {
        int64_t rem = deadline - monotonic_now_ms();
        if (rem <= 0) return 0;
        fd_set wfds;
        fd_set efds;
        FD_ZERO(&wfds);
        FD_ZERO(&efds);
        FD_SET(fd, &wfds);
        FD_SET(fd, &efds);
        struct timeval tv;
        tv.tv_sec = (long)(rem / 1000LL);
        tv.tv_usec = (long)((rem % 1000LL) * 1000LL);
        int rc = select(0, NULL, &wfds, &efds, &tv);
        if (rc == SOCKET_ERROR) {
            if (sock_last_err_intr()) continue;
            return -1;
        }
        if (rc == 0) return 0;
        int so_err = 0;
        r4a_socklen_t slen = (r4a_socklen_t)sizeof(so_err);
        if (getsockopt(fd, SOL_SOCKET, SO_ERROR, (char *)&so_err, &slen) != 0) {
            return -1;
        }
        if (FD_ISSET(fd, &efds) || so_err != 0) return -1;
        if (FD_ISSET(fd, &wfds)) return 1;
        return -1;
    }
}

static int sock_send_raw(r4a_sock_t fd, const uint8_t *buf, size_t len) {
    int chunk = (len > 16777216U) ? 16777216 : (int)len;
    return send(fd, (const char *)buf, chunk, R4A_SEND_FLAGS);
}

static int sock_recv_raw(r4a_sock_t fd, uint8_t *buf, size_t len) {
    int chunk = (len > 16777216U) ? 16777216 : (int)len;
    return recv(fd, (char *)buf, chunk, 0);
}
#else
typedef int       r4a_sock_t;
typedef socklen_t r4a_socklen_t;
#define R4A_INVALID_SOCK (-1)
#ifdef MSG_NOSIGNAL
#define R4A_SEND_FLAGS MSG_NOSIGNAL
#else
#define R4A_SEND_FLAGS 0
#endif

static int agent_net_init(void) {
    return 0;
}

static int64_t monotonic_now_ms(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0) return 0;
    return (int64_t)ts.tv_sec * 1000LL + (int64_t)ts.tv_nsec / 1000000LL;
}

static void sock_close_raw(r4a_sock_t fd) {
    (void)close(fd);
}

static int set_fd_cloexec(int fd) {
    int flags = fcntl(fd, F_GETFD, 0);
    if (flags < 0) return -1;
    return fcntl(fd, F_SETFD, flags | FD_CLOEXEC);
}

static int sock_set_nonblock(r4a_sock_t fd, int enable) {
    int flags = fcntl(fd, F_GETFL, 0);
    if (flags < 0) return -1;
    if (enable) {
        flags |= O_NONBLOCK;
    } else {
        flags &= ~O_NONBLOCK;
    }
    return fcntl(fd, F_SETFL, flags);
}

static void sock_configure(r4a_sock_t fd) {
    (void)set_fd_cloexec(fd);
#if defined(SO_NOSIGPIPE)
    int yes = 1;
    (void)setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, (socklen_t)sizeof(yes));
#endif
}

static int sock_last_err_wouldblock(void) {
    return (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINPROGRESS) ? 1 : 0;
}

static int sock_last_err_intr(void) {
    return (errno == EINTR) ? 1 : 0;
}

static int poll_fd_events(r4a_sock_t fd, short events, int timeout_ms) {
    struct pollfd pfd;
    pfd.fd = fd;
    pfd.events = events;
    pfd.revents = 0;
    int64_t deadline = (timeout_ms > 0) ? (monotonic_now_ms() + (int64_t)timeout_ms) : 0;
    for (;;) {
        int wait_ms = timeout_ms;
        if (timeout_ms > 0) {
            int64_t rem = deadline - monotonic_now_ms();
            if (rem <= 0) return 0;
            wait_ms = (rem > (int64_t)INT_MAX) ? INT_MAX : (int)rem;
        } else if (timeout_ms < 0) {
            wait_ms = -1;
        }
        int rc = poll(&pfd, 1, wait_ms);
        if (rc < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        if (rc == 0) return 0;
        if (pfd.revents & POLLNVAL) return -1;
        return 1;
    }
}

static ssize_t sock_send_raw(r4a_sock_t fd, const uint8_t *buf, size_t len) {
    return send(fd, buf, len, R4A_SEND_FLAGS);
}

static ssize_t sock_recv_raw(r4a_sock_t fd, uint8_t *buf, size_t len) {
    return recv(fd, buf, len, 0);
}
#endif

/* ============================================================================
 * 1. Managed Heap Handle Interop Helpers (via public r4_* symbols)
 * ============================================================================
 */

static uint8_t *handle_to_bytes(int32_t h, size_t *out_len) {
    int32_t n = r4_len(h);
    if (n < 0) agent_trap_safety();
    size_t un = (size_t)(uint32_t)n;
    uint8_t *buf = (uint8_t *)malloc(un ? un : 1U);
    if (!buf) agent_trap_fatal();
    size_t words = un / 4U;
    for (size_t i = 0; i < words; i++) {
        uint32_t w = (uint32_t)r4_get32(h, (int32_t)i);
        memcpy(buf + i * 4U, &w, 4U);
    }
    for (size_t i = words * 4U; i < un; i++) {
        buf[i] = (uint8_t)r4_get8(h, (int32_t)i);
    }
    *out_len = un;
    return buf;
}

static char *handle_to_cstr(int32_t h) {
    int32_t n = r4_len(h);
    if (n < 0) agent_trap_safety();
    size_t un = (size_t)(uint32_t)n;
    char *out = (char *)malloc(un + 1U);
    if (!out) agent_trap_fatal();
    for (size_t i = 0; i < un; i++) {
        int32_t b = r4_get8(h, (int32_t)i);
        if (b == 0) {
            free(out);
            return NULL;
        }
        out[i] = (char)(uint8_t)b;
    }
    out[un] = '\0';
    return out;
}

static int32_t bytes_to_handle(const uint8_t *buf, size_t len) {
    if (len > 67108864U) agent_trap_fatal();
    int32_t h = r4_alloc((int32_t)len);
    size_t words = len / 4U;
    for (size_t i = 0; i < words; i++) {
        uint32_t w = 0;
        memcpy(&w, buf + i * 4U, 4U);
        (void)r4_set32(h, (int32_t)i, (int32_t)w);
    }
    for (size_t i = words * 4U; i < len; i++) {
        (void)r4_set8(h, (int32_t)i, (int32_t)buf[i]);
    }
    return h;
}

static int32_t cstr_to_handle(const char *s) {
    return bytes_to_handle((const uint8_t *)s, strlen(s));
}

static int is_ip_literal(const char *host) {
    struct in_addr a4;
    struct in6_addr a6;
    return (inet_pton(AF_INET, host, &a4) == 1) || (inet_pton(AF_INET6, host, &a6) == 1);
}

/* ============================================================================
 * 2. Disjoint Handle Domains for Net, TLS, and Subprocess Tables
 *    Net handles:  1 .. 1024
 *    TLS handles:  1025 .. 2048
 *    Proc handles: 2049 .. 3072
 * ============================================================================
 */

enum {
    R4_AGENT_NET_BASE  = 1,
    R4_AGENT_NET_MAX   = 1024,
    R4_AGENT_TLS_BASE  = 1025,
    R4_AGENT_TLS_MAX   = 1024,
    R4_AGENT_PROC_BASE = 2049,
    R4_AGENT_PROC_MAX  = 1024
};

typedef struct {
    r4a_sock_t fd;
    uint8_t    used;
    uint8_t    tls_owned;
} AgentNetSlot;

static AgentNetSlot g_net_slots[R4_AGENT_NET_MAX];

static int32_t net_register(r4a_sock_t os_fd) {
    for (int i = 0; i < R4_AGENT_NET_MAX; i++) {
        if (!g_net_slots[i].used) {
            g_net_slots[i].used = 1;
            g_net_slots[i].fd = os_fd;
            g_net_slots[i].tls_owned = 0;
            return (int32_t)(R4_AGENT_NET_BASE + i);
        }
    }
    sock_close_raw(os_fd);
    return -1;
}

static AgentNetSlot *net_resolve(int32_t h) {
    if (h < R4_AGENT_NET_BASE || h >= R4_AGENT_NET_BASE + R4_AGENT_NET_MAX) return NULL;
    AgentNetSlot *s = &g_net_slots[h - R4_AGENT_NET_BASE];
    if (!s->used || s->fd == R4A_INVALID_SOCK) return NULL;
    return s;
}

int32_t r4_net_connect(int32_t host_h, int32_t port, int32_t timeout_ms) {
    if (timeout_ms < 0) agent_trap_safety();
    if (port <= 0 || port > 65535) return -1;
    if (agent_net_init() != 0) return -1;
    char *host = handle_to_cstr(host_h);
    if (!host || host[0] == '\0') {
        free(host);
        return -1;
    }

    char port_str[16];
    (void)snprintf(port_str, sizeof(port_str), "%d", (int)port);

    struct addrinfo hints;
    memset(&hints, 0, sizeof(hints));
    hints.ai_family = AF_UNSPEC;
    hints.ai_socktype = SOCK_STREAM;

    struct addrinfo *res = NULL;
    int gai = getaddrinfo(host, port_str, &hints, &res);
    free(host);
    if (gai != 0 || !res) return -1;

    int eff_timeout = (timeout_ms == 0) ? 10000 : (int)timeout_ms;
    int64_t deadline = monotonic_now_ms() + (int64_t)eff_timeout;
    r4a_sock_t connected_fd = R4A_INVALID_SOCK;

    for (struct addrinfo *ai = res; ai != NULL; ai = ai->ai_next) {
        r4a_sock_t fd = socket(ai->ai_family, ai->ai_socktype, ai->ai_protocol);
        if (fd == R4A_INVALID_SOCK) continue;
        sock_configure(fd);
        if (sock_set_nonblock(fd, 1) != 0) {
            sock_close_raw(fd);
            continue;
        }

        int rc = connect(fd, ai->ai_addr, (r4a_socklen_t)ai->ai_addrlen);
        if (rc == 0) {
            connected_fd = fd;
            break;
        }
        if (sock_last_err_wouldblock() || sock_last_err_intr()) {
            int64_t rem = deadline - monotonic_now_ms();
            if (rem <= 0) {
                sock_close_raw(fd);
                break;
            }
            int wait_ms = (rem > (int64_t)INT_MAX) ? INT_MAX : (int)rem;
#if defined(_WIN32)
            if (win32_wait_connect(fd, wait_ms) > 0) {
                connected_fd = fd;
                break;
            }
#else
            if (poll_fd_events(fd, POLLOUT, wait_ms) > 0) {
                int so_err = 0;
                r4a_socklen_t slen = (r4a_socklen_t)sizeof(so_err);
                if (getsockopt(fd, SOL_SOCKET, SO_ERROR, &so_err, &slen) == 0 && so_err == 0) {
                    connected_fd = fd;
                    break;
                }
            }
#endif
        }
        sock_close_raw(fd);
    }

    freeaddrinfo(res);
    if (connected_fd == R4A_INVALID_SOCK) return -1;
    return net_register(connected_fd);
}

static int sock_send_all_deadline(r4a_sock_t fd, const uint8_t *buf, size_t len, int64_t deadline) {
    size_t off = 0;
    while (off < len) {
#if defined(_WIN32)
        int n = sock_send_raw(fd, buf + off, len - off);
        if (n == SOCKET_ERROR) {
#else
        ssize_t n = sock_send_raw(fd, buf + off, len - off);
        if (n < 0) {
#endif
            if (sock_last_err_intr()) continue;
            if (sock_last_err_wouldblock()) {
                int64_t rem = deadline - monotonic_now_ms();
                if (rem <= 0) return -1;
                int wait_ms = (rem > (int64_t)INT_MAX) ? INT_MAX : (int)rem;
                if (poll_fd_events(fd, POLLOUT, wait_ms) <= 0) return -1;
                continue;
            }
            return -1;
        }
        if (n == 0) return -1;
        off += (size_t)n;
    }
    return 0;
}

static int sock_recv_some_timeout(r4a_sock_t fd, uint8_t *buf, size_t max_len, int32_t timeout_ms, size_t *out_n) {
    int64_t deadline = (timeout_ms > 0) ? (monotonic_now_ms() + (int64_t)timeout_ms) : 0;
    for (;;) {
#if defined(_WIN32)
        int n = sock_recv_raw(fd, buf, max_len);
        if (n != SOCKET_ERROR) {
            *out_n = (size_t)n;
            return 0;
        }
#else
        ssize_t n = sock_recv_raw(fd, buf, max_len);
        if (n >= 0) {
            *out_n = (size_t)n;
            return 0;
        }
#endif
        if (sock_last_err_intr()) continue;
        if (sock_last_err_wouldblock()) {
            if (timeout_ms == 0) return -2;
            int wait_ms = -1;
            if (timeout_ms > 0) {
                int64_t rem = deadline - monotonic_now_ms();
                if (rem <= 0) return -2;
                wait_ms = (rem > (int64_t)INT_MAX) ? INT_MAX : (int)rem;
            }
            int prc = poll_fd_events(fd, POLLIN, wait_ms);
            if (prc == 0) return -2;
            if (prc < 0) return -1;
            continue;
        }
        return -1;
    }
}

int32_t r4_net_send(int32_t fd, int32_t data_h) {
    AgentNetSlot *s = net_resolve(fd);
    size_t len = 0;
    uint8_t *buf = handle_to_bytes(data_h, &len);
    if (!s) {
        free(buf);
        return -1;
    }
    int64_t deadline = monotonic_now_ms() + 10000LL;
    int rc = sock_send_all_deadline(s->fd, buf, len, deadline);
    free(buf);
    return (rc == 0) ? (int32_t)len : -1;
}

int32_t r4_net_recv(int32_t fd, int32_t max_bytes, int32_t timeout_ms) {
    if (max_bytes < 0) agent_trap_safety();
    AgentNetSlot *s = net_resolve(fd);
    if (!s) return -1;
    if (max_bytes == 0) return r4_alloc(0);
    if (max_bytes > 16777216) max_bytes = 16777216;

    uint8_t *tmp = (uint8_t *)malloc((size_t)max_bytes);
    if (!tmp) agent_trap_fatal();

    size_t got = 0;
    int rc = sock_recv_some_timeout(s->fd, tmp, (size_t)max_bytes, timeout_ms, &got);
    if (rc < 0) {
        free(tmp);
        return (int32_t)rc;
    }
    int32_t h = bytes_to_handle(tmp, got);
    free(tmp);
    return h;
}

int32_t r4_net_close(int32_t fd) {
    AgentNetSlot *s = net_resolve(fd);
    if (!s) return -1;
    sock_close_raw(s->fd);
    s->fd = R4A_INVALID_SOCK;
    s->used = 0;
    s->tls_owned = 0;
    return 0;
}

/* ============================================================================
 * 3. Portable TLS 1.2 / 1.3
 *    - Windows x64: Native Schannel SSPI + CryptoAPI custom PEM CA & SNI check
 *    - Linux / macOS: System OpenSSL 3 via dlopen() (zero extra link flags)
 * ============================================================================
 */

#if defined(_WIN32)

#ifdef SP_PROT_TLS1_3_CLIENT
#define R4A_TLS_PROTOS_WITH_13 (SP_PROT_TLS1_2_CLIENT | SP_PROT_TLS1_3_CLIENT)
#else
#define R4A_TLS_PROTOS_WITH_13 SP_PROT_TLS1_2_CLIENT
#endif

enum {
    R4A_TLS_MAX_ENC_BUF = 4194304U,
    R4A_TLS_MAX_DEC_BUF = 16777216U
};

typedef struct {
    CredHandle                cred;
    CtxtHandle                ctxt;
    SecPkgContext_StreamSizes sizes;
    int                       has_cred;
    int                       has_ctxt;
    int                       has_sizes;
    uint8_t                  *enc_buf;
    size_t                    enc_len;
    size_t                    enc_cap;
    uint8_t                  *dec_buf;
    size_t                    dec_off;
    size_t                    dec_len;
    size_t                    dec_cap;
    int                       eof;
    int32_t                   sock_handle;
    r4a_sock_t                os_fd;
    uint8_t                   used;
} AgentTlsSlot;

static AgentTlsSlot g_tls_slots[R4_AGENT_TLS_MAX];

static AgentTlsSlot *tls_resolve(int32_t h) {
    if (h < R4_AGENT_TLS_BASE || h >= R4_AGENT_TLS_BASE + R4_AGENT_TLS_MAX) return NULL;
    AgentTlsSlot *s = &g_tls_slots[h - R4_AGENT_TLS_BASE];
    if (!s->used || !s->has_ctxt) return NULL;
    return s;
}

static int buf_reserve(uint8_t **buf, size_t *cap, size_t need, size_t max_cap) {
    if (need <= *cap) return 0;
    if (need > max_cap) return -1;
    size_t ncap = (*cap > 0) ? *cap : 32768U;
    while (ncap < need) {
        if (ncap > max_cap / 2U) {
            ncap = max_cap;
            break;
        }
        ncap *= 2U;
    }
    uint8_t *nb = (uint8_t *)realloc(*buf, ncap);
    if (!nb) return -1;
    *buf = nb;
    *cap = ncap;
    return 0;
}

static void tls_slot_destroy(AgentTlsSlot *ts) {
    if (ts->has_ctxt) {
        (void)DeleteSecurityContext(&ts->ctxt);
        ts->has_ctxt = 0;
    }
    if (ts->has_cred) {
        (void)FreeCredentialsHandle(&ts->cred);
        ts->has_cred = 0;
    }
    free(ts->enc_buf);
    free(ts->dec_buf);
    ts->enc_buf = NULL;
    ts->enc_len = 0;
    ts->enc_cap = 0;
    ts->dec_buf = NULL;
    ts->dec_off = 0;
    ts->dec_len = 0;
    ts->dec_cap = 0;
    ts->has_sizes = 0;
    ts->eof = 0;
    ts->sock_handle = -1;
    ts->os_fd = R4A_INVALID_SOCK;
    ts->used = 0;
}

static int schannel_read_more(AgentTlsSlot *ts, int32_t timeout_ms) {
    if (buf_reserve(&ts->enc_buf, &ts->enc_cap, ts->enc_len + 16384U, R4A_TLS_MAX_ENC_BUF) != 0) {
        return -1;
    }
    size_t avail = ts->enc_cap - ts->enc_len;
    size_t got = 0;
    int rc = sock_recv_some_timeout(ts->os_fd, ts->enc_buf + ts->enc_len, avail, timeout_ms, &got);
    if (rc < 0) return rc;
    if (got == 0) return 0;
    ts->enc_len += got;
    return 1;
}

static int schannel_remaining_ms(int64_t deadline) {
    int64_t rem = deadline - monotonic_now_ms();
    if (rem <= 0) return 0;
    return (rem > (int64_t)INT_MAX) ? INT_MAX : (int)rem;
}

static int schannel_handshake_loop(AgentTlsSlot *ts, const char *sni, int64_t deadline, int is_initial) {
    DWORD req_flags = ISC_REQ_SEQUENCE_DETECT |
                      ISC_REQ_REPLAY_DETECT |
                      ISC_REQ_CONFIDENTIALITY |
                      ISC_REQ_EXTENDED_ERROR |
                      ISC_REQ_ALLOCATE_MEMORY |
                      ISC_REQ_STREAM;
    SEC_CHAR *target_name = (sni && sni[0] != '\0' && !is_ip_literal(sni)) ? (SEC_CHAR *)sni : NULL;
    int first_call = is_initial ? 1 : 0;

    for (;;) {
        SecBuffer in_bufs[2];
        SecBufferDesc in_desc;
        SecBufferDesc *p_in_desc = NULL;

        if (!first_call) {
            if (ts->enc_len == 0) {
                int rem = schannel_remaining_ms(deadline);
                if (rem <= 0) return -1;
                int rrc = schannel_read_more(ts, rem);
                if (rrc <= 0) return -1;
            }
            in_bufs[0].pvBuffer = ts->enc_buf;
            in_bufs[0].cbBuffer = (unsigned long)ts->enc_len;
            in_bufs[0].BufferType = SECBUFFER_TOKEN;
            in_bufs[1].pvBuffer = NULL;
            in_bufs[1].cbBuffer = 0;
            in_bufs[1].BufferType = SECBUFFER_EMPTY;
            in_desc.ulVersion = SECBUFFER_VERSION;
            in_desc.cBuffers = 2;
            in_desc.pBuffers = in_bufs;
            p_in_desc = &in_desc;
        }

        SecBuffer out_bufs[1];
        out_bufs[0].pvBuffer = NULL;
        out_bufs[0].cbBuffer = 0;
        out_bufs[0].BufferType = SECBUFFER_TOKEN;
        SecBufferDesc out_desc;
        out_desc.ulVersion = SECBUFFER_VERSION;
        out_desc.cBuffers = 1;
        out_desc.pBuffers = out_bufs;

        ULONG out_attr = 0;
        TimeStamp expiry;
        memset(&expiry, 0, sizeof(expiry));

        SECURITY_STATUS sc = InitializeSecurityContextA(
            &ts->cred,
            first_call ? NULL : &ts->ctxt,
            target_name,
            req_flags,
            0,
            0,
            p_in_desc,
            0,
            &ts->ctxt,
            &out_desc,
            &out_attr,
            &expiry
        );
        if (first_call && (sc == SEC_I_CONTINUE_NEEDED || sc == SEC_E_OK)) {
            ts->has_ctxt = 1;
        }
        first_call = 0;

        if (out_bufs[0].cbBuffer > 0 && out_bufs[0].pvBuffer != NULL) {
            int src = sock_send_all_deadline(
                ts->os_fd,
                (const uint8_t *)out_bufs[0].pvBuffer,
                (size_t)out_bufs[0].cbBuffer,
                deadline
            );
            (void)FreeContextBuffer(out_bufs[0].pvBuffer);
            if (src != 0) return -1;
        }

        if (sc == SEC_E_INCOMPLETE_MESSAGE) {
            int rem = schannel_remaining_ms(deadline);
            if (rem <= 0) return -1;
            int rrc = schannel_read_more(ts, rem);
            if (rrc <= 0) return -1;
            continue;
        }

        if (sc == SEC_I_CONTINUE_NEEDED) {
            if (p_in_desc && in_bufs[1].BufferType == SECBUFFER_EXTRA && in_bufs[1].cbBuffer > 0) {
                size_t extra = (size_t)in_bufs[1].cbBuffer;
                if (extra <= ts->enc_len) {
                    memmove(ts->enc_buf, ts->enc_buf + (ts->enc_len - extra), extra);
                    ts->enc_len = extra;
                } else {
                    ts->enc_len = 0;
                }
            } else {
                ts->enc_len = 0;
            }
            continue;
        }

        if (sc == SEC_E_OK) {
            ts->has_ctxt = 1;
            if (p_in_desc && in_bufs[1].BufferType == SECBUFFER_EXTRA && in_bufs[1].cbBuffer > 0) {
                size_t extra = (size_t)in_bufs[1].cbBuffer;
                if (extra <= ts->enc_len) {
                    memmove(ts->enc_buf, ts->enc_buf + (ts->enc_len - extra), extra);
                    ts->enc_len = extra;
                } else {
                    ts->enc_len = 0;
                }
            } else {
                ts->enc_len = 0;
            }
            return 0;
        }

        return -1;
    }
}

static HCERTSTORE load_pem_ca_store(const char *ca_file) {
    FILE *fp = fopen(ca_file, "rb");
    if (!fp) return NULL;
    if (fseek(fp, 0, SEEK_END) != 0) {
        (void)fclose(fp);
        return NULL;
    }
    long fsz = ftell(fp);
    if (fsz <= 0 || fsz > 1048576L) {
        (void)fclose(fp);
        return NULL;
    }
    if (fseek(fp, 0, SEEK_SET) != 0) {
        (void)fclose(fp);
        return NULL;
    }
    char *pem = (char *)malloc((size_t)fsz + 1U);
    if (!pem) {
        (void)fclose(fp);
        return NULL;
    }
    size_t got = fread(pem, 1, (size_t)fsz, fp);
    (void)fclose(fp);
    if (got != (size_t)fsz) {
        free(pem);
        return NULL;
    }
    pem[fsz] = '\0';

    HCERTSTORE store = CertOpenStore(CERT_STORE_PROV_MEMORY, 0, 0, 0, NULL);
    if (!store) {
        free(pem);
        return NULL;
    }

    static const char *BEGIN_MARK = "-----BEGIN CERTIFICATE-----";
    static const char *END_MARK = "-----END CERTIFICATE-----";
    size_t end_len = strlen(END_MARK);
    const char *cursor = pem;
    int added = 0;

    for (;;) {
        const char *beg = strstr(cursor, BEGIN_MARK);
        if (!beg) break;
        const char *end = strstr(beg, END_MARK);
        if (!end) break;
        const char *block_end = end + end_len;
        DWORD block_len = (DWORD)(block_end - beg);

        DWORD der_len = 0;
        if (CryptStringToBinaryA(beg, block_len, CRYPT_STRING_BASE64HEADER, NULL, &der_len, NULL, NULL) &&
            der_len > 0) {
            BYTE *der = (BYTE *)malloc((size_t)der_len);
            if (der) {
                if (CryptStringToBinaryA(beg, block_len, CRYPT_STRING_BASE64HEADER, der, &der_len, NULL, NULL)) {
                    if (CertAddEncodedCertificateToStore(
                            store,
                            X509_ASN_ENCODING | PKCS_7_ASN_ENCODING,
                            der,
                            der_len,
                            CERT_STORE_ADD_ALWAYS,
                            NULL)) {
                        added++;
                    }
                }
                free(der);
            }
        }
        cursor = block_end;
    }

    free(pem);
    if (added == 0) {
        (void)CertCloseStore(store, 0);
        return NULL;
    }
    return store;
}

static int verify_schannel_peer(AgentTlsSlot *ts, const char *sni, HCERTSTORE ca_store) {
    PCCERT_CONTEXT server_cert = NULL;
    SECURITY_STATUS qsc = QueryContextAttributesA(&ts->ctxt, SECPKG_ATTR_REMOTE_CERT_CONTEXT, &server_cert);
    if (qsc != SEC_E_OK || !server_cert) return -1;

    HCERTCHAINENGINE engine = NULL;
    if (ca_store) {
        CERT_CHAIN_ENGINE_CONFIG cfg;
        memset(&cfg, 0, sizeof(cfg));
        cfg.cbSize = (DWORD)sizeof(cfg);
        cfg.hExclusiveRoot = ca_store;
        if (!CertCreateCertificateChainEngine(&cfg, &engine)) {
            (void)CertFreeCertificateContext(server_cert);
            return -1;
        }
    }

    CERT_CHAIN_PARA chain_para;
    memset(&chain_para, 0, sizeof(chain_para));
    chain_para.cbSize = (DWORD)sizeof(chain_para);

    DWORD chain_flags = 0;
#ifdef CERT_CHAIN_CACHE_ONLY_URL_RETRIEVAL
    if (ca_store) chain_flags |= CERT_CHAIN_CACHE_ONLY_URL_RETRIEVAL;
#endif

    PCCERT_CHAIN_CONTEXT chain_ctx = NULL;
    BOOL ok = CertGetCertificateChain(
        engine,
        server_cert,
        NULL,
        server_cert->hCertStore,
        &chain_para,
        chain_flags,
        NULL,
        &chain_ctx
    );

    int verified = -1;
    wchar_t *wide_sni = NULL;
    if (ok && chain_ctx) {
        if (sni && sni[0] != '\0') {
            int wlen = MultiByteToWideChar(CP_UTF8, 0, sni, -1, NULL, 0);
            if (wlen > 0) {
                wide_sni = (wchar_t *)malloc((size_t)wlen * sizeof(wchar_t));
                if (wide_sni) {
                    (void)MultiByteToWideChar(CP_UTF8, 0, sni, -1, wide_sni, wlen);
                }
            }
        }

        if (!(sni && sni[0] != '\0' && !wide_sni)) {
            SSL_EXTRA_CERT_CHAIN_POLICY_PARA ssl_para;
            memset(&ssl_para, 0, sizeof(ssl_para));
            ssl_para.cbSize = (DWORD)sizeof(ssl_para);
            ssl_para.dwAuthType = AUTHTYPE_SERVER;
            ssl_para.fdwChecks = 0;
            ssl_para.pwszServerName = wide_sni;

            CERT_CHAIN_POLICY_PARA policy_para;
            memset(&policy_para, 0, sizeof(policy_para));
            policy_para.cbSize = (DWORD)sizeof(policy_para);
            policy_para.pvExtraPolicyPara = &ssl_para;

            CERT_CHAIN_POLICY_STATUS policy_status;
            memset(&policy_status, 0, sizeof(policy_status));
            policy_status.cbSize = (DWORD)sizeof(policy_status);

            if (CertVerifyCertificateChainPolicy(CERT_CHAIN_POLICY_SSL, chain_ctx, &policy_para, &policy_status) &&
                policy_status.dwError == 0) {
                verified = 0;
            }
        }
    }

    free(wide_sni);
    if (chain_ctx) CertFreeCertificateChain(chain_ctx);
    if (engine) CertFreeCertificateChainEngine(engine);
    (void)CertFreeCertificateContext(server_cert);
    return verified;
}

static int schannel_append_dec(AgentTlsSlot *ts, const uint8_t *data, size_t len) {
    if (len == 0) return 0;
    if (ts->dec_off > 0 && ts->dec_off == ts->dec_len) {
        ts->dec_off = 0;
        ts->dec_len = 0;
    } else if (ts->dec_off > 0 && ts->dec_len + len > ts->dec_cap) {
        size_t rem = ts->dec_len - ts->dec_off;
        memmove(ts->dec_buf, ts->dec_buf + ts->dec_off, rem);
        ts->dec_off = 0;
        ts->dec_len = rem;
    }
    if (buf_reserve(&ts->dec_buf, &ts->dec_cap, ts->dec_len + len, R4A_TLS_MAX_DEC_BUF) != 0) {
        return -1;
    }
    memcpy(ts->dec_buf + ts->dec_len, data, len);
    ts->dec_len += len;
    return 0;
}

/* Returns: 1 = decrypted plaintext appended, 2 = need more network data, 0 = EOF, -1 = error. */
static int schannel_try_decrypt_one(AgentTlsSlot *ts, int64_t deadline) {
    if (ts->enc_len == 0) return 2;

    SecBuffer bufs[4];
    bufs[0].pvBuffer = ts->enc_buf;
    bufs[0].cbBuffer = (unsigned long)ts->enc_len;
    bufs[0].BufferType = SECBUFFER_DATA;
    bufs[1].pvBuffer = NULL;
    bufs[1].cbBuffer = 0;
    bufs[1].BufferType = SECBUFFER_EMPTY;
    bufs[2].pvBuffer = NULL;
    bufs[2].cbBuffer = 0;
    bufs[2].BufferType = SECBUFFER_EMPTY;
    bufs[3].pvBuffer = NULL;
    bufs[3].cbBuffer = 0;
    bufs[3].BufferType = SECBUFFER_EMPTY;

    SecBufferDesc desc;
    desc.ulVersion = SECBUFFER_VERSION;
    desc.cBuffers = 4;
    desc.pBuffers = bufs;

    SECURITY_STATUS sc = DecryptMessage(&ts->ctxt, &desc, 0, NULL);
    if (sc == SEC_E_INCOMPLETE_MESSAGE) return 2;
    if (sc == SEC_I_CONTEXT_EXPIRED) {
        ts->eof = 1;
        ts->enc_len = 0;
        return 0;
    }
    if (sc == SEC_I_RENEGOTIATE) {
        size_t extra_len = 0;
        const uint8_t *extra_ptr = NULL;
        for (int i = 1; i < 4; i++) {
            if (bufs[i].BufferType == SECBUFFER_EXTRA && bufs[i].cbBuffer > 0) {
                extra_ptr = (const uint8_t *)bufs[i].pvBuffer;
                extra_len = (size_t)bufs[i].cbBuffer;
                break;
            }
        }
        if (extra_ptr && extra_len > 0) {
            memmove(ts->enc_buf, extra_ptr, extra_len);
            ts->enc_len = extra_len;
        } else {
            ts->enc_len = 0;
        }
        if (schannel_handshake_loop(ts, NULL, deadline, 0) != 0) return -1;
        return 1;
    }
    if (sc != SEC_E_OK) return -1;

    const uint8_t *data_ptr = NULL;
    size_t data_len = 0;
    const uint8_t *extra_ptr = NULL;
    size_t extra_len = 0;
    for (int i = 0; i < 4; i++) {
        if (bufs[i].BufferType == SECBUFFER_DATA && bufs[i].cbBuffer > 0) {
            data_ptr = (const uint8_t *)bufs[i].pvBuffer;
            data_len = (size_t)bufs[i].cbBuffer;
        } else if (bufs[i].BufferType == SECBUFFER_EXTRA && bufs[i].cbBuffer > 0) {
            extra_ptr = (const uint8_t *)bufs[i].pvBuffer;
            extra_len = (size_t)bufs[i].cbBuffer;
        }
    }

    if (data_ptr && data_len > 0) {
        if (schannel_append_dec(ts, data_ptr, data_len) != 0) return -1;
    }
    if (extra_ptr && extra_len > 0) {
        memmove(ts->enc_buf, extra_ptr, extra_len);
        ts->enc_len = extra_len;
    } else {
        ts->enc_len = 0;
    }
    return 1;
}

static void schannel_shutdown(AgentTlsSlot *ts) {
    DWORD shutdown_tok = SCHANNEL_SHUTDOWN;
    SecBuffer tok_buf;
    tok_buf.pvBuffer = &shutdown_tok;
    tok_buf.cbBuffer = (unsigned long)sizeof(shutdown_tok);
    tok_buf.BufferType = SECBUFFER_TOKEN;
    SecBufferDesc tok_desc;
    tok_desc.ulVersion = SECBUFFER_VERSION;
    tok_desc.cBuffers = 1;
    tok_desc.pBuffers = &tok_buf;
    if (ApplyControlToken(&ts->ctxt, &tok_desc) != SEC_E_OK) return;

    SecBuffer out_buf;
    out_buf.pvBuffer = NULL;
    out_buf.cbBuffer = 0;
    out_buf.BufferType = SECBUFFER_TOKEN;
    SecBufferDesc out_desc;
    out_desc.ulVersion = SECBUFFER_VERSION;
    out_desc.cBuffers = 1;
    out_desc.pBuffers = &out_buf;

    ULONG attr = 0;
    TimeStamp expiry;
    memset(&expiry, 0, sizeof(expiry));
    SECURITY_STATUS sc = InitializeSecurityContextA(
        &ts->cred,
        &ts->ctxt,
        NULL,
        ISC_REQ_SEQUENCE_DETECT | ISC_REQ_REPLAY_DETECT | ISC_REQ_CONFIDENTIALITY |
            ISC_REQ_EXTENDED_ERROR | ISC_REQ_ALLOCATE_MEMORY | ISC_REQ_STREAM,
        0,
        0,
        NULL,
        0,
        &ts->ctxt,
        &out_desc,
        &attr,
        &expiry
    );
    if ((sc == SEC_E_OK || sc == SEC_I_CONTINUE_NEEDED) &&
        out_buf.cbBuffer > 0 && out_buf.pvBuffer != NULL) {
        (void)sock_send_all_deadline(
            ts->os_fd,
            (const uint8_t *)out_buf.pvBuffer,
            (size_t)out_buf.cbBuffer,
            monotonic_now_ms() + 1000LL
        );
        (void)FreeContextBuffer(out_buf.pvBuffer);
    }
}

int32_t r4_tls_connect(int32_t fd, int32_t sni_h, int32_t ca_file_or_neg1, int32_t verify_mode) {
    AgentNetSlot *ns = net_resolve(fd);
    if (!ns || ns->tls_owned) return -1;

    char *sni = NULL;
    if (sni_h > 0) {
        sni = handle_to_cstr(sni_h);
        if (!sni) return -1;
    }
    char *ca_file = NULL;
    if (ca_file_or_neg1 > 0) {
        ca_file = handle_to_cstr(ca_file_or_neg1);
        if (!ca_file) {
            free(sni);
            return -1;
        }
    }

    HCERTSTORE ca_store = NULL;
    if (verify_mode != 0 && ca_file && ca_file[0] != '\0') {
        ca_store = load_pem_ca_store(ca_file);
        if (!ca_store) {
            free(sni);
            free(ca_file);
            return -1;
        }
    }
    free(ca_file);

    int slot_idx = -1;
    for (int i = 0; i < R4_AGENT_TLS_MAX; i++) {
        if (!g_tls_slots[i].used) {
            slot_idx = i;
            break;
        }
    }
    if (slot_idx < 0) {
        if (ca_store) (void)CertCloseStore(ca_store, 0);
        free(sni);
        return -1;
    }

    AgentTlsSlot *ts = &g_tls_slots[slot_idx];
    memset(ts, 0, sizeof(*ts));
    ts->sock_handle = fd;
    ts->os_fd = ns->fd;

    SCHANNEL_CRED cred;
    memset(&cred, 0, sizeof(cred));
    cred.dwVersion = SCHANNEL_CRED_VERSION;
    cred.grbitEnabledProtocols = R4A_TLS_PROTOS_WITH_13;
    cred.dwFlags = SCH_USE_STRONG_CRYPTO | SCH_CRED_NO_DEFAULT_CREDS | SCH_CRED_MANUAL_CRED_VALIDATION;

    TimeStamp expiry;
    memset(&expiry, 0, sizeof(expiry));
    SECURITY_STATUS ac = AcquireCredentialsHandleA(
        NULL,
        (SEC_CHAR *)UNISP_NAME_A,
        SECPKG_CRED_OUTBOUND,
        NULL,
        &cred,
        NULL,
        NULL,
        &ts->cred,
        &expiry
    );
    if (ac != SEC_E_OK && cred.grbitEnabledProtocols != SP_PROT_TLS1_2_CLIENT) {
        cred.grbitEnabledProtocols = SP_PROT_TLS1_2_CLIENT;
        ac = AcquireCredentialsHandleA(
            NULL,
            (SEC_CHAR *)UNISP_NAME_A,
            SECPKG_CRED_OUTBOUND,
            NULL,
            &cred,
            NULL,
            NULL,
            &ts->cred,
            &expiry
        );
    }
    if (ac != SEC_E_OK) {
        if (ca_store) (void)CertCloseStore(ca_store, 0);
        free(sni);
        return -1;
    }
    ts->has_cred = 1;

    int64_t deadline = monotonic_now_ms() + 10000LL;
    if (schannel_handshake_loop(ts, sni, deadline, 1) != 0) {
        tls_slot_destroy(ts);
        if (ca_store) (void)CertCloseStore(ca_store, 0);
        free(sni);
        return -1;
    }

    if (verify_mode != 0 && verify_schannel_peer(ts, sni, ca_store) != 0) {
        schannel_shutdown(ts);
        tls_slot_destroy(ts);
        if (ca_store) (void)CertCloseStore(ca_store, 0);
        free(sni);
        return -1;
    }

    if (ca_store) (void)CertCloseStore(ca_store, 0);
    free(sni);

    if (QueryContextAttributesA(&ts->ctxt, SECPKG_ATTR_STREAM_SIZES, &ts->sizes) != SEC_E_OK) {
        tls_slot_destroy(ts);
        return -1;
    }
    ts->has_sizes = 1;
    ts->used = 1;
    ns->tls_owned = 1;
    return (int32_t)(R4_AGENT_TLS_BASE + slot_idx);
}

int32_t r4_tls_send(int32_t tls_h, int32_t data_h) {
    AgentTlsSlot *ts = tls_resolve(tls_h);
    size_t len = 0;
    uint8_t *buf = handle_to_bytes(data_h, &len);
    if (!ts || !ts->has_sizes) {
        free(buf);
        return -1;
    }
    size_t max_chunk = (ts->sizes.cbMaximumMessage > 0) ? (size_t)ts->sizes.cbMaximumMessage : 16384U;
    size_t pkt_cap = (size_t)ts->sizes.cbHeader + max_chunk + (size_t)ts->sizes.cbTrailer;
    uint8_t *pkt = (uint8_t *)malloc(pkt_cap ? pkt_cap : 1U);
    if (!pkt) {
        free(buf);
        agent_trap_fatal();
    }

    int64_t deadline = monotonic_now_ms() + 10000LL;
    size_t off = 0;
    while (off < len) {
        size_t chunk = len - off;
        if (chunk > max_chunk) chunk = max_chunk;

        memcpy(pkt + ts->sizes.cbHeader, buf + off, chunk);

        SecBuffer bufs[4];
        bufs[0].pvBuffer = pkt;
        bufs[0].cbBuffer = ts->sizes.cbHeader;
        bufs[0].BufferType = SECBUFFER_STREAM_HEADER;
        bufs[1].pvBuffer = pkt + ts->sizes.cbHeader;
        bufs[1].cbBuffer = (unsigned long)chunk;
        bufs[1].BufferType = SECBUFFER_DATA;
        bufs[2].pvBuffer = pkt + ts->sizes.cbHeader + chunk;
        bufs[2].cbBuffer = ts->sizes.cbTrailer;
        bufs[2].BufferType = SECBUFFER_STREAM_TRAILER;
        bufs[3].pvBuffer = NULL;
        bufs[3].cbBuffer = 0;
        bufs[3].BufferType = SECBUFFER_EMPTY;

        SecBufferDesc desc;
        desc.ulVersion = SECBUFFER_VERSION;
        desc.cBuffers = 4;
        desc.pBuffers = bufs;

        if (EncryptMessage(&ts->ctxt, 0, &desc, 0) != SEC_E_OK) {
            free(pkt);
            free(buf);
            return -1;
        }
        size_t total = (size_t)bufs[0].cbBuffer + (size_t)bufs[1].cbBuffer + (size_t)bufs[2].cbBuffer;
        if (sock_send_all_deadline(ts->os_fd, pkt, total, deadline) != 0) {
            free(pkt);
            free(buf);
            return -1;
        }
        off += chunk;
    }

    free(pkt);
    free(buf);
    return (int32_t)off;
}

int32_t r4_tls_recv(int32_t tls_h, int32_t max_bytes, int32_t timeout_ms) {
    if (max_bytes < 0) agent_trap_safety();
    AgentTlsSlot *ts = tls_resolve(tls_h);
    if (!ts) return -1;
    if (max_bytes == 0) return r4_alloc(0);
    if (max_bytes > 16777216) max_bytes = 16777216;

    int64_t deadline = (timeout_ms > 0) ? (monotonic_now_ms() + (int64_t)timeout_ms) : 0;
    for (;;) {
        if (ts->dec_off < ts->dec_len) {
            size_t avail = ts->dec_len - ts->dec_off;
            size_t take = (avail > (size_t)max_bytes) ? (size_t)max_bytes : avail;
            int32_t h = bytes_to_handle(ts->dec_buf + ts->dec_off, take);
            ts->dec_off += take;
            if (ts->dec_off == ts->dec_len) {
                ts->dec_off = 0;
                ts->dec_len = 0;
            }
            return h;
        }

        if (ts->enc_len > 0) {
            int64_t reneg_deadline = (timeout_ms > 0) ? deadline : (monotonic_now_ms() + 10000LL);
            int drc = schannel_try_decrypt_one(ts, reneg_deadline);
            if (drc == 1) continue;
            if (drc == 0) return r4_alloc(0);
            if (drc < 0) return -1;
        }

        if (ts->eof) return r4_alloc(0);

        int32_t wait_ms = timeout_ms;
        if (timeout_ms > 0) {
            int rem = schannel_remaining_ms(deadline);
            if (rem <= 0) return -2;
            wait_ms = (int32_t)rem;
        }
        int rrc = schannel_read_more(ts, wait_ms);
        if (rrc == -2) return -2;
        if (rrc < 0) return -1;
        if (rrc == 0) {
            if (ts->enc_len == 0) {
                ts->eof = 1;
                return r4_alloc(0);
            }
            return -1;
        }
    }
}

int32_t r4_tls_close(int32_t tls_h) {
    AgentTlsSlot *ts = tls_resolve(tls_h);
    if (!ts) return -1;
    int32_t sock_h = ts->sock_handle;
    schannel_shutdown(ts);
    tls_slot_destroy(ts);
    (void)r4_net_close(sock_h);
    return 0;
}

int32_t r4_tls_version(int32_t tls_h) {
    AgentTlsSlot *ts = tls_resolve(tls_h);
    if (!ts) return -1;
    SecPkgContext_ConnectionInfo info;
    memset(&info, 0, sizeof(info));
    if (QueryContextAttributesA(&ts->ctxt, SECPKG_ATTR_CONNECTION_INFO, &info) != SEC_E_OK) {
        return -1;
    }
    const char *ver = "TLS";
#ifdef SP_PROT_TLS1_3_CLIENT
    if (info.dwProtocol & SP_PROT_TLS1_3_CLIENT) {
        ver = "TLSv1.3";
    } else
#endif
    if (info.dwProtocol & SP_PROT_TLS1_2_CLIENT) {
        ver = "TLSv1.2";
    } else if (info.dwProtocol & SP_PROT_TLS1_1_CLIENT) {
        ver = "TLSv1.1";
    } else if (info.dwProtocol & SP_PROT_TLS1_0_CLIENT) {
        ver = "TLSv1.0";
    }
    return cstr_to_handle(ver);
}

static int tls_slot_poll_readable(AgentTlsSlot *ts, int32_t timeout_ms) {
    if (ts->dec_off < ts->dec_len || ts->eof) return 1;
    while (ts->enc_len > 0) {
        int drc = schannel_try_decrypt_one(ts, monotonic_now_ms() + 10000LL);
        if (drc == 0) return 1;
        if (drc < 0) return 1;
        if (drc == 2) break;
        if (ts->dec_off < ts->dec_len) return 1;
    }
    return poll_fd_events(ts->os_fd, POLLIN, (int)timeout_ms);
}

#else /* POSIX (Linux x64/ARM64 & macOS ARM64/x64): OpenSSL 3 via dlopen */

typedef void *(*fn_TLS_client_method)(void);
typedef void *(*fn_SSL_CTX_new)(const void *method);
typedef void (*fn_SSL_CTX_free)(void *ctx);
typedef void (*fn_SSL_CTX_set_verify)(void *ctx, int mode, void *cb);
typedef int (*fn_SSL_CTX_load_verify_locations)(void *ctx, const char *ca_file, const char *ca_path);
typedef int (*fn_SSL_CTX_set_default_verify_paths)(void *ctx);
typedef long (*fn_SSL_CTX_ctrl)(void *ctx, int cmd, long larg, void *parg);
typedef void *(*fn_SSL_new)(void *ctx);
typedef void (*fn_SSL_free)(void *ssl);
typedef int (*fn_SSL_set_fd)(void *ssl, int fd);
typedef long (*fn_SSL_ctrl)(void *ssl, int cmd, long larg, void *parg);
typedef int (*fn_SSL_connect)(void *ssl);
typedef int (*fn_SSL_read)(void *ssl, void *buf, int num);
typedef int (*fn_SSL_write)(void *ssl, const void *buf, int num);
typedef int (*fn_SSL_shutdown)(void *ssl);
typedef int (*fn_SSL_get_error)(const void *ssl, int ret);
typedef int (*fn_SSL_pending)(const void *ssl);
typedef long (*fn_SSL_get_verify_result)(const void *ssl);
typedef int (*fn_SSL_set1_host)(void *ssl, const char *hostname);
typedef const char *(*fn_SSL_get_version)(const void *ssl);
typedef void *(*fn_SSL_get0_param)(void *ssl);
typedef int (*fn_X509_VERIFY_PARAM_set1_ip_asc)(void *param, const char *ipasc);

typedef struct {
    int loaded;
    void *crypto_lib;
    void *ssl_lib;
    fn_TLS_client_method TLS_client_method;
    fn_SSL_CTX_new SSL_CTX_new;
    fn_SSL_CTX_free SSL_CTX_free;
    fn_SSL_CTX_set_verify SSL_CTX_set_verify;
    fn_SSL_CTX_load_verify_locations SSL_CTX_load_verify_locations;
    fn_SSL_CTX_set_default_verify_paths SSL_CTX_set_default_verify_paths;
    fn_SSL_CTX_ctrl SSL_CTX_ctrl;
    fn_SSL_new SSL_new;
    fn_SSL_free SSL_free;
    fn_SSL_set_fd SSL_set_fd;
    fn_SSL_ctrl SSL_ctrl;
    fn_SSL_connect SSL_connect;
    fn_SSL_read SSL_read;
    fn_SSL_write SSL_write;
    fn_SSL_shutdown SSL_shutdown;
    fn_SSL_get_error SSL_get_error;
    fn_SSL_pending SSL_pending;
    fn_SSL_get_verify_result SSL_get_verify_result;
    fn_SSL_set1_host SSL_set1_host;
    fn_SSL_get_version SSL_get_version;
    fn_SSL_get0_param SSL_get0_param;
    fn_X509_VERIFY_PARAM_set1_ip_asc X509_VERIFY_PARAM_set1_ip_asc;
} OpenSslApi;

static OpenSslApi g_ossl;

enum {
    OSSL_VERIFY_NONE                  = 0x00,
    OSSL_VERIFY_PEER                  = 0x01,
    OSSL_ERROR_WANT_READ              = 2,
    OSSL_ERROR_WANT_WRITE             = 3,
    OSSL_ERROR_SYSCALL                = 5,
    OSSL_ERROR_ZERO_RETURN            = 6,
    OSSL_CTRL_MODE                    = 33,
    OSSL_CTRL_SET_TLSEXT_HOSTNAME     = 55,
    OSSL_CTRL_SET_MIN_PROTO_VERSION   = 123,
    OSSL_MODE_AUTO_RETRY              = 0x00000004L,
    OSSL_TLSEXT_NAMETYPE_HOST_NAME    = 0L,
    OSSL_TLS1_2_VERSION               = 0x0303L
};

static int load_sym_into(void *lib, const char *name, void *dst_fn_ptr, size_t sz) {
    void *sym = dlsym(lib, name);
    if (!sym) return 0;
    memcpy(dst_fn_ptr, &sym, sz);
    return 1;
}

#define LOAD_SSL_SYM(lib, field) \
    load_sym_into((lib), #field, &g_ossl.field, sizeof(g_ossl.field))

static int bind_openssl_pair(void *crypto_lib, void *ssl_lib) {
    int ok = 1;
    ok &= LOAD_SSL_SYM(ssl_lib, TLS_client_method);
    ok &= LOAD_SSL_SYM(ssl_lib, SSL_CTX_new);
    ok &= LOAD_SSL_SYM(ssl_lib, SSL_CTX_free);
    ok &= LOAD_SSL_SYM(ssl_lib, SSL_CTX_set_verify);
    ok &= LOAD_SSL_SYM(ssl_lib, SSL_CTX_load_verify_locations);
    ok &= LOAD_SSL_SYM(ssl_lib, SSL_CTX_set_default_verify_paths);
    ok &= LOAD_SSL_SYM(ssl_lib, SSL_CTX_ctrl);
    ok &= LOAD_SSL_SYM(ssl_lib, SSL_new);
    ok &= LOAD_SSL_SYM(ssl_lib, SSL_free);
    ok &= LOAD_SSL_SYM(ssl_lib, SSL_set_fd);
    ok &= LOAD_SSL_SYM(ssl_lib, SSL_ctrl);
    ok &= LOAD_SSL_SYM(ssl_lib, SSL_connect);
    ok &= LOAD_SSL_SYM(ssl_lib, SSL_read);
    ok &= LOAD_SSL_SYM(ssl_lib, SSL_write);
    ok &= LOAD_SSL_SYM(ssl_lib, SSL_shutdown);
    ok &= LOAD_SSL_SYM(ssl_lib, SSL_get_error);
    ok &= LOAD_SSL_SYM(ssl_lib, SSL_pending);
    ok &= LOAD_SSL_SYM(ssl_lib, SSL_get_verify_result);
    ok &= LOAD_SSL_SYM(ssl_lib, SSL_set1_host);
    ok &= LOAD_SSL_SYM(ssl_lib, SSL_get_version);
    ok &= LOAD_SSL_SYM(ssl_lib, SSL_get0_param);
    ok &= LOAD_SSL_SYM(crypto_lib, X509_VERIFY_PARAM_set1_ip_asc);
    return ok;
}

static int ensure_openssl_loaded(void) {
    if (g_ossl.loaded > 0) return 1;
    if (g_ossl.loaded < 0) return 0;

#if defined(__APPLE__)
    static const char *const k_crypto_paths[] = {
        "/opt/homebrew/opt/openssl@3/lib/libcrypto.3.dylib",
        "/usr/local/opt/openssl@3/lib/libcrypto.3.dylib",
        "libcrypto.3.dylib",
        "/usr/lib/libcrypto.dylib"
    };
    static const char *const k_ssl_paths[] = {
        "/opt/homebrew/opt/openssl@3/lib/libssl.3.dylib",
        "/usr/local/opt/openssl@3/lib/libssl.3.dylib",
        "libssl.3.dylib",
        "/usr/lib/libssl.dylib"
    };
#else
    static const char *const k_crypto_paths[] = {
        "libcrypto.so.3",
        "libcrypto.so"
    };
    static const char *const k_ssl_paths[] = {
        "libssl.so.3",
        "libssl.so"
    };
#endif
    size_t n_pairs = sizeof(k_ssl_paths) / sizeof(k_ssl_paths[0]);
    for (size_t i = 0; i < n_pairs; i++) {
        void *clib = dlopen(k_crypto_paths[i], RTLD_LAZY | RTLD_GLOBAL);
        void *slib = dlopen(k_ssl_paths[i], RTLD_LAZY);
        if (clib && slib && bind_openssl_pair(clib, slib)) {
            g_ossl.crypto_lib = clib;
            g_ossl.ssl_lib = slib;
            g_ossl.loaded = 1;
            return 1;
        }
        if (slib) (void)dlclose(slib);
        if (clib) (void)dlclose(clib);
        memset(&g_ossl, 0, sizeof(g_ossl));
    }

    g_ossl.loaded = -1;
    return 0;
}

typedef struct {
    void    *ctx;
    void    *ssl;
    int32_t  sock_handle;
    int      os_fd;
    uint8_t  used;
} AgentTlsSlot;

static AgentTlsSlot g_tls_slots[R4_AGENT_TLS_MAX];

static AgentTlsSlot *tls_resolve(int32_t h) {
    if (h < R4_AGENT_TLS_BASE || h >= R4_AGENT_TLS_BASE + R4_AGENT_TLS_MAX) return NULL;
    AgentTlsSlot *s = &g_tls_slots[h - R4_AGENT_TLS_BASE];
    if (!s->used || !s->ssl) return NULL;
    return s;
}

int32_t r4_tls_connect(int32_t fd, int32_t sni_h, int32_t ca_file_or_neg1, int32_t verify_mode) {
    AgentNetSlot *ns = net_resolve(fd);
    if (!ns || ns->tls_owned) return -1;
    if (!ensure_openssl_loaded()) return -1;

    char *sni = NULL;
    if (sni_h > 0) {
        sni = handle_to_cstr(sni_h);
        if (!sni) return -1;
    }
    char *ca_file = NULL;
    if (ca_file_or_neg1 > 0) {
        ca_file = handle_to_cstr(ca_file_or_neg1);
        if (!ca_file) {
            free(sni);
            return -1;
        }
    }

    const void *method = g_ossl.TLS_client_method();
    void *ctx = method ? g_ossl.SSL_CTX_new(method) : NULL;
    if (!ctx) {
        free(sni);
        free(ca_file);
        return -1;
    }

    (void)g_ossl.SSL_CTX_ctrl(ctx, OSSL_CTRL_SET_MIN_PROTO_VERSION, OSSL_TLS1_2_VERSION, NULL);
    (void)g_ossl.SSL_CTX_ctrl(ctx, OSSL_CTRL_MODE, OSSL_MODE_AUTO_RETRY, NULL);

    if (verify_mode != 0) {
        g_ossl.SSL_CTX_set_verify(ctx, OSSL_VERIFY_PEER, NULL);
        if (ca_file && ca_file[0] != '\0') {
            if (g_ossl.SSL_CTX_load_verify_locations(ctx, ca_file, NULL) != 1) {
                g_ossl.SSL_CTX_free(ctx);
                free(sni);
                free(ca_file);
                return -1;
            }
        } else {
            if (g_ossl.SSL_CTX_set_default_verify_paths(ctx) != 1) {
                g_ossl.SSL_CTX_free(ctx);
                free(sni);
                free(ca_file);
                return -1;
            }
        }
    } else {
        g_ossl.SSL_CTX_set_verify(ctx, OSSL_VERIFY_NONE, NULL);
    }

    void *ssl = g_ossl.SSL_new(ctx);
    if (!ssl) {
        g_ossl.SSL_CTX_free(ctx);
        free(sni);
        free(ca_file);
        return -1;
    }

    if (sni && sni[0] != '\0') {
        int ip_lit = is_ip_literal(sni);
        if (!ip_lit) {
            (void)g_ossl.SSL_ctrl(ssl, OSSL_CTRL_SET_TLSEXT_HOSTNAME,
                                  OSSL_TLSEXT_NAMETYPE_HOST_NAME, (void *)sni);
        }
        if (verify_mode != 0) {
            int host_ok = 0;
            if (ip_lit) {
                void *param = g_ossl.SSL_get0_param(ssl);
                host_ok = param ? g_ossl.X509_VERIFY_PARAM_set1_ip_asc(param, sni) : 0;
            } else {
                host_ok = g_ossl.SSL_set1_host(ssl, sni);
            }
            if (host_ok != 1) {
                g_ossl.SSL_free(ssl);
                g_ossl.SSL_CTX_free(ctx);
                free(sni);
                free(ca_file);
                return -1;
            }
        }
    }

    free(sni);
    free(ca_file);

    if (g_ossl.SSL_set_fd(ssl, ns->fd) != 1) {
        g_ossl.SSL_free(ssl);
        g_ossl.SSL_CTX_free(ctx);
        return -1;
    }

    int64_t deadline = monotonic_now_ms() + 10000LL;
    int connected = 0;
    for (;;) {
        int rc = g_ossl.SSL_connect(ssl);
        if (rc == 1) {
            connected = 1;
            break;
        }
        int err = g_ossl.SSL_get_error(ssl, rc);
        if (err == OSSL_ERROR_WANT_READ || err == OSSL_ERROR_WANT_WRITE) {
            int64_t rem = deadline - monotonic_now_ms();
            if (rem <= 0) break;
            short ev = (err == OSSL_ERROR_WANT_READ) ? POLLIN : POLLOUT;
            int wait_ms = (rem > (int64_t)INT_MAX) ? INT_MAX : (int)rem;
            if (poll_fd_events(ns->fd, ev, wait_ms) <= 0) break;
            continue;
        }
        break;
    }

    if (!connected || (verify_mode != 0 && g_ossl.SSL_get_verify_result(ssl) != 0L)) {
        g_ossl.SSL_free(ssl);
        g_ossl.SSL_CTX_free(ctx);
        return -1;
    }

    for (int i = 0; i < R4_AGENT_TLS_MAX; i++) {
        if (!g_tls_slots[i].used) {
            g_tls_slots[i].used = 1;
            g_tls_slots[i].ctx = ctx;
            g_tls_slots[i].ssl = ssl;
            g_tls_slots[i].sock_handle = fd;
            g_tls_slots[i].os_fd = ns->fd;
            ns->tls_owned = 1;
            return (int32_t)(R4_AGENT_TLS_BASE + i);
        }
    }

    g_ossl.SSL_free(ssl);
    g_ossl.SSL_CTX_free(ctx);
    return -1;
}

int32_t r4_tls_send(int32_t tls_h, int32_t data_h) {
    AgentTlsSlot *ts = tls_resolve(tls_h);
    size_t len = 0;
    uint8_t *buf = handle_to_bytes(data_h, &len);
    if (!ts) {
        free(buf);
        return -1;
    }
    int64_t deadline = monotonic_now_ms() + 10000LL;
    size_t off = 0;
    while (off < len) {
        size_t chunk = len - off;
        if (chunk > (size_t)INT_MAX) chunk = (size_t)INT_MAX;
        int n = g_ossl.SSL_write(ts->ssl, buf + off, (int)chunk);
        if (n > 0) {
            off += (size_t)n;
            continue;
        }
        int err = g_ossl.SSL_get_error(ts->ssl, n);
        if (err == OSSL_ERROR_WANT_READ || err == OSSL_ERROR_WANT_WRITE) {
            int64_t rem = deadline - monotonic_now_ms();
            if (rem <= 0) {
                free(buf);
                return -1;
            }
            short ev = (err == OSSL_ERROR_WANT_READ) ? POLLIN : POLLOUT;
            int wait_ms = (rem > (int64_t)INT_MAX) ? INT_MAX : (int)rem;
            if (poll_fd_events(ts->os_fd, ev, wait_ms) <= 0) {
                free(buf);
                return -1;
            }
            continue;
        }
        free(buf);
        return -1;
    }
    free(buf);
    return (int32_t)off;
}

int32_t r4_tls_recv(int32_t tls_h, int32_t max_bytes, int32_t timeout_ms) {
    if (max_bytes < 0) agent_trap_safety();
    AgentTlsSlot *ts = tls_resolve(tls_h);
    if (!ts) return -1;
    if (max_bytes == 0) return r4_alloc(0);
    if (max_bytes > 16777216) max_bytes = 16777216;

    uint8_t *tmp = (uint8_t *)malloc((size_t)max_bytes);
    if (!tmp) agent_trap_fatal();

    int64_t deadline = (timeout_ms > 0) ? (monotonic_now_ms() + (int64_t)timeout_ms) : 0;
    for (;;) {
        int n = g_ossl.SSL_read(ts->ssl, tmp, (int)max_bytes);
        if (n > 0) {
            int32_t h = bytes_to_handle(tmp, (size_t)n);
            free(tmp);
            return h;
        }
        int err = g_ossl.SSL_get_error(ts->ssl, n);
        if (err == OSSL_ERROR_ZERO_RETURN || (err == OSSL_ERROR_SYSCALL && n == 0)) {
            free(tmp);
            return r4_alloc(0);
        }
        if (err == OSSL_ERROR_WANT_READ || err == OSSL_ERROR_WANT_WRITE) {
            if (timeout_ms == 0) {
                free(tmp);
                return -2;
            }
            int wait_ms = -1;
            if (timeout_ms > 0) {
                int64_t rem = deadline - monotonic_now_ms();
                if (rem <= 0) {
                    free(tmp);
                    return -2;
                }
                wait_ms = (rem > (int64_t)INT_MAX) ? INT_MAX : (int)rem;
            }
            short ev = (err == OSSL_ERROR_WANT_READ) ? POLLIN : POLLOUT;
            int prc = poll_fd_events(ts->os_fd, ev, wait_ms);
            if (prc == 0) {
                free(tmp);
                return -2;
            }
            if (prc < 0) {
                free(tmp);
                return -1;
            }
            continue;
        }
        free(tmp);
        return -1;
    }
}

int32_t r4_tls_close(int32_t tls_h) {
    AgentTlsSlot *ts = tls_resolve(tls_h);
    if (!ts) return -1;
    (void)g_ossl.SSL_shutdown(ts->ssl);
    g_ossl.SSL_free(ts->ssl);
    g_ossl.SSL_CTX_free(ts->ctx);
    int32_t sock_h = ts->sock_handle;
    ts->ssl = NULL;
    ts->ctx = NULL;
    ts->sock_handle = -1;
    ts->os_fd = -1;
    ts->used = 0;
    (void)r4_net_close(sock_h);
    return 0;
}

int32_t r4_tls_version(int32_t tls_h) {
    AgentTlsSlot *ts = tls_resolve(tls_h);
    if (!ts) return -1;
    const char *ver = g_ossl.SSL_get_version(ts->ssl);
    if (!ver) return -1;
    return cstr_to_handle(ver);
}

static int tls_slot_poll_readable(AgentTlsSlot *ts, int32_t timeout_ms) {
    if (g_ossl.SSL_pending(ts->ssl) > 0) return 1;
    return poll_fd_events(ts->os_fd, POLLIN, (int)timeout_ms);
}

#endif /* _WIN32 TLS */

/* ============================================================================
 * 4. Subprocess & MCP Pipe FFI
 *    - Windows x64: CreatePipe + CreateProcessA + PeekNamedPipe + WaitForSingleObject
 *    - Linux / macOS: POSIX pipe() + fork() + execvp() (zero shell injection)
 * ============================================================================
 */

#if defined(_WIN32)

typedef struct {
    HANDLE  proc_handle;
    HANDLE  in_pipe;
    HANDLE  out_pipe;
    HANDLE  err_pipe;
    int     exited;
    int     exit_code;
    uint8_t used;
} AgentProcSlot;

static AgentProcSlot g_proc_slots[R4_AGENT_PROC_MAX];

static AgentProcSlot *proc_resolve(int32_t h) {
    if (h < R4_AGENT_PROC_BASE || h >= R4_AGENT_PROC_BASE + R4_AGENT_PROC_MAX) return NULL;
    AgentProcSlot *ps = &g_proc_slots[h - R4_AGENT_PROC_BASE];
    if (!ps->used) return NULL;
    return ps;
}

static void proc_cleanup_slot(AgentProcSlot *ps) {
    if (ps->in_pipe != INVALID_HANDLE_VALUE && ps->in_pipe != NULL) {
        (void)CloseHandle(ps->in_pipe);
        ps->in_pipe = INVALID_HANDLE_VALUE;
    }
    if (ps->out_pipe != INVALID_HANDLE_VALUE && ps->out_pipe != NULL) {
        (void)CloseHandle(ps->out_pipe);
        ps->out_pipe = INVALID_HANDLE_VALUE;
    }
    if (ps->err_pipe != INVALID_HANDLE_VALUE && ps->err_pipe != NULL) {
        (void)CloseHandle(ps->err_pipe);
        ps->err_pipe = INVALID_HANDLE_VALUE;
    }
    if (ps->proc_handle != NULL) {
        (void)CloseHandle(ps->proc_handle);
        ps->proc_handle = NULL;
    }
    ps->exited = 0;
    ps->exit_code = 0;
    ps->used = 0;
}

static int win32_buf_append(char **dst, size_t *len, size_t *cap, char ch) {
    if (*len + 2U > *cap) {
        size_t ncap = (*cap > 0) ? (*cap * 2U) : 256U;
        char *nb = (char *)realloc(*dst, ncap);
        if (!nb) return -1;
        *dst = nb;
        *cap = ncap;
    }
    (*dst)[(*len)++] = ch;
    (*dst)[*len] = '\0';
    return 0;
}

static int win32_append_quoted_arg(char **dst, size_t *len, size_t *cap, const char *arg, int add_space) {
    if (add_space && win32_buf_append(dst, len, cap, ' ') != 0) return -1;
    int need_quote = (arg[0] == '\0') ? 1 : 0;
    for (const char *p = arg; *p != '\0'; p++) {
        if (*p == ' ' || *p == '\t' || *p == '\n' || *p == '\v' || *p == '"') {
            need_quote = 1;
            break;
        }
    }
    if (!need_quote) {
        for (const char *p = arg; *p != '\0'; p++) {
            if (win32_buf_append(dst, len, cap, *p) != 0) return -1;
        }
        return 0;
    }
    if (win32_buf_append(dst, len, cap, '"') != 0) return -1;
    for (const char *p = arg; *p != '\0'; p++) {
        size_t bs = 0;
        while (*p == '\\') {
            bs++;
            p++;
        }
        if (*p == '\0') {
            for (size_t i = 0; i < bs * 2U; i++) {
                if (win32_buf_append(dst, len, cap, '\\') != 0) return -1;
            }
            break;
        }
        if (*p == '"') {
            for (size_t i = 0; i < bs * 2U + 1U; i++) {
                if (win32_buf_append(dst, len, cap, '\\') != 0) return -1;
            }
            if (win32_buf_append(dst, len, cap, '"') != 0) return -1;
        } else {
            for (size_t i = 0; i < bs; i++) {
                if (win32_buf_append(dst, len, cap, '\\') != 0) return -1;
            }
            if (win32_buf_append(dst, len, cap, *p) != 0) return -1;
        }
    }
    return win32_buf_append(dst, len, cap, '"');
}

int32_t r4_proc_spawn(int32_t cmd_h, int32_t arg1_h_or_neg1, int32_t arg2_h_or_neg1) {
    char *cmd = handle_to_cstr(cmd_h);
    if (!cmd || cmd[0] == '\0') {
        free(cmd);
        return -1;
    }
    char *arg1 = NULL;
    char *arg2 = NULL;
    if (arg1_h_or_neg1 > 0) {
        arg1 = handle_to_cstr(arg1_h_or_neg1);
        if (!arg1) {
            free(cmd);
            return -1;
        }
    }
    if (arg2_h_or_neg1 > 0) {
        arg2 = handle_to_cstr(arg2_h_or_neg1);
        if (!arg2) {
            free(cmd);
            free(arg1);
            return -1;
        }
    }

    int slot_idx = -1;
    for (int i = 0; i < R4_AGENT_PROC_MAX; i++) {
        if (!g_proc_slots[i].used) {
            slot_idx = i;
            break;
        }
    }
    if (slot_idx < 0) {
        free(cmd);
        free(arg1);
        free(arg2);
        return -1;
    }

    char *cmdline = NULL;
    size_t clen = 0, ccap = 0;
    int cok = (win32_append_quoted_arg(&cmdline, &clen, &ccap, cmd, 0) == 0);
    if (cok && arg1) cok = (win32_append_quoted_arg(&cmdline, &clen, &ccap, arg1, 1) == 0);
    if (cok && arg2) cok = (win32_append_quoted_arg(&cmdline, &clen, &ccap, arg2, 1) == 0);
    free(cmd);
    free(arg1);
    free(arg2);
    if (!cok) {
        free(cmdline);
        return -1;
    }

    SECURITY_ATTRIBUTES sa;
    memset(&sa, 0, sizeof(sa));
    sa.nLength = (DWORD)sizeof(sa);
    sa.bInheritHandle = TRUE;

    HANDLE in_r = INVALID_HANDLE_VALUE, in_w = INVALID_HANDLE_VALUE;
    HANDLE out_r = INVALID_HANDLE_VALUE, out_w = INVALID_HANDLE_VALUE;
    HANDLE err_r = INVALID_HANDLE_VALUE, err_w = INVALID_HANDLE_VALUE;

    if (!CreatePipe(&in_r, &in_w, &sa, 0) ||
        !CreatePipe(&out_r, &out_w, &sa, 0) ||
        !CreatePipe(&err_r, &err_w, &sa, 0)) {
        if (in_r != INVALID_HANDLE_VALUE) (void)CloseHandle(in_r);
        if (in_w != INVALID_HANDLE_VALUE) (void)CloseHandle(in_w);
        if (out_r != INVALID_HANDLE_VALUE) (void)CloseHandle(out_r);
        if (out_w != INVALID_HANDLE_VALUE) (void)CloseHandle(out_w);
        if (err_r != INVALID_HANDLE_VALUE) (void)CloseHandle(err_r);
        if (err_w != INVALID_HANDLE_VALUE) (void)CloseHandle(err_w);
        free(cmdline);
        return -1;
    }

    (void)SetHandleInformation(in_w, HANDLE_FLAG_INHERIT, 0);
    (void)SetHandleInformation(out_r, HANDLE_FLAG_INHERIT, 0);
    (void)SetHandleInformation(err_r, HANDLE_FLAG_INHERIT, 0);

    STARTUPINFOA si;
    memset(&si, 0, sizeof(si));
    si.cb = (DWORD)sizeof(si);
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdInput = in_r;
    si.hStdOutput = out_w;
    si.hStdError = err_w;

    PROCESS_INFORMATION pi;
    memset(&pi, 0, sizeof(pi));

    BOOL ok = CreateProcessA(NULL, cmdline, NULL, NULL, TRUE, 0, NULL, NULL, &si, &pi);
    free(cmdline);
    (void)CloseHandle(in_r);
    (void)CloseHandle(out_w);
    (void)CloseHandle(err_w);

    if (!ok) {
        (void)CloseHandle(in_w);
        (void)CloseHandle(out_r);
        (void)CloseHandle(err_r);
        return -1;
    }

    (void)CloseHandle(pi.hThread);

    AgentProcSlot *ps = &g_proc_slots[slot_idx];
    ps->proc_handle = pi.hProcess;
    ps->in_pipe = in_w;
    ps->out_pipe = out_r;
    ps->err_pipe = err_r;
    ps->exited = 0;
    ps->exit_code = 0;
    ps->used = 1;
    return (int32_t)(R4_AGENT_PROC_BASE + slot_idx);
}

int32_t r4_proc_write(int32_t proc_h, int32_t data_h) {
    AgentProcSlot *ps = proc_resolve(proc_h);
    size_t len = 0;
    uint8_t *buf = handle_to_bytes(data_h, &len);
    if (!ps || ps->in_pipe == INVALID_HANDLE_VALUE) {
        free(buf);
        return -1;
    }
    size_t off = 0;
    while (off < len) {
        size_t rem = len - off;
        DWORD chunk = (rem > 16777216U) ? 16777216U : (DWORD)rem;
        DWORD written = 0;
        if (!WriteFile(ps->in_pipe, buf + off, chunk, &written, NULL) || written == 0) {
            free(buf);
            return -1;
        }
        off += (size_t)written;
    }
    free(buf);
    return (int32_t)off;
}

int32_t r4_proc_close_stdin(int32_t proc_h) {
    AgentProcSlot *ps = proc_resolve(proc_h);
    if (!ps) return -1;
    if (ps->in_pipe != INVALID_HANDLE_VALUE) {
        (void)CloseHandle(ps->in_pipe);
        ps->in_pipe = INVALID_HANDLE_VALUE;
    }
    return 0;
}

static int32_t proc_read_pipe(HANDLE hpipe, int32_t max_bytes, int32_t timeout_ms) {
    if (max_bytes < 0) agent_trap_safety();
    if (hpipe == INVALID_HANDLE_VALUE || hpipe == NULL) return -1;
    if (max_bytes == 0) return r4_alloc(0);
    if (max_bytes > 16777216) max_bytes = 16777216;

    int64_t deadline = (timeout_ms > 0) ? (monotonic_now_ms() + (int64_t)timeout_ms) : 0;
    for (;;) {
        DWORD avail = 0;
        if (!PeekNamedPipe(hpipe, NULL, 0, NULL, &avail, NULL)) {
            DWORD err = GetLastError();
            if (err == ERROR_BROKEN_PIPE || err == ERROR_PIPE_NOT_CONNECTED) {
                return r4_alloc(0);
            }
            return -1;
        }
        if (avail > 0) {
            DWORD to_read = ((DWORD)max_bytes < avail) ? (DWORD)max_bytes : avail;
            uint8_t *tmp = (uint8_t *)malloc((size_t)to_read);
            if (!tmp) agent_trap_fatal();
            DWORD got = 0;
            if (!ReadFile(hpipe, tmp, to_read, &got, NULL)) {
                DWORD err = GetLastError();
                free(tmp);
                if (err == ERROR_BROKEN_PIPE || err == ERROR_PIPE_NOT_CONNECTED) {
                    return r4_alloc(0);
                }
                return -1;
            }
            int32_t h = bytes_to_handle(tmp, (size_t)got);
            free(tmp);
            return h;
        }
        if (timeout_ms == 0) return -2;
        if (timeout_ms > 0 && monotonic_now_ms() >= deadline) return -2;
        Sleep(2);
    }
}

int32_t r4_proc_read(int32_t proc_h, int32_t max_bytes, int32_t timeout_ms) {
    AgentProcSlot *ps = proc_resolve(proc_h);
    if (!ps) return -1;
    return proc_read_pipe(ps->out_pipe, max_bytes, timeout_ms);
}

int32_t r4_proc_read_err(int32_t proc_h, int32_t max_bytes, int32_t timeout_ms) {
    AgentProcSlot *ps = proc_resolve(proc_h);
    if (!ps) return -1;
    return proc_read_pipe(ps->err_pipe, max_bytes, timeout_ms);
}

int32_t r4_proc_wait(int32_t proc_h, int32_t timeout_ms) {
    AgentProcSlot *ps = proc_resolve(proc_h);
    if (!ps) return -1;
    if (ps->exited) {
        int code = ps->exit_code;
        proc_cleanup_slot(ps);
        return (int32_t)code;
    }

    DWORD wait_ms = (timeout_ms < 0) ? INFINITE : (DWORD)timeout_ms;
    DWORD wr = WaitForSingleObject(ps->proc_handle, wait_ms);
    if (wr == WAIT_TIMEOUT) return -2;
    if (wr != WAIT_OBJECT_0) {
        proc_cleanup_slot(ps);
        return -1;
    }
    DWORD exit_code = 1;
    (void)GetExitCodeProcess(ps->proc_handle, &exit_code);
    ps->exited = 1;
    ps->exit_code = (int)exit_code;
    proc_cleanup_slot(ps);
    return (int32_t)exit_code;
}

int32_t r4_proc_kill(int32_t proc_h) {
    AgentProcSlot *ps = proc_resolve(proc_h);
    if (!ps) return -1;
    if (!ps->exited && ps->proc_handle != NULL) {
        (void)TerminateProcess(ps->proc_handle, 137);
        (void)WaitForSingleObject(ps->proc_handle, 5000);
    }
    proc_cleanup_slot(ps);
    return 0;
}

static int proc_slot_poll_readable(AgentProcSlot *ps, int32_t timeout_ms) {
    if (ps->out_pipe == INVALID_HANDLE_VALUE || ps->out_pipe == NULL) return -1;
    int64_t deadline = (timeout_ms > 0) ? (monotonic_now_ms() + (int64_t)timeout_ms) : 0;
    for (;;) {
        DWORD avail = 0;
        if (!PeekNamedPipe(ps->out_pipe, NULL, 0, NULL, &avail, NULL)) {
            DWORD err = GetLastError();
            if (err == ERROR_BROKEN_PIPE || err == ERROR_PIPE_NOT_CONNECTED) return 1;
            return -1;
        }
        if (avail > 0) return 1;
        if (timeout_ms == 0) return 0;
        if (timeout_ms > 0 && monotonic_now_ms() >= deadline) return 0;
        Sleep(2);
    }
}

#else /* POSIX subprocess pipes */

typedef struct {
    pid_t   pid;
    int     in_fd;
    int     out_fd;
    int     err_fd;
    int     exited;
    int     exit_code;
    uint8_t used;
} AgentProcSlot;

static AgentProcSlot g_proc_slots[R4_AGENT_PROC_MAX];

static AgentProcSlot *proc_resolve(int32_t h) {
    if (h < R4_AGENT_PROC_BASE || h >= R4_AGENT_PROC_BASE + R4_AGENT_PROC_MAX) return NULL;
    AgentProcSlot *ps = &g_proc_slots[h - R4_AGENT_PROC_BASE];
    if (!ps->used) return NULL;
    return ps;
}

static void proc_cleanup_slot(AgentProcSlot *ps) {
    if (ps->in_fd >= 0) { (void)close(ps->in_fd); ps->in_fd = -1; }
    if (ps->out_fd >= 0) { (void)close(ps->out_fd); ps->out_fd = -1; }
    if (ps->err_fd >= 0) { (void)close(ps->err_fd); ps->err_fd = -1; }
    ps->pid = -1;
    ps->exited = 0;
    ps->exit_code = 0;
    ps->used = 0;
}

int32_t r4_proc_spawn(int32_t cmd_h, int32_t arg1_h_or_neg1, int32_t arg2_h_or_neg1) {
    char *cmd = handle_to_cstr(cmd_h);
    if (!cmd || cmd[0] == '\0') {
        free(cmd);
        return -1;
    }
    char *arg1 = NULL;
    char *arg2 = NULL;
    if (arg1_h_or_neg1 > 0) {
        arg1 = handle_to_cstr(arg1_h_or_neg1);
        if (!arg1) {
            free(cmd);
            return -1;
        }
    }
    if (arg2_h_or_neg1 > 0) {
        arg2 = handle_to_cstr(arg2_h_or_neg1);
        if (!arg2) {
            free(cmd);
            free(arg1);
            return -1;
        }
    }

    int slot_idx = -1;
    for (int i = 0; i < R4_AGENT_PROC_MAX; i++) {
        if (!g_proc_slots[i].used) {
            slot_idx = i;
            break;
        }
    }
    if (slot_idx < 0) {
        free(cmd);
        free(arg1);
        free(arg2);
        return -1;
    }

    int in_pipe[2] = { -1, -1 };
    int out_pipe[2] = { -1, -1 };
    int err_pipe[2] = { -1, -1 };
    if (pipe(in_pipe) != 0 || pipe(out_pipe) != 0 || pipe(err_pipe) != 0) {
        if (in_pipe[0] >= 0) (void)close(in_pipe[0]);
        if (in_pipe[1] >= 0) (void)close(in_pipe[1]);
        if (out_pipe[0] >= 0) (void)close(out_pipe[0]);
        if (out_pipe[1] >= 0) (void)close(out_pipe[1]);
        if (err_pipe[0] >= 0) (void)close(err_pipe[0]);
        if (err_pipe[1] >= 0) (void)close(err_pipe[1]);
        free(cmd);
        free(arg1);
        free(arg2);
        return -1;
    }

    (void)set_fd_cloexec(in_pipe[1]);
    (void)set_fd_cloexec(out_pipe[0]);
    (void)set_fd_cloexec(err_pipe[0]);

    char *argv[4];
    int argc = 0;
    argv[argc++] = cmd;
    if (arg1) argv[argc++] = arg1;
    if (arg2) argv[argc++] = arg2;
    argv[argc] = NULL;

    pid_t pid = fork();
    if (pid < 0) {
        (void)close(in_pipe[0]); (void)close(in_pipe[1]);
        (void)close(out_pipe[0]); (void)close(out_pipe[1]);
        (void)close(err_pipe[0]); (void)close(err_pipe[1]);
        free(cmd);
        free(arg1);
        free(arg2);
        return -1;
    }

    if (pid == 0) {
        (void)dup2(in_pipe[0], STDIN_FILENO);
        (void)dup2(out_pipe[1], STDOUT_FILENO);
        (void)dup2(err_pipe[1], STDERR_FILENO);
        (void)close(in_pipe[0]); (void)close(in_pipe[1]);
        (void)close(out_pipe[0]); (void)close(out_pipe[1]);
        (void)close(err_pipe[0]); (void)close(err_pipe[1]);
        (void)signal(SIGPIPE, SIG_DFL);
        execvp(cmd, argv);
        _exit(127);
    }

    (void)close(in_pipe[0]);
    (void)close(out_pipe[1]);
    (void)close(err_pipe[1]);
    free(cmd);
    free(arg1);
    free(arg2);

    (void)sock_set_nonblock(in_pipe[1], 1);
    (void)sock_set_nonblock(out_pipe[0], 1);
    (void)sock_set_nonblock(err_pipe[0], 1);

    AgentProcSlot *ps = &g_proc_slots[slot_idx];
    ps->pid = pid;
    ps->in_fd = in_pipe[1];
    ps->out_fd = out_pipe[0];
    ps->err_fd = err_pipe[0];
    ps->exited = 0;
    ps->exit_code = 0;
    ps->used = 1;
    return (int32_t)(R4_AGENT_PROC_BASE + slot_idx);
}

int32_t r4_proc_write(int32_t proc_h, int32_t data_h) {
    AgentProcSlot *ps = proc_resolve(proc_h);
    size_t len = 0;
    uint8_t *buf = handle_to_bytes(data_h, &len);
    if (!ps || ps->in_fd < 0) {
        free(buf);
        return -1;
    }
    int64_t deadline = monotonic_now_ms() + 10000LL;
    size_t off = 0;
    while (off < len) {
        ssize_t n = write(ps->in_fd, buf + off, len - off);
        if (n < 0) {
            if (errno == EINTR) continue;
            if (errno == EAGAIN || errno == EWOULDBLOCK) {
                int64_t rem = deadline - monotonic_now_ms();
                int wait_ms = (rem > (int64_t)INT_MAX) ? INT_MAX : (int)rem;
                if (rem <= 0 || poll_fd_events(ps->in_fd, POLLOUT, wait_ms) <= 0) {
                    free(buf);
                    return -1;
                }
                continue;
            }
            free(buf);
            return -1;
        }
        off += (size_t)n;
    }
    free(buf);
    return (int32_t)off;
}

int32_t r4_proc_close_stdin(int32_t proc_h) {
    AgentProcSlot *ps = proc_resolve(proc_h);
    if (!ps) return -1;
    if (ps->in_fd >= 0) {
        (void)close(ps->in_fd);
        ps->in_fd = -1;
    }
    return 0;
}

static int32_t proc_read_fd(int fd, int32_t max_bytes, int32_t timeout_ms) {
    if (max_bytes < 0) agent_trap_safety();
    if (fd < 0) return -1;
    if (max_bytes == 0) return r4_alloc(0);
    if (max_bytes > 16777216) max_bytes = 16777216;

    uint8_t *tmp = (uint8_t *)malloc((size_t)max_bytes);
    if (!tmp) agent_trap_fatal();

    int64_t deadline = (timeout_ms > 0) ? (monotonic_now_ms() + (int64_t)timeout_ms) : 0;
    for (;;) {
        ssize_t n = read(fd, tmp, (size_t)max_bytes);
        if (n >= 0) {
            int32_t h = bytes_to_handle(tmp, (size_t)n);
            free(tmp);
            return h;
        }
        if (errno == EINTR) continue;
        if (errno == EAGAIN || errno == EWOULDBLOCK) {
            if (timeout_ms == 0) {
                free(tmp);
                return -2;
            }
            int wait_ms = -1;
            if (timeout_ms > 0) {
                int64_t rem = deadline - monotonic_now_ms();
                if (rem <= 0) {
                    free(tmp);
                    return -2;
                }
                wait_ms = (rem > (int64_t)INT_MAX) ? INT_MAX : (int)rem;
            }
            int prc = poll_fd_events(fd, POLLIN, wait_ms);
            if (prc == 0) {
                free(tmp);
                return -2;
            }
            if (prc < 0) {
                free(tmp);
                return -1;
            }
            continue;
        }
        free(tmp);
        return -1;
    }
}

int32_t r4_proc_read(int32_t proc_h, int32_t max_bytes, int32_t timeout_ms) {
    AgentProcSlot *ps = proc_resolve(proc_h);
    if (!ps) return -1;
    return proc_read_fd(ps->out_fd, max_bytes, timeout_ms);
}

int32_t r4_proc_read_err(int32_t proc_h, int32_t max_bytes, int32_t timeout_ms) {
    AgentProcSlot *ps = proc_resolve(proc_h);
    if (!ps) return -1;
    return proc_read_fd(ps->err_fd, max_bytes, timeout_ms);
}

int32_t r4_proc_wait(int32_t proc_h, int32_t timeout_ms) {
    AgentProcSlot *ps = proc_resolve(proc_h);
    if (!ps) return -1;
    if (ps->exited) {
        int code = ps->exit_code;
        proc_cleanup_slot(ps);
        return (int32_t)code;
    }

    int64_t deadline = (timeout_ms > 0) ? (monotonic_now_ms() + (int64_t)timeout_ms) : 0;
    for (;;) {
        int status = 0;
        int opts = (timeout_ms < 0) ? 0 : WNOHANG;
        pid_t w = waitpid(ps->pid, &status, opts);
        if (w < 0) {
            if (errno == EINTR) continue;
            proc_cleanup_slot(ps);
            return -1;
        }
        if (w == ps->pid) {
            int code = WIFEXITED(status) ? WEXITSTATUS(status)
                     : (WIFSIGNALED(status) ? (128 + WTERMSIG(status)) : 1);
            ps->exited = 1;
            ps->exit_code = code;
            proc_cleanup_slot(ps);
            return (int32_t)code;
        }
        if (timeout_ms == 0 || monotonic_now_ms() >= deadline) {
            return -2;
        }
        struct timespec req;
        req.tv_sec = 0;
        req.tv_nsec = 2000000L;
        (void)nanosleep(&req, NULL);
    }
}

int32_t r4_proc_kill(int32_t proc_h) {
    AgentProcSlot *ps = proc_resolve(proc_h);
    if (!ps) return -1;
    if (!ps->exited && ps->pid > 0) {
        (void)kill(ps->pid, SIGKILL);
        int status = 0;
        while (waitpid(ps->pid, &status, 0) < 0 && errno == EINTR) {
            /* retry reap */
        }
    }
    proc_cleanup_slot(ps);
    return 0;
}

static int proc_slot_poll_readable(AgentProcSlot *ps, int32_t timeout_ms) {
    if (ps->out_fd < 0) return -1;
    return poll_fd_events(ps->out_fd, POLLIN, (int)timeout_ms);
}

#endif /* _WIN32 proc */

/* Unified poll_readable across net, TLS (honoring buffered plaintext), and proc stdout */
int32_t r4_poll_readable(int32_t fd, int32_t timeout_ms) {
    if (timeout_ms < -1) agent_trap_safety();
    AgentTlsSlot *ts = tls_resolve(fd);
    if (ts) {
        return (int32_t)tls_slot_poll_readable(ts, timeout_ms);
    }
    AgentNetSlot *ns = net_resolve(fd);
    if (ns) {
        return (int32_t)poll_fd_events(ns->fd, POLLIN, (int)timeout_ms);
    }
    AgentProcSlot *ps = proc_resolve(fd);
    if (ps) {
        return (int32_t)proc_slot_poll_readable(ps, timeout_ms);
    }
    return -1;
}

/* ============================================================================
 * 5. Native IEEE-754 f64 Generation-Checked Slot Table & Checked Math
 *    Zero libm dependency: IEEE-754 exponent-halving Newton-Raphson sqrt.
 *    Invalid/freed handle traps exit 2; NaN/Inf on checked ops traps exit 3.
 * ============================================================================
 */

enum {
    R4_F64_SLOT_BITS = 16,
    R4_F64_SLOT_MASK = (1U << R4_F64_SLOT_BITS) - 1U,
    R4_F64_MAX_SLOTS = 65536U,
    R4_F64_GEN_MAX   = 32767U
};

typedef struct {
    double   val;
    uint16_t gen;
    uint8_t  alive;
} F64Slot;

static F64Slot  *g_f64_slots = NULL;
static uint32_t  g_f64_cap = 0;
static uint32_t  g_f64_next = 1;
static uint32_t *g_f64_free = NULL;
static uint32_t  g_f64_free_cap = 0;
static uint32_t  g_f64_free_head = 0;
static uint32_t  g_f64_free_tail = 0;
static uint32_t  g_f64_free_cnt = 0;

static void f64_grow(void) {
    uint32_t ncap = g_f64_cap ? g_f64_cap * 2U : 256U;
    if (ncap > R4_F64_MAX_SLOTS) ncap = R4_F64_MAX_SLOTS;
    if (ncap <= g_f64_cap) agent_trap_fatal();
    F64Slot *ns = (F64Slot *)realloc(g_f64_slots, (size_t)ncap * sizeof(F64Slot));
    if (!ns) agent_trap_fatal();
    memset(ns + g_f64_cap, 0, (size_t)(ncap - g_f64_cap) * sizeof(F64Slot));
    g_f64_slots = ns;
    g_f64_cap = ncap;
}

static void f64_free_push(uint32_t slot) {
    if (g_f64_free_cnt == g_f64_free_cap) {
        uint32_t ncap = g_f64_free_cap ? g_f64_free_cap * 2U : 256U;
        if (ncap > R4_F64_MAX_SLOTS) ncap = R4_F64_MAX_SLOTS;
        uint32_t *nq = (uint32_t *)malloc((size_t)ncap * sizeof(uint32_t));
        if (!nq) agent_trap_fatal();
        for (uint32_t i = 0; i < g_f64_free_cnt; i++) {
            nq[i] = g_f64_free[(g_f64_free_head + i) % g_f64_free_cap];
        }
        free(g_f64_free);
        g_f64_free = nq;
        g_f64_free_cap = ncap;
        g_f64_free_head = 0;
        g_f64_free_tail = g_f64_free_cnt;
    }
    g_f64_free[g_f64_free_tail] = slot;
    g_f64_free_tail = (g_f64_free_tail + 1U) % g_f64_free_cap;
    g_f64_free_cnt++;
}

static int32_t f64_alloc_val(double v) {
    uint32_t slot = 0;
    if (g_f64_free_cnt > 0) {
        slot = g_f64_free[g_f64_free_head];
        g_f64_free_head = (g_f64_free_head + 1U) % g_f64_free_cap;
        g_f64_free_cnt--;
    } else {
        if (g_f64_next >= g_f64_cap) f64_grow();
        slot = g_f64_next++;
        g_f64_slots[slot].gen = 1;
    }
    F64Slot *s = &g_f64_slots[slot];
    if (s->gen == 0) s->gen = 1;
    s->val = v;
    s->alive = 1;
    return (int32_t)(((uint32_t)s->gen << R4_F64_SLOT_BITS) | slot);
}

static F64Slot *f64_resolve(int32_t id) {
    if (id <= 0) agent_trap_safety();
    uint32_t u = (uint32_t)id;
    uint32_t slot = u & R4_F64_SLOT_MASK;
    uint32_t gen = u >> R4_F64_SLOT_BITS;
    if (slot == 0 || slot >= g_f64_next || gen == 0 || gen > R4_F64_GEN_MAX) {
        agent_trap_safety();
    }
    F64Slot *s = &g_f64_slots[slot];
    if (!s->alive || (uint32_t)s->gen != gen) agent_trap_safety();
    return s;
}

/* Pure IEEE-754 sqrt without libm: handles subnormals through DBL_MAX safely. */
static double compute_ieee_sqrt(double x) {
    if (x == 0.0) return 0.0;
    double scale = 1.0;
    if (x < 2.2250738585072014e-308) {
        x *= 18014398509481984.0; /* 2^54 */
        scale = 1.0 / 134217728.0; /* 2^-27 */
    }
    uint64_t bits = 0;
    memcpy(&bits, &x, sizeof(bits));
    bits = (bits >> 1) + 0x1FF8000000000000ULL;
    double r = 0.0;
    memcpy(&r, &bits, sizeof(r));
    for (int i = 0; i < 16; i++) {
        double next = 0.5 * r + 0.5 * (x / r);
        if (next == r) break;
        r = next;
    }
    return r * scale;
}

int32_t r4_f64_from_i32(int32_t v) {
    return f64_alloc_val((double)v);
}

int32_t r4_f64_parse(int32_t str_h) {
    char *s = handle_to_cstr(str_h);
    if (!s) return -1;
    const char *p = s;
    while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n') p++;
    if (*p == '\0') {
        free(s);
        return -1;
    }
    char *end = NULL;
    errno = 0;
    double v = strtod(p, &end);
    if (end == p) {
        free(s);
        return -1;
    }
    while (*end == ' ' || *end == '\t' || *end == '\r' || *end == '\n') end++;
    if (*end != '\0') {
        free(s);
        return -1;
    }
    free(s);
    return f64_alloc_val(v);
}

int32_t r4_f64_to_str(int32_t id, int32_t decimals) {
    if (decimals < 0 || decimals > 15) agent_trap_safety();
    F64Slot *s = f64_resolve(id);
    double v = s->val;
    if (v == 0.0) v = 0.0; /* normalize -0.0 to 0.0 */
    char buf[128];
    int n = snprintf(buf, sizeof(buf), "%.*f", (int)decimals, v);
    if (n < 0 || (size_t)n >= sizeof(buf)) agent_trap_fatal();
    return bytes_to_handle((const uint8_t *)buf, (size_t)n);
}

int32_t r4_f64_add(int32_t a, int32_t b) {
    double va = f64_resolve(a)->val;
    double vb = f64_resolve(b)->val;
    if (!isfinite(va) || !isfinite(vb)) agent_trap_fatal();
    double r = va + vb;
    if (!isfinite(r)) agent_trap_fatal();
    return f64_alloc_val(r);
}

int32_t r4_f64_sub(int32_t a, int32_t b) {
    double va = f64_resolve(a)->val;
    double vb = f64_resolve(b)->val;
    if (!isfinite(va) || !isfinite(vb)) agent_trap_fatal();
    double r = va - vb;
    if (!isfinite(r)) agent_trap_fatal();
    return f64_alloc_val(r);
}

int32_t r4_f64_mul(int32_t a, int32_t b) {
    double va = f64_resolve(a)->val;
    double vb = f64_resolve(b)->val;
    if (!isfinite(va) || !isfinite(vb)) agent_trap_fatal();
    double r = va * vb;
    if (!isfinite(r)) agent_trap_fatal();
    return f64_alloc_val(r);
}

int32_t r4_f64_div(int32_t a, int32_t b) {
    double va = f64_resolve(a)->val;
    double vb = f64_resolve(b)->val;
    if (!isfinite(va) || !isfinite(vb) || vb == 0.0) agent_trap_fatal();
    double r = va / vb;
    if (!isfinite(r)) agent_trap_fatal();
    return f64_alloc_val(r);
}

int32_t r4_f64_sqrt(int32_t a) {
    double va = f64_resolve(a)->val;
    if (!isfinite(va) || va < 0.0) agent_trap_fatal();
    double r = compute_ieee_sqrt(va);
    if (!isfinite(r)) agent_trap_fatal();
    return f64_alloc_val(r);
}

int32_t r4_f64_cmp(int32_t a, int32_t b) {
    double va = f64_resolve(a)->val;
    double vb = f64_resolve(b)->val;
    if (isnan(va) || isnan(vb)) agent_trap_fatal();
    if (va < vb) return -1;
    if (va > vb) return 1;
    return 0;
}

int32_t r4_f64_is_finite(int32_t a) {
    double va = f64_resolve(a)->val;
    return isfinite(va) ? 1 : 0;
}

int32_t r4_f64_free(int32_t id) {
    F64Slot *s = f64_resolve(id);
    uint32_t slot = ((uint32_t)id) & R4_F64_SLOT_MASK;
    s->val = 0.0;
    s->alive = 0;
    s->gen = (uint16_t)(s->gen >= R4_F64_GEN_MAX ? 1U : (uint32_t)s->gen + 1U);
    f64_free_push(slot);
    return 0;
}

/* ============================================================================
 * 6. Deterministic Virtual-I/O / Mock-Capability Environment (r4_vsys_*)
 *    In-memory deterministic filesystem, virtual clock, and mock HTTP table.
 * ============================================================================
 */

typedef struct {
    uint8_t *key;
    size_t   key_len;
    uint8_t *val;
    size_t   val_len;
} VsysEntry;

typedef struct {
    VsysEntry *items;
    size_t     len;
    size_t     cap;
} VsysTable;

static int       g_vsys_enabled = 0;
static int32_t   g_vsys_clock_ms = 0;
static VsysTable g_vsys_files = { NULL, 0, 0 };
static VsysTable g_vsys_http = { NULL, 0, 0 };

static void vsys_table_clear(VsysTable *t) {
    for (size_t i = 0; i < t->len; i++) {
        free(t->items[i].key);
        free(t->items[i].val);
    }
    free(t->items);
    t->items = NULL;
    t->len = 0;
    t->cap = 0;
}

static int32_t vsys_table_put(VsysTable *t, int32_t key_h, int32_t val_h) {
    size_t klen = 0, vlen = 0;
    uint8_t *kbuf = handle_to_bytes(key_h, &klen);
    uint8_t *vbuf = handle_to_bytes(val_h, &vlen);

    for (size_t i = 0; i < t->len; i++) {
        if (t->items[i].key_len == klen &&
            (klen == 0 || memcmp(t->items[i].key, kbuf, klen) == 0)) {
            free(kbuf);
            free(t->items[i].val);
            t->items[i].val = vbuf;
            t->items[i].val_len = vlen;
            return 0;
        }
    }

    if (t->len >= 4096U) {
        free(kbuf);
        free(vbuf);
        return -1;
    }
    if (t->len == t->cap) {
        size_t ncap = t->cap ? t->cap * 2U : 16U;
        VsysEntry *ni = (VsysEntry *)realloc(t->items, ncap * sizeof(VsysEntry));
        if (!ni) {
            free(kbuf);
            free(vbuf);
            agent_trap_fatal();
        }
        t->items = ni;
        t->cap = ncap;
    }
    t->items[t->len].key = kbuf;
    t->items[t->len].key_len = klen;
    t->items[t->len].val = vbuf;
    t->items[t->len].val_len = vlen;
    t->len++;
    return 0;
}

static int32_t vsys_table_get(const VsysTable *t, int32_t key_h) {
    size_t klen = 0;
    uint8_t *kbuf = handle_to_bytes(key_h, &klen);
    for (size_t i = 0; i < t->len; i++) {
        if (t->items[i].key_len == klen &&
            (klen == 0 || memcmp(t->items[i].key, kbuf, klen) == 0)) {
            free(kbuf);
            return bytes_to_handle(t->items[i].val, t->items[i].val_len);
        }
    }
    free(kbuf);
    return -1;
}

int32_t r4_vsys_enable(int32_t enabled) {
    int32_t prev = g_vsys_enabled ? 1 : 0;
    g_vsys_enabled = enabled ? 1 : 0;
    return prev;
}

int32_t r4_vsys_is_enabled(void) {
    return g_vsys_enabled ? 1 : 0;
}

int32_t r4_vsys_put_file(int32_t path_h, int32_t data_h) {
    return vsys_table_put(&g_vsys_files, path_h, data_h);
}

int32_t r4_vsys_get_file(int32_t path_h) {
    return vsys_table_get(&g_vsys_files, path_h);
}

int32_t r4_vsys_set_clock_ms(int32_t ms) {
    if (ms < 0) agent_trap_safety();
    g_vsys_clock_ms = ms;
    return g_vsys_clock_ms;
}

int32_t r4_vsys_advance_clock_ms(int32_t delta_ms) {
    if (delta_ms < 0) agent_trap_safety();
    int64_t next = (int64_t)g_vsys_clock_ms + (int64_t)delta_ms;
    if (next > (int64_t)INT32_MAX) agent_trap_fatal();
    g_vsys_clock_ms = (int32_t)next;
    return g_vsys_clock_ms;
}

int32_t r4_vsys_clock_ms(void) {
    if (g_vsys_enabled) return g_vsys_clock_ms;
    return r4_clock_ms();
}

int32_t r4_vsys_put_http(int32_t key_h, int32_t resp_h) {
    return vsys_table_put(&g_vsys_http, key_h, resp_h);
}

int32_t r4_vsys_get_http(int32_t key_h) {
    return vsys_table_get(&g_vsys_http, key_h);
}

int32_t r4_vsys_reset(void) {
    vsys_table_clear(&g_vsys_files);
    vsys_table_clear(&g_vsys_http);
    g_vsys_clock_ms = 0;
    g_vsys_enabled = 0;
    return 0;
}
