#define _POSIX_C_SOURCE 200809L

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

/* ============================================================================
 * Runelle Stage-4 Companion Agent, Web, TLS, Subprocess, IEEE-754 f64 &
 * Virtual-I/O Runtime (Pure C11 + POSIX + system OpenSSL via dlopen)
 *
 * Linked cleanly alongside runtime-stage4.o with zero modifications to
 * runtime-stage4.c and zero extra link flags (NEEDED stays libc.so.6 only).
 *
 * Deterministic trap codes (matching runtime-stage4.c):
 *   exit 2: invalid/freed handle, bounds/argument error, double-free.
 *   exit 3: NaN/Inf on checked f64 ops, overflow, OOM / fatal error.
 * ============================================================================
 */

/* Public handle-interop functions exported by runtime-stage4.o */
extern int32_t r4_alloc(int32_t bytes);
extern int32_t r4_free(int32_t h);
extern int32_t r4_len(int32_t h);
extern int32_t r4_get8(int32_t h, int32_t idx);
extern int32_t r4_set8(int32_t h, int32_t idx, int32_t v);
extern int32_t r4_get32(int32_t h, int32_t idx);
extern int32_t r4_set32(int32_t h, int32_t idx, int32_t v);
extern int32_t r4_clock_ms(void);

static _Noreturn void agent_trap_safety(void) {
    _exit(2);
}

static _Noreturn void agent_trap_fatal(void) {
    _exit(3);
}

static int64_t monotonic_now_ms(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0) return 0;
    return (int64_t)ts.tv_sec * 1000LL + (int64_t)ts.tv_nsec / 1000000LL;
}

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

static int set_fd_cloexec(int fd) {
    int flags = fcntl(fd, F_GETFD, 0);
    if (flags < 0) return -1;
    return fcntl(fd, F_SETFD, flags | FD_CLOEXEC);
}

static int set_fd_nonblock(int fd, int enable) {
    int flags = fcntl(fd, F_GETFL, 0);
    if (flags < 0) return -1;
    if (enable) {
        flags |= O_NONBLOCK;
    } else {
        flags &= ~O_NONBLOCK;
    }
    return fcntl(fd, F_SETFL, flags);
}

static int poll_fd_events(int fd, short events, int timeout_ms) {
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
    int     fd;
    uint8_t used;
    uint8_t tls_owned;
} AgentNetSlot;

static AgentNetSlot g_net_slots[R4_AGENT_NET_MAX];

static int32_t net_register(int os_fd) {
    for (int i = 0; i < R4_AGENT_NET_MAX; i++) {
        if (!g_net_slots[i].used) {
            g_net_slots[i].used = 1;
            g_net_slots[i].fd = os_fd;
            g_net_slots[i].tls_owned = 0;
            return (int32_t)(R4_AGENT_NET_BASE + i);
        }
    }
    close(os_fd);
    return -1;
}

static AgentNetSlot *net_resolve(int32_t h) {
    if (h < R4_AGENT_NET_BASE || h >= R4_AGENT_NET_BASE + R4_AGENT_NET_MAX) return NULL;
    AgentNetSlot *s = &g_net_slots[h - R4_AGENT_NET_BASE];
    if (!s->used || s->fd < 0) return NULL;
    return s;
}

int32_t r4_net_connect(int32_t host_h, int32_t port, int32_t timeout_ms) {
    if (timeout_ms < 0) agent_trap_safety();
    if (port <= 0 || port > 65535) return -1;
    char *host = handle_to_cstr(host_h);
    if (!host || host[0] == '\0') {
        free(host);
        return -1;
    }

    char port_str[16];
    snprintf(port_str, sizeof(port_str), "%d", (int)port);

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
    int connected_fd = -1;

    for (struct addrinfo *ai = res; ai != NULL; ai = ai->ai_next) {
        int fd = socket(ai->ai_family, ai->ai_socktype, ai->ai_protocol);
        if (fd < 0) continue;
        (void)set_fd_cloexec(fd);
        if (set_fd_nonblock(fd, 1) != 0) {
            close(fd);
            continue;
        }

        int rc = connect(fd, ai->ai_addr, ai->ai_addrlen);
        if (rc == 0) {
            connected_fd = fd;
            break;
        }
        if (errno == EINPROGRESS || errno == EINTR) {
            int64_t rem = deadline - monotonic_now_ms();
            if (rem <= 0) {
                close(fd);
                break;
            }
            int prc = poll_fd_events(fd, POLLOUT, (int)rem);
            if (prc > 0) {
                int so_err = 0;
                socklen_t slen = (socklen_t)sizeof(so_err);
                if (getsockopt(fd, SOL_SOCKET, SO_ERROR, &so_err, &slen) == 0 && so_err == 0) {
                    connected_fd = fd;
                    break;
                }
            }
        }
        close(fd);
    }

    freeaddrinfo(res);
    if (connected_fd < 0) return -1;
    return net_register(connected_fd);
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
    size_t off = 0;
    while (off < len) {
        ssize_t n = send(s->fd, buf + off, len - off, MSG_NOSIGNAL);
        if (n < 0) {
            if (errno == EINTR) continue;
            if (errno == EAGAIN || errno == EWOULDBLOCK) {
                int64_t rem = deadline - monotonic_now_ms();
                if (rem <= 0 || poll_fd_events(s->fd, POLLOUT, (int)rem) <= 0) {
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

int32_t r4_net_recv(int32_t fd, int32_t max_bytes, int32_t timeout_ms) {
    if (max_bytes < 0) agent_trap_safety();
    AgentNetSlot *s = net_resolve(fd);
    if (!s) return -1;
    if (max_bytes == 0) return r4_alloc(0);
    if (max_bytes > 16777216) max_bytes = 16777216;

    uint8_t *tmp = (uint8_t *)malloc((size_t)max_bytes);
    if (!tmp) agent_trap_fatal();

    int64_t deadline = (timeout_ms > 0) ? (monotonic_now_ms() + (int64_t)timeout_ms) : 0;
    for (;;) {
        ssize_t n = recv(s->fd, tmp, (size_t)max_bytes, 0);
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
                wait_ms = (int)rem;
            }
            int prc = poll_fd_events(s->fd, POLLIN, wait_ms);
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

int32_t r4_net_close(int32_t fd) {
    AgentNetSlot *s = net_resolve(fd);
    if (!s) return -1;
    close(s->fd);
    s->fd = -1;
    s->used = 0;
    s->tls_owned = 0;
    return 0;
}

/* ============================================================================
 * 3. Real System OpenSSL 3 TLS 1.3 via dlopen("libssl.so.3" / "libcrypto.so.3")
 *    Zero custom cryptography, zero extra link flags.
 * ============================================================================
 */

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

static int ensure_openssl_loaded(void) {
    if (g_ossl.loaded > 0) return 1;
    if (g_ossl.loaded < 0) return 0;

    g_ossl.crypto_lib = dlopen("libcrypto.so.3", RTLD_LAZY | RTLD_GLOBAL);
    if (!g_ossl.crypto_lib) g_ossl.crypto_lib = dlopen("libcrypto.so", RTLD_LAZY | RTLD_GLOBAL);
    g_ossl.ssl_lib = dlopen("libssl.so.3", RTLD_LAZY);
    if (!g_ossl.ssl_lib) g_ossl.ssl_lib = dlopen("libssl.so", RTLD_LAZY);

    if (!g_ossl.crypto_lib || !g_ossl.ssl_lib) {
        g_ossl.loaded = -1;
        return 0;
    }

    int ok = 1;
    ok &= LOAD_SSL_SYM(g_ossl.ssl_lib, TLS_client_method);
    ok &= LOAD_SSL_SYM(g_ossl.ssl_lib, SSL_CTX_new);
    ok &= LOAD_SSL_SYM(g_ossl.ssl_lib, SSL_CTX_free);
    ok &= LOAD_SSL_SYM(g_ossl.ssl_lib, SSL_CTX_set_verify);
    ok &= LOAD_SSL_SYM(g_ossl.ssl_lib, SSL_CTX_load_verify_locations);
    ok &= LOAD_SSL_SYM(g_ossl.ssl_lib, SSL_CTX_set_default_verify_paths);
    ok &= LOAD_SSL_SYM(g_ossl.ssl_lib, SSL_CTX_ctrl);
    ok &= LOAD_SSL_SYM(g_ossl.ssl_lib, SSL_new);
    ok &= LOAD_SSL_SYM(g_ossl.ssl_lib, SSL_free);
    ok &= LOAD_SSL_SYM(g_ossl.ssl_lib, SSL_set_fd);
    ok &= LOAD_SSL_SYM(g_ossl.ssl_lib, SSL_ctrl);
    ok &= LOAD_SSL_SYM(g_ossl.ssl_lib, SSL_connect);
    ok &= LOAD_SSL_SYM(g_ossl.ssl_lib, SSL_read);
    ok &= LOAD_SSL_SYM(g_ossl.ssl_lib, SSL_write);
    ok &= LOAD_SSL_SYM(g_ossl.ssl_lib, SSL_shutdown);
    ok &= LOAD_SSL_SYM(g_ossl.ssl_lib, SSL_get_error);
    ok &= LOAD_SSL_SYM(g_ossl.ssl_lib, SSL_pending);
    ok &= LOAD_SSL_SYM(g_ossl.ssl_lib, SSL_get_verify_result);
    ok &= LOAD_SSL_SYM(g_ossl.ssl_lib, SSL_set1_host);
    ok &= LOAD_SSL_SYM(g_ossl.ssl_lib, SSL_get_version);
    ok &= LOAD_SSL_SYM(g_ossl.ssl_lib, SSL_get0_param);
    ok &= LOAD_SSL_SYM(g_ossl.crypto_lib, X509_VERIFY_PARAM_set1_ip_asc);

    if (!ok) {
        g_ossl.loaded = -1;
        return 0;
    }
    g_ossl.loaded = 1;
    return 1;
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

static int is_ip_literal(const char *host) {
    struct in_addr a4;
    struct in6_addr a6;
    return (inet_pton(AF_INET, host, &a4) == 1) || (inet_pton(AF_INET6, host, &a6) == 1);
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
            if (poll_fd_events(ns->fd, ev, (int)rem) <= 0) break;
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
            if (poll_fd_events(ts->os_fd, ev, (int)rem) <= 0) {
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
        if (err == OSSL_ERROR_ZERO_RETURN) {
            free(tmp);
            return r4_alloc(0);
        }
        if (err == OSSL_ERROR_SYSCALL && n == 0) {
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
                wait_ms = (int)rem;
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

/* ============================================================================
 * 4. Subprocess & MCP Pipe FFI (POSIX fork/execvp, zero shell injection)
 * ============================================================================
 */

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
    if (ps->in_fd >= 0) { close(ps->in_fd); ps->in_fd = -1; }
    if (ps->out_fd >= 0) { close(ps->out_fd); ps->out_fd = -1; }
    if (ps->err_fd >= 0) { close(ps->err_fd); ps->err_fd = -1; }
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
        if (in_pipe[0] >= 0) close(in_pipe[0]);
        if (in_pipe[1] >= 0) close(in_pipe[1]);
        if (out_pipe[0] >= 0) close(out_pipe[0]);
        if (out_pipe[1] >= 0) close(out_pipe[1]);
        if (err_pipe[0] >= 0) close(err_pipe[0]);
        if (err_pipe[1] >= 0) close(err_pipe[1]);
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
        close(in_pipe[0]); close(in_pipe[1]);
        close(out_pipe[0]); close(out_pipe[1]);
        close(err_pipe[0]); close(err_pipe[1]);
        free(cmd);
        free(arg1);
        free(arg2);
        return -1;
    }

    if (pid == 0) {
        (void)dup2(in_pipe[0], STDIN_FILENO);
        (void)dup2(out_pipe[1], STDOUT_FILENO);
        (void)dup2(err_pipe[1], STDERR_FILENO);
        close(in_pipe[0]); close(in_pipe[1]);
        close(out_pipe[0]); close(out_pipe[1]);
        close(err_pipe[0]); close(err_pipe[1]);
        (void)signal(SIGPIPE, SIG_DFL);
        execvp(cmd, argv);
        _exit(127);
    }

    close(in_pipe[0]);
    close(out_pipe[1]);
    close(err_pipe[1]);
    free(cmd);
    free(arg1);
    free(arg2);

    (void)set_fd_nonblock(in_pipe[1], 1);
    (void)set_fd_nonblock(out_pipe[0], 1);
    (void)set_fd_nonblock(err_pipe[0], 1);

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
                if (rem <= 0 || poll_fd_events(ps->in_fd, POLLOUT, (int)rem) <= 0) {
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
        close(ps->in_fd);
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
                wait_ms = (int)rem;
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
        req.tv_nsec = 2000000L; /* 2 ms poll interval */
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

/* Unified poll_readable across net handles, TLS handles (honoring SSL_pending), and proc stdout */
int32_t r4_poll_readable(int32_t fd, int32_t timeout_ms) {
    if (timeout_ms < -1) agent_trap_safety();
    AgentTlsSlot *ts = tls_resolve(fd);
    if (ts) {
        if (g_ossl.SSL_pending(ts->ssl) > 0) return 1;
        return (int32_t)poll_fd_events(ts->os_fd, POLLIN, (int)timeout_ms);
    }
    AgentNetSlot *ns = net_resolve(fd);
    if (ns) {
        return (int32_t)poll_fd_events(ns->fd, POLLIN, (int)timeout_ms);
    }
    AgentProcSlot *ps = proc_resolve(fd);
    if (ps && ps->out_fd >= 0) {
        return (int32_t)poll_fd_events(ps->out_fd, POLLIN, (int)timeout_ms);
    }
    return -1;
}

/* ============================================================================
 * 5. Native IEEE-754 f64 Generation-Checked Slot Table & Checked Math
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

typedef double (*fn_libm_sqrt)(double);
static fn_libm_sqrt g_libm_sqrt = NULL;
static int g_libm_checked = 0;

static double compute_ieee_sqrt(double x) {
    if (x == 0.0) return 0.0;
    if (!g_libm_checked) {
        g_libm_checked = 1;
        void *mlib = dlopen("libm.so.6", RTLD_LAZY);
        if (mlib) {
            (void)load_sym_into(mlib, "sqrt", &g_libm_sqrt, sizeof(g_libm_sqrt));
        }
    }
    if (g_libm_sqrt) return g_libm_sqrt(x);
    /* Portable IEEE-754 Newton-Raphson fallback if libm.so.6 is absent. */
    double r = (x > 1.0) ? x : 1.0;
    for (int i = 0; i < 64; i++) {
        double next = 0.5 * (r + x / r);
        if (next == r) break;
        r = next;
    }
    return r;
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
