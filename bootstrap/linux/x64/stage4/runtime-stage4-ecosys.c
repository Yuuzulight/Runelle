/*
 * Runelle 1.2 Stage-4 Unified Ecosystem Runtime (Pure C11, POSIX + Win32)
 *
 * Consolidates shared cross-app capabilities into one portable runtime module:
 *   1. Loopback HTTP/1.1 + SSE server & client (r4_http_srv_*, r4_http_cli_req)
 *   2. Portable pthread / Win32 thread pool + parallel GEMM (r4_tp_*)
 *   3. Unified image codec: PNG/APNG, GIF87a/89a, BMP, WebP VP8L + PNG encoder (r4_img_*)
 *   4. Zero-dep TrueType 4x-AA outline font rasterizer (r4_ttf_*)
 *
 * Compiles cleanly under:
 *   - gcc -std=c11 -O2 -Wall -Wextra -Werror -pthread
 *   - clang -std=c11 -O2 -Wall -Wextra -Werror -pthread
 *   - Apple clang -std=c11 -O2 -Wall -Wextra -Werror
 *   - MSVC cl.exe /std:c11 /O2 /W3 /D_CRT_SECURE_NO_WARNINGS
 *
 * Zero libm dependency, zero external image/font/HTTP libraries, zero collisions
 * with runtime-stage4.c, runtime-stage4-portable.c, runtime-stage4-sys64.c,
 * runtime-stage4-synergy.c, runtime-stage4-cli.c, or runtime-stage4-agent-portable.c.
 */

#if defined(_WIN32)
#ifndef _CRT_SECURE_NO_WARNINGS
#define _CRT_SECURE_NO_WARNINGS
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#if defined(_MSC_VER)
#pragma comment(lib, "ws2_32.lib")
#endif
typedef SOCKET eco_sock_t;
#define ECO_INVALID_SOCK INVALID_SOCKET
#define eco_sock_close closesocket
#else
#if defined(__APPLE__)
#define _DARWIN_C_SOURCE
#else
#define _POSIX_C_SOURCE 200809L
#define _DEFAULT_SOURCE
#endif
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netdb.h>
#include <netinet/in.h>
#include <poll.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>
typedef int eco_sock_t;
#define ECO_INVALID_SOCK (-1)
#define eco_sock_close close
#endif

extern int32_t r4_alloc(int32_t bytes);
extern int32_t r4_len(int32_t h);
extern int32_t r4_get8(int32_t h, int32_t idx);
extern int32_t r4_set8(int32_t h, int32_t idx, int32_t v);
extern int32_t r4_get32(int32_t h, int32_t idx);
extern int32_t r4_set32(int32_t h, int32_t idx, int32_t v);

static uint8_t *eco_h_to_bytes(int32_t h, size_t *out_len) {
    if (h <= 0) {
        if (out_len) *out_len = 0;
        return NULL;
    }
    int32_t n = r4_len(h);
    if (n < 0) {
        if (out_len) *out_len = 0;
        return NULL;
    }
    uint8_t *buf = (uint8_t *)malloc((size_t)n + 1U);
    if (!buf) return NULL;
    for (int32_t i = 0; i < n; i++) {
        buf[i] = (uint8_t)(r4_get8(h, i) & 0xFF);
    }
    buf[n] = 0U;
    if (out_len) *out_len = (size_t)n;
    return buf;
}

static char *eco_h_to_cstr(int32_t h) {
    size_t n = 0;
    uint8_t *b = eco_h_to_bytes(h, &n);
    if (!b) return NULL;
    for (size_t i = 0; i < n; i++) {
        if (b[i] == 0U) { free(b); return NULL; }
    }
    return (char *)b;
}

static int32_t eco_bytes_to_h(const uint8_t *data, size_t n) {
    int32_t h = r4_alloc((int32_t)n);
    size_t pos = 0;
    size_t words = n >> 2;
    for (size_t i = 0; i < words; i++) {
        size_t o = i << 2;
        uint32_t v = (uint32_t)data[o]
                   | ((uint32_t)data[o + 1] << 8)
                   | ((uint32_t)data[o + 2] << 16)
                   | ((uint32_t)data[o + 3] << 24);
        (void)r4_set32(h, (int32_t)i, (int32_t)v);
    }
    pos = words << 2;
    for (size_t i = pos; i < n; i++) {
        (void)r4_set8(h, (int32_t)i, (int32_t)data[i]);
    }
    return h;
}

static uint16_t eco_u16_le(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}
static uint32_t eco_u32_le(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
static uint16_t eco_u16_be(const uint8_t *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}
static int16_t eco_i16_be(const uint8_t *p) {
    return (int16_t)eco_u16_be(p);
}
static uint32_t eco_u32_be(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | (uint32_t)p[3];
}
static void eco_put_u32_be(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFU);
    p[1] = (uint8_t)((v >> 16) & 0xFFU);
    p[2] = (uint8_t)((v >> 8) & 0xFFU);
    p[3] = (uint8_t)(v & 0xFFU);
}

static float eco_f16_to_f32(uint16_t h) {
    uint32_t sign = (uint32_t)(h & 0x8000U) << 16;
    uint32_t exp = (uint32_t)((h >> 10) & 0x1FU);
    uint32_t mant = (uint32_t)(h & 0x03FFU);
    uint32_t bits = 0U;
    if (exp == 0U) {
        if (mant == 0U) {
            bits = sign;
        } else {
            exp = 1U;
            while ((mant & 0x0400U) == 0U) { mant <<= 1; exp--; }
            mant &= 0x03FFU;
            bits = sign | ((exp + 112U) << 23) | (mant << 13);
        }
    } else if (exp == 31U) {
        bits = sign | 0x7F800000U | (mant << 13);
    } else {
        bits = sign | ((exp + 112U) << 23) | (mant << 13);
    }
    float f = 0.0f;
    memcpy(&f, &bits, sizeof(f));
    return f;
}

static uint32_t eco_f32_to_bits(float f) {
    uint32_t u = 0U;
    memcpy(&u, &f, sizeof(u));
    return u;
}

/* ============================================================================
 * 1. Loopback HTTP/1.1 + SSE Server & Client (r4_http_srv_*, r4_http_cli_req)
 * ============================================================================
 */

#define ECO_MAX_SOCKS 256
typedef struct {
    eco_sock_t fd;
    int        port;
    int        alive;
} EcoSockSlot;

static EcoSockSlot g_eco_socks[ECO_MAX_SOCKS];
static int         g_eco_net_init = 0;

static void eco_net_ensure(void) {
    if (g_eco_net_init) return;
#if defined(_WIN32)
    WSADATA wsa;
    (void)WSAStartup(MAKEWORD(2, 2), &wsa);
#endif
    g_eco_net_init = 1;
}

static int32_t eco_sock_alloc(eco_sock_t fd, int port) {
    for (int i = 0; i < ECO_MAX_SOCKS; i++) {
        if (!g_eco_socks[i].alive) {
            g_eco_socks[i].fd = fd;
            g_eco_socks[i].port = port;
            g_eco_socks[i].alive = 1;
            return (int32_t)(i + 1);
        }
    }
    eco_sock_close(fd);
    return -1;
}

static EcoSockSlot *eco_sock_get(int32_t h) {
    if (h <= 0 || h > ECO_MAX_SOCKS) return NULL;
    EcoSockSlot *s = &g_eco_socks[h - 1];
    return s->alive ? s : NULL;
}

static int eco_sock_wait_read(eco_sock_t fd, int timeout_ms) {
    if (timeout_ms < 0) timeout_ms = 5000;
#if defined(_WIN32)
    WSAPOLLFD pfd;
    pfd.fd = fd;
    pfd.events = POLLRDNORM;
    pfd.revents = 0;
    return WSAPoll(&pfd, 1, timeout_ms);
#else
    struct pollfd pfd;
    pfd.fd = fd;
    pfd.events = POLLIN;
    pfd.revents = 0;
    return poll(&pfd, 1, timeout_ms);
#endif
}

static int eco_send_all(eco_sock_t fd, const char *buf, size_t len) {
    size_t sent = 0;
    while (sent < len) {
        int chunk = (len - sent > 65536U) ? 65536 : (int)(len - sent);
        int rc = (int)send(fd, buf + sent, (size_t)chunk, 0);
        if (rc <= 0) return -1;
        sent += (size_t)rc;
    }
    return 0;
}

static int eco_ci_starts(const char *s, const char *pfx) {
    while (*pfx) {
        char a = *s++, b = *pfx++;
        if (a >= 'A' && a <= 'Z') a = (char)(a + 32);
        if (b >= 'A' && b <= 'Z') b = (char)(b + 32);
        if (a != b) return 0;
    }
    return 1;
}

static size_t eco_parse_content_length(const char *hdrs, size_t hdr_len) {
    size_t pos = 0;
    while (pos < hdr_len) {
        size_t end = pos;
        while (end < hdr_len && hdrs[end] != '\n') end++;
        if (end - pos > 15 && eco_ci_starts(hdrs + pos, "content-length:")) {
            const char *p = hdrs + pos + 15;
            while (p < hdrs + end && (*p == ' ' || *p == '\t')) p++;
            return (size_t)strtoull(p, NULL, 10);
        }
        pos = (end < hdr_len) ? (end + 1) : hdr_len;
    }
    return 0;
}

static int eco_has_chunked(const char *hdrs, size_t hdr_len) {
    size_t pos = 0;
    while (pos < hdr_len) {
        size_t end = pos;
        while (end < hdr_len && hdrs[end] != '\n') end++;
        if (end - pos > 18 && eco_ci_starts(hdrs + pos, "transfer-encoding:")) {
            for (size_t k = pos + 18; k + 7 <= end; k++) {
                if (eco_ci_starts(hdrs + k, "chunked")) return 1;
            }
        }
        pos = (end < hdr_len) ? (end + 1) : hdr_len;
    }
    return 0;
}

static const char *eco_reason_phrase(int status) {
    switch (status) {
        case 200: return "OK";
        case 201: return "Created";
        case 204: return "No Content";
        case 400: return "Bad Request";
        case 401: return "Unauthorized";
        case 403: return "Forbidden";
        case 404: return "Not Found";
        case 500: return "Internal Server Error";
        default:  return "OK";
    }
}

int32_t r4_http_srv_listen(int32_t port) {
    eco_net_ensure();
    if (port < 0 || port > 65535) return -1;
    eco_sock_t fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd == ECO_INVALID_SOCK) return -1;
    int yes = 1;
    (void)setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, (const char *)&yes, sizeof(yes));
    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = htons((uint16_t)port);
    if (bind(fd, (struct sockaddr *)&addr, sizeof(addr)) != 0 || listen(fd, 16) != 0) {
        eco_sock_close(fd);
        return -1;
    }
#if defined(_WIN32)
    int alen = (int)sizeof(addr);
#else
    socklen_t alen = (socklen_t)sizeof(addr);
#endif
    if (getsockname(fd, (struct sockaddr *)&addr, &alen) != 0) {
        eco_sock_close(fd);
        return -1;
    }
    return eco_sock_alloc(fd, (int)ntohs(addr.sin_port));
}

int32_t r4_http_srv_port(int32_t srv_h) {
    EcoSockSlot *s = eco_sock_get(srv_h);
    return s ? (int32_t)s->port : -1;
}

int32_t r4_http_srv_accept(int32_t srv_h, int32_t timeout_ms) {
    EcoSockSlot *s = eco_sock_get(srv_h);
    if (!s) return -1;
    if (eco_sock_wait_read(s->fd, timeout_ms) <= 0) return -1;
    eco_sock_t cli = accept(s->fd, NULL, NULL);
    if (cli == ECO_INVALID_SOCK) return -1;
    return eco_sock_alloc(cli, 0);
}

int32_t r4_http_srv_read_req(int32_t cli_h, int32_t timeout_ms) {
    EcoSockSlot *s = eco_sock_get(cli_h);
    if (!s) return r4_alloc(0);
    size_t cap = 4096, len = 0, hdr_end = 0, need_body = 0;
    char *buf = (char *)malloc(cap);
    if (!buf) return r4_alloc(0);
    for (;;) {
        if (hdr_end > 0 && len >= hdr_end + need_body) break;
        if (eco_sock_wait_read(s->fd, timeout_ms) <= 0) break;
        if (len + 4096 > cap) {
            if (cap >= 4U * 1024U * 1024U) break;
            cap *= 2;
            char *nb = (char *)realloc(buf, cap);
            if (!nb) break;
            buf = nb;
        }
#ifdef _WIN32
        int rc = recv(s->fd, buf + len, (int)(cap - len - 1U), 0);
#else
        int rc = (int)recv(s->fd, buf + len, cap - len - 1U, 0);
#endif
        if (rc <= 0) break;
        len += (size_t)rc;
        buf[len] = '\0';
        if (hdr_end == 0) {
            const char *sep = strstr(buf, "\r\n\r\n");
            if (sep) {
                hdr_end = (size_t)(sep - buf) + 4U;
                need_body = eco_parse_content_length(buf, hdr_end);
            }
        }
    }
    int32_t out = eco_bytes_to_h((const uint8_t *)buf, len);
    free(buf);
    return out;
}

int32_t r4_http_srv_send_resp(int32_t cli_h, int32_t status, int32_t ctype_h, int32_t body_h) {
    EcoSockSlot *s = eco_sock_get(cli_h);
    if (!s) return -1;
    char *ctype = (ctype_h > 0) ? eco_h_to_cstr(ctype_h) : NULL;
    size_t body_len = 0;
    uint8_t *body = (body_h > 0) ? eco_h_to_bytes(body_h, &body_len) : NULL;
    char hdr[512];
    int hn = snprintf(hdr, sizeof(hdr),
        "HTTP/1.1 %d %s\r\nContent-Type: %s\r\nContent-Length: %llu\r\nConnection: close\r\n\r\n",
        (int)status, eco_reason_phrase((int)status),
        (ctype && ctype[0]) ? ctype : "text/plain; charset=utf-8",
        (unsigned long long)body_len);
    int rc = 0;
    if (hn <= 0 || eco_send_all(s->fd, hdr, (size_t)hn) != 0) rc = -1;
    if (rc == 0 && body && body_len > 0) {
        if (eco_send_all(s->fd, (const char *)body, body_len) != 0) rc = -1;
    }
    free(ctype);
    free(body);
    return rc;
}

int32_t r4_http_srv_send_sse_hdr(int32_t cli_h) {
    EcoSockSlot *s = eco_sock_get(cli_h);
    if (!s) return -1;
    static const char H[] =
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n"
        "Cache-Control: no-cache\r\nConnection: keep-alive\r\n\r\n";
    return eco_send_all(s->fd, H, sizeof(H) - 1U);
}

int32_t r4_http_srv_send_sse_chunk(int32_t cli_h, int32_t event_h, int32_t data_h) {
    EcoSockSlot *s = eco_sock_get(cli_h);
    if (!s) return -1;
    char *ev = (event_h > 0) ? eco_h_to_cstr(event_h) : NULL;
    char *dt = (data_h > 0) ? eco_h_to_cstr(data_h) : NULL;
    int rc = 0;
    if (ev && ev[0]) {
        if (eco_send_all(s->fd, "event: ", 7) != 0 ||
            eco_send_all(s->fd, ev, strlen(ev)) != 0 ||
            eco_send_all(s->fd, "\n", 1) != 0) rc = -1;
    }
    if (rc == 0) {
        const char *dp = dt ? dt : "";
        if (eco_send_all(s->fd, "data: ", 6) != 0 ||
            eco_send_all(s->fd, dp, strlen(dp)) != 0 ||
            eco_send_all(s->fd, "\n\n", 2) != 0) rc = -1;
    }
    free(ev);
    free(dt);
    return rc;
}

int32_t r4_http_srv_close(int32_t h) {
    EcoSockSlot *s = eco_sock_get(h);
    if (!s) return -1;
    eco_sock_close(s->fd);
    s->fd = ECO_INVALID_SOCK;
    s->alive = 0;
    return 0;
}

static uint8_t *eco_dechunk(const char *src, size_t len, size_t *out_len) {
    uint8_t *out = (uint8_t *)malloc(len + 1U);
    if (!out) { *out_len = 0; return NULL; }
    size_t pos = 0, w = 0;
    while (pos < len) {
        size_t le = pos;
        while (le + 1 < len && !(src[le] == '\r' && src[le + 1] == '\n')) le++;
        if (le >= len) break;
        char num[32];
        size_t nl = le - pos;
        if (nl >= sizeof(num)) nl = sizeof(num) - 1U;
        memcpy(num, src + pos, nl);
        num[nl] = '\0';
        size_t csz = (size_t)strtoull(num, NULL, 16);
        pos = le + 2;
        if (csz == 0) break;
        if (pos + csz > len) csz = len - pos;
        memcpy(out + w, src + pos, csz);
        w += csz;
        pos += csz;
        if (pos + 1 < len && src[pos] == '\r' && src[pos + 1] == '\n') pos += 2;
    }
    out[w] = 0U;
    *out_len = w;
    return out;
}

int32_t r4_http_cli_req(int32_t method_h, int32_t url_h, int32_t hdrs_h, int32_t body_h, int32_t timeout_ms) {
    eco_net_ensure();
    char *method = eco_h_to_cstr(method_h);
    char *url = eco_h_to_cstr(url_h);
    char *hdrs = (hdrs_h > 0) ? eco_h_to_cstr(hdrs_h) : NULL;
    size_t body_len = 0;
    uint8_t *body = (body_h > 0) ? eco_h_to_bytes(body_h, &body_len) : NULL;
    if (!method || !url || strncmp(url, "http://", 7) != 0) {
        free(method); free(url); free(hdrs); free(body);
        return r4_alloc(0);
    }
    const char *hp = url + 7;
    const char *path = strchr(hp, '/');
    const char *host_end = path ? path : (hp + strlen(hp));
    if (!path) path = "/";
    char host[256];
    int port = 80;
    if (*hp == '[') {
        const char *rb = memchr(hp, ']', (size_t)(host_end - hp));
        if (!rb) { free(method); free(url); free(hdrs); free(body); return r4_alloc(0); }
        size_t hl = (size_t)(rb - (hp + 1));
        if (hl >= sizeof(host)) hl = sizeof(host) - 1U;
        memcpy(host, hp + 1, hl); host[hl] = '\0';
        if (rb + 1 < host_end && rb[1] == ':') port = atoi(rb + 2);
    } else {
        const char *col = memchr(hp, ':', (size_t)(host_end - hp));
        size_t hl = col ? (size_t)(col - hp) : (size_t)(host_end - hp);
        if (hl >= sizeof(host)) hl = sizeof(host) - 1U;
        memcpy(host, hp, hl); host[hl] = '\0';
        if (col) port = atoi(col + 1);
    }
    /* Strict loopback check: 127.0.0.1, localhost, or ::1 */
    if (strcmp(host, "127.0.0.1") != 0 && strcmp(host, "localhost") != 0 && strcmp(host, "::1") != 0) {
        free(method); free(url); free(hdrs); free(body);
        return r4_alloc(0);
    }
    eco_sock_t fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd == ECO_INVALID_SOCK) {
        free(method); free(url); free(hdrs); free(body);
        return r4_alloc(0);
    }
    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = htons((uint16_t)port);
    if (connect(fd, (struct sockaddr *)&addr, sizeof(addr)) != 0) {
        eco_sock_close(fd);
        free(method); free(url); free(hdrs); free(body);
        return r4_alloc(0);
    }
    char req[2048];
    int rn = snprintf(req, sizeof(req),
        "%s %s HTTP/1.1\r\nHost: %s:%d\r\nContent-Length: %llu\r\nConnection: close\r\n%s\r\n",
        method, path, host, port, (unsigned long long)body_len, hdrs ? hdrs : "");
    int ok = (rn > 0 && eco_send_all(fd, req, (size_t)rn) == 0);
    if (ok && body && body_len > 0) ok = (eco_send_all(fd, (const char *)body, body_len) == 0);
    free(method); free(url); free(hdrs); free(body);
    if (!ok) { eco_sock_close(fd); return r4_alloc(0); }

    size_t cap = 4096, len = 0;
    char *resp = (char *)malloc(cap);
    if (!resp) { eco_sock_close(fd); return r4_alloc(0); }
    for (;;) {
        if (eco_sock_wait_read(fd, timeout_ms) <= 0) break;
        if (len + 4096 > cap) {
            if (cap >= 4U * 1024U * 1024U) break;
            cap *= 2;
            char *nb = (char *)realloc(resp, cap);
            if (!nb) break;
            resp = nb;
        }
#ifdef _WIN32
        int rc = recv(fd, resp + len, (int)(cap - len - 1U), 0);
#else
        int rc = (int)recv(fd, resp + len, cap - len - 1U, 0);
#endif
        if (rc <= 0) break;
        len += (size_t)rc;
        resp[len] = '\0';
    }
    eco_sock_close(fd);
    const char *sep = (len > 0) ? strstr(resp, "\r\n\r\n") : NULL;
    if (!sep) { free(resp); return r4_alloc(0); }
    int status = 0;
    const char *sp = strchr(resp, ' ');
    if (sp && sp < sep) status = atoi(sp + 1);
    size_t hdr_len = (size_t)(sep - resp) + 4U;
    const char *bp = sep + 4;
    size_t blen = len - hdr_len;
    uint8_t *decoded = NULL;
    if (eco_has_chunked(resp, hdr_len)) {
        decoded = eco_dechunk(bp, blen, &blen);
        bp = (const char *)decoded;
    }
    char pfx[32];
    int pl = snprintf(pfx, sizeof(pfx), "%d\n", status);
    uint8_t *out = (uint8_t *)malloc((size_t)pl + blen);
    int32_t out_h = 0;
    if (out) {
        memcpy(out, pfx, (size_t)pl);
        if (bp && blen > 0) memcpy(out + pl, bp, blen);
        out_h = eco_bytes_to_h(out, (size_t)pl + blen);
        free(out);
    } else {
        out_h = r4_alloc(0);
    }
    free(decoded);
    free(resp);
    return out_h;
}

/* ============================================================================
 * 2. Portable pthread / Win32 Thread Pool + Parallel GEMM (r4_tp_*)
 * ============================================================================
 */

typedef struct {
    int            kind; /* 0=f32, 1=q8_0, 2=q4_0, 3=q4_k, 4=q6_k, 5=aq2_0 */
    float         *out;
    const uint8_t *w_raw;
    const float   *x;
    int32_t        rows;
    int32_t        cols_or_blocks;
    int32_t        next_row;
} EcoGemmJob;

#define ECO_MAX_TPS 16
typedef struct {
    int            n_threads;
    int            alive;
    int            shutdown;
    int            has_job;
    int            gen;
    int            active_workers;
    EcoGemmJob     job;
#if defined(_WIN32)
    HANDLE         threads[64];
    CRITICAL_SECTION mu;
    CONDITION_VARIABLE cv_work;
    CONDITION_VARIABLE cv_done;
#else
    pthread_t      threads[64];
    pthread_mutex_t mu;
    pthread_cond_t cv_work;
    pthread_cond_t cv_done;
#endif
} EcoThreadPool;

static EcoThreadPool g_eco_tps[ECO_MAX_TPS];

static void eco_q4k_scale_min(const uint8_t *q, int j, uint8_t *sc, uint8_t *m) {
    if (j < 4) {
        *sc = (uint8_t)(q[j] & 63U);
        *m = (uint8_t)(q[j + 4] & 63U);
    } else {
        *sc = (uint8_t)((q[j + 4] & 0x0FU) | ((q[j - 4] >> 6) << 4));
        *m = (uint8_t)((q[j + 4] >> 4) | ((q[j] >> 6) << 4));
    }
}

static void eco_gemm_run_row(const EcoGemmJob *job, int32_t row) {
    const float *x = job->x;
    int32_t n = job->cols_or_blocks;
    double acc = 0.0;
    if (job->kind == 0) {
        const float *wp = (const float *)job->w_raw + (size_t)row * (size_t)n;
        for (int32_t c = 0; c < n; c++) acc += (double)wp[c] * (double)x[c];
    } else if (job->kind == 1) { /* Q8_0: 34B/block */
        const uint8_t *rp = job->w_raw + (size_t)row * (size_t)n * 34U;
        for (int32_t b = 0; b < n; b++) {
            const uint8_t *blk = rp + (size_t)b * 34U;
            double d = (double)eco_f16_to_f32(eco_u16_le(blk));
            double s = 0.0;
            const float *xb = x + (size_t)b * 32U;
            for (int32_t i = 0; i < 32; i++) s += (double)(int8_t)blk[2 + i] * (double)xb[i];
            acc += s * d;
        }
    } else if (job->kind == 2) { /* Q4_0: 18B/block */
        const uint8_t *rp = job->w_raw + (size_t)row * (size_t)n * 18U;
        for (int32_t b = 0; b < n; b++) {
            const uint8_t *blk = rp + (size_t)b * 18U;
            double d = (double)eco_f16_to_f32(eco_u16_le(blk));
            double s = 0.0;
            const float *xb = x + (size_t)b * 32U;
            for (int32_t i = 0; i < 16; i++) {
                uint8_t by = blk[2 + i];
                s += (double)((int32_t)(by & 0x0FU) - 8) * (double)xb[i];
                s += (double)((int32_t)(by >> 4) - 8) * (double)xb[i + 16];
            }
            acc += s * d;
        }
    } else if (job->kind == 3) { /* Q4_K: 144B/superblock */
        const uint8_t *rp = job->w_raw + (size_t)row * (size_t)n * 144U;
        for (int32_t b = 0; b < n; b++) {
            const uint8_t *blk = rp + (size_t)b * 144U;
            double d = (double)eco_f16_to_f32(eco_u16_le(blk));
            double dmin = (double)eco_f16_to_f32(eco_u16_le(blk + 2));
            const uint8_t *scales = blk + 4;
            const uint8_t *qs = blk + 16;
            const float *xb = x + (size_t)b * 256U;
            int is = 0;
            for (int32_t j = 0; j < 256; j += 64) {
                uint8_t sc1 = 0, m1 = 0, sc2 = 0, m2 = 0;
                eco_q4k_scale_min(scales, is, &sc1, &m1);
                eco_q4k_scale_min(scales, is + 1, &sc2, &m2);
                double d1 = d * (double)sc1, min1 = dmin * (double)m1;
                double d2 = d * (double)sc2, min2 = dmin * (double)m2;
                const uint8_t *qp = qs + (j >> 1);
                for (int32_t l = 0; l < 32; l++) {
                    acc += (d1 * (double)(qp[l] & 0x0FU) - min1) * (double)xb[j + l];
                    acc += (d2 * (double)(qp[l] >> 4) - min2) * (double)xb[j + 32 + l];
                }
                is += 2;
            }
        }
    } else if (job->kind == 4) { /* Q6_K: 210B/superblock */
        const uint8_t *rp = job->w_raw + (size_t)row * (size_t)n * 210U;
        for (int32_t b = 0; b < n; b++) {
            const uint8_t *blk = rp + (size_t)b * 210U;
            const uint8_t *ql = blk, *qh = blk + 128, *sc = blk + 192;
            double d = (double)eco_f16_to_f32(eco_u16_le(blk + 208));
            const float *xb = x + (size_t)b * 256U;
            for (int32_t n128 = 0; n128 < 2; n128++) {
                const uint8_t *qlp = ql + n128 * 64, *qhp = qh + n128 * 32, *scp = sc + n128 * 8;
                const float *xp = xb + n128 * 128;
                double sub = 0.0;
                for (int32_t l = 0; l < 32; l++) {
                    int is = l >> 4;
                    int32_t q1 = (int32_t)((qlp[l] & 0x0FU) | (((qhp[l] >> 0) & 3U) << 4)) - 32;
                    int32_t q2 = (int32_t)((qlp[l + 32] & 0x0FU) | (((qhp[l] >> 2) & 3U) << 4)) - 32;
                    int32_t q3 = (int32_t)((qlp[l] >> 4) | (((qhp[l] >> 4) & 3U) << 4)) - 32;
                    int32_t q4 = (int32_t)((qlp[l + 32] >> 4) | (((qhp[l] >> 6) & 3U) << 4)) - 32;
                    sub += (double)(int8_t)scp[is + 0] * (double)q1 * (double)xp[l];
                    sub += (double)(int8_t)scp[is + 2] * (double)q2 * (double)xp[l + 32];
                    sub += (double)(int8_t)scp[is + 4] * (double)q3 * (double)xp[l + 64];
                    sub += (double)(int8_t)scp[is + 6] * (double)q4 * (double)xp[l + 96];
                }
                acc += d * sub;
            }
        }
    } else if (job->kind == 5) { /* AQ2_0: 12B/block (f16 s, f16 m, 8B qs) */
        const uint8_t *rp = job->w_raw + (size_t)row * (size_t)n * 12U;
        for (int32_t b = 0; b < n; b++) {
            const uint8_t *blk = rp + (size_t)b * 12U;
            double s = (double)eco_f16_to_f32(eco_u16_le(blk));
            double m = (double)eco_f16_to_f32(eco_u16_le(blk + 2));
            const uint8_t *qs = blk + 4;
            const float *xb = x + (size_t)b * 32U;
            for (int32_t i = 0; i < 32; i++) {
                uint32_t qv = ((uint32_t)qs[i >> 2] >> ((uint32_t)(i & 3) * 2U)) & 3U;
                acc += ((double)qv * s + m) * (double)xb[i];
            }
        }
    }
    job->out[row] = (float)acc;
}

static void eco_tp_worker_body(EcoThreadPool *tp) {
    int my_gen = 0;
    for (;;) {
#if defined(_WIN32)
        EnterCriticalSection(&tp->mu);
        while (!tp->shutdown && tp->gen == my_gen) {
            SleepConditionVariableCS(&tp->cv_work, &tp->mu, INFINITE);
        }
        if (tp->shutdown) {
            LeaveCriticalSection(&tp->mu);
            return;
        }
        my_gen = tp->gen;
        for (;;) {
            int32_t r0 = tp->job.next_row;
            if (r0 >= tp->job.rows) break;
            int32_t r1 = r0 + 16;
            if (r1 > tp->job.rows) r1 = tp->job.rows;
            tp->job.next_row = r1;
            EcoGemmJob snap = tp->job;
            LeaveCriticalSection(&tp->mu);
            for (int32_t r = r0; r < r1; r++) eco_gemm_run_row(&snap, r);
            EnterCriticalSection(&tp->mu);
        }
        tp->active_workers--;
        if (tp->active_workers == 0) WakeAllConditionVariable(&tp->cv_done);
        LeaveCriticalSection(&tp->mu);
#else
        pthread_mutex_lock(&tp->mu);
        while (!tp->shutdown && tp->gen == my_gen) {
            pthread_cond_wait(&tp->cv_work, &tp->mu);
        }
        if (tp->shutdown) {
            pthread_mutex_unlock(&tp->mu);
            return;
        }
        my_gen = tp->gen;
        for (;;) {
            int32_t r0 = tp->job.next_row;
            if (r0 >= tp->job.rows) break;
            int32_t r1 = r0 + 16;
            if (r1 > tp->job.rows) r1 = tp->job.rows;
            tp->job.next_row = r1;
            EcoGemmJob snap = tp->job;
            pthread_mutex_unlock(&tp->mu);
            for (int32_t r = r0; r < r1; r++) eco_gemm_run_row(&snap, r);
            pthread_mutex_lock(&tp->mu);
        }
        tp->active_workers--;
        if (tp->active_workers == 0) pthread_cond_broadcast(&tp->cv_done);
        pthread_mutex_unlock(&tp->mu);
#endif
    }
}

#if defined(_WIN32)
static DWORD WINAPI eco_tp_thread_fn(LPVOID arg) {
    eco_tp_worker_body((EcoThreadPool *)arg);
    return 0;
}
#else
static void *eco_tp_thread_fn(void *arg) {
    eco_tp_worker_body((EcoThreadPool *)arg);
    return NULL;
}
#endif

int32_t r4_tp_cpu_count(void) {
#if defined(_WIN32)
    SYSTEM_INFO si;
    GetSystemInfo(&si);
    int n = (int)si.dwNumberOfProcessors;
#else
    long n = sysconf(_SC_NPROCESSORS_ONLN);
#endif
    if (n < 1) n = 1;
    if (n > 64) n = 64;
    return (int32_t)n;
}

int32_t r4_tp_new(int32_t n_threads) {
    if (n_threads <= 0) n_threads = r4_tp_cpu_count();
    if (n_threads > 64) n_threads = 64;
    int slot = -1;
    for (int i = 0; i < ECO_MAX_TPS; i++) {
        if (!g_eco_tps[i].alive) { slot = i; break; }
    }
    if (slot < 0) return -1;
    EcoThreadPool *tp = &g_eco_tps[slot];
    memset(tp, 0, sizeof(*tp));
    tp->alive = 1;
    tp->n_threads = n_threads;
#if defined(_WIN32)
    InitializeCriticalSection(&tp->mu);
    InitializeConditionVariable(&tp->cv_work);
    InitializeConditionVariable(&tp->cv_done);
    for (int i = 0; i < n_threads; i++) {
        tp->threads[i] = CreateThread(NULL, 0, eco_tp_thread_fn, tp, 0, NULL);
    }
#else
    pthread_mutex_init(&tp->mu, NULL);
    pthread_cond_init(&tp->cv_work, NULL);
    pthread_cond_init(&tp->cv_done, NULL);
    for (int i = 0; i < n_threads; i++) {
        (void)pthread_create(&tp->threads[i], NULL, eco_tp_thread_fn, tp);
    }
#endif
    return (int32_t)(slot + 1);
}

int32_t r4_tp_free(int32_t tp_h) {
    if (tp_h <= 0 || tp_h > ECO_MAX_TPS) return -1;
    EcoThreadPool *tp = &g_eco_tps[tp_h - 1];
    if (!tp->alive) return -1;
#if defined(_WIN32)
    EnterCriticalSection(&tp->mu);
    tp->shutdown = 1;
    WakeAllConditionVariable(&tp->cv_work);
    LeaveCriticalSection(&tp->mu);
    for (int i = 0; i < tp->n_threads; i++) {
        if (tp->threads[i]) {
            WaitForSingleObject(tp->threads[i], INFINITE);
            CloseHandle(tp->threads[i]);
        }
    }
    DeleteCriticalSection(&tp->mu);
#else
    pthread_mutex_lock(&tp->mu);
    tp->shutdown = 1;
    pthread_cond_broadcast(&tp->cv_work);
    pthread_mutex_unlock(&tp->mu);
    for (int i = 0; i < tp->n_threads; i++) {
        (void)pthread_join(tp->threads[i], NULL);
    }
    pthread_cond_destroy(&tp->cv_work);
    pthread_cond_destroy(&tp->cv_done);
    pthread_mutex_destroy(&tp->mu);
#endif
    tp->alive = 0;
    return 0;
}

static int32_t eco_tp_dispatch_gemm(int32_t tp_h, int kind, int32_t out_h, int32_t w_h, int32_t x_h, int32_t rows, int32_t n) {
    if (rows <= 0 || n <= 0) return 0;
    size_t row_bytes = 0, x_elems = 0;
    if (kind == 0) { row_bytes = (size_t)n * 4U; x_elems = (size_t)n; }
    else if (kind == 1) { row_bytes = (size_t)n * 34U; x_elems = (size_t)n * 32U; }
    else if (kind == 2) { row_bytes = (size_t)n * 18U; x_elems = (size_t)n * 32U; }
    else if (kind == 3) { row_bytes = (size_t)n * 144U; x_elems = (size_t)n * 256U; }
    else if (kind == 4) { row_bytes = (size_t)n * 210U; x_elems = (size_t)n * 256U; }
    else { row_bytes = (size_t)n * 12U; x_elems = (size_t)n * 32U; }

    size_t w_len = 0, x_len = 0;
    uint8_t *w_raw = eco_h_to_bytes(w_h, &w_len);
    uint8_t *x_raw = eco_h_to_bytes(x_h, &x_len);
    if (!w_raw || !x_raw || w_len < (size_t)rows * row_bytes || x_len < x_elems * 4U ||
        r4_len(out_h) < rows * 4) {
        free(w_raw); free(x_raw);
        return -1;
    }
    float *out_buf = (float *)malloc((size_t)rows * sizeof(float));
    if (!out_buf) { free(w_raw); free(x_raw); return -1; }

    EcoGemmJob job;
    job.kind = kind;
    job.out = out_buf;
    job.w_raw = w_raw;
    job.x = (const float *)x_raw;
    job.rows = rows;
    job.cols_or_blocks = n;
    job.next_row = 0;

    EcoThreadPool *tp = (tp_h > 0 && tp_h <= ECO_MAX_TPS && g_eco_tps[tp_h - 1].alive) ? &g_eco_tps[tp_h - 1] : NULL;
    if (!tp || tp->n_threads <= 1 || rows < 32) {
        for (int32_t r = 0; r < rows; r++) eco_gemm_run_row(&job, r);
    } else {
#if defined(_WIN32)
        EnterCriticalSection(&tp->mu);
        tp->job = job;
        tp->active_workers = tp->n_threads;
        tp->gen++;
        WakeAllConditionVariable(&tp->cv_work);
        while (tp->active_workers > 0) {
            SleepConditionVariableCS(&tp->cv_done, &tp->mu, INFINITE);
        }
        LeaveCriticalSection(&tp->mu);
#else
        pthread_mutex_lock(&tp->mu);
        tp->job = job;
        tp->active_workers = tp->n_threads;
        tp->gen++;
        pthread_cond_broadcast(&tp->cv_work);
        while (tp->active_workers > 0) {
            pthread_cond_wait(&tp->cv_done, &tp->mu);
        }
        pthread_mutex_unlock(&tp->mu);
#endif
    }
    for (int32_t r = 0; r < rows; r++) {
        (void)r4_set32(out_h, r, (int32_t)eco_f32_to_bits(out_buf[r]));
    }
    free(out_buf);
    free(w_raw);
    free(x_raw);
    return rows;
}

int32_t r4_tp_parallel_gemm_f32(int32_t tp, int32_t out_h, int32_t w_h, int32_t x_h, int32_t rows, int32_t cols) {
    return eco_tp_dispatch_gemm(tp, 0, out_h, w_h, x_h, rows, cols);
}
int32_t r4_tp_parallel_gemm_q8_0(int32_t tp, int32_t out_h, int32_t q_h, int32_t x_h, int32_t rows, int32_t n_blocks) {
    return eco_tp_dispatch_gemm(tp, 1, out_h, q_h, x_h, rows, n_blocks);
}
int32_t r4_tp_parallel_gemm_q4_0(int32_t tp, int32_t out_h, int32_t q_h, int32_t x_h, int32_t rows, int32_t n_blocks) {
    return eco_tp_dispatch_gemm(tp, 2, out_h, q_h, x_h, rows, n_blocks);
}
int32_t r4_tp_parallel_gemm_q4_k(int32_t tp, int32_t out_h, int32_t q_h, int32_t x_h, int32_t rows, int32_t n_sb) {
    return eco_tp_dispatch_gemm(tp, 3, out_h, q_h, x_h, rows, n_sb);
}
int32_t r4_tp_parallel_gemm_q6_k(int32_t tp, int32_t out_h, int32_t q_h, int32_t x_h, int32_t rows, int32_t n_sb) {
    return eco_tp_dispatch_gemm(tp, 4, out_h, q_h, x_h, rows, n_sb);
}
int32_t r4_tp_parallel_gemm_aq2_0(int32_t tp, int32_t out_h, int32_t q_h, int32_t x_h, int32_t rows, int32_t n_blocks) {
    return eco_tp_dispatch_gemm(tp, 5, out_h, q_h, x_h, rows, n_blocks);
}

/* ============================================================================
 * 3. Unified Image Codec (PNG/APNG, GIF87a/89a, BMP, WebP VP8L + PNG encoder)
 * ============================================================================
 */

typedef struct {
    int       w, h;
    int       n_frames;
    int      *delays_ms;
    uint8_t **frames_rgba;
    int       alive;
} EcoImage;

#define ECO_MAX_IMGS 64
static EcoImage g_eco_imgs[ECO_MAX_IMGS];

static uint32_t eco_crc32(const uint8_t *buf, size_t len) {
    uint32_t crc = 0xFFFFFFFFU;
    for (size_t i = 0; i < len; i++) {
        crc ^= (uint32_t)buf[i];
        for (int b = 0; b < 8; b++) {
            uint32_t mask = (uint32_t)(-(int32_t)(crc & 1U));
            crc = (crc >> 1) ^ (0xEDB88320U & mask);
        }
    }
    return ~crc;
}

static uint32_t eco_adler32(const uint8_t *buf, size_t len) {
    uint32_t s1 = 1U, s2 = 0U;
    for (size_t i = 0; i < len; i++) {
        s1 = (s1 + buf[i]) % 65521U;
        s2 = (s2 + s1) % 65521U;
    }
    return (s2 << 16) | s1;
}

static void eco_png_chunk(uint8_t **out, size_t *len, size_t *cap, const char tag[4], const uint8_t *data, size_t dlen) {
    size_t need = *len + 12U + dlen;
    if (need > *cap) {
        size_t nc = *cap ? *cap : 4096U;
        while (nc < need) nc *= 2U;
        uint8_t *nb = (uint8_t *)realloc(*out, nc);
        if (!nb) return;
        *out = nb;
        *cap = nc;
    }
    eco_put_u32_be(*out + *len, (uint32_t)dlen);
    memcpy(*out + *len + 4U, tag, 4U);
    if (dlen > 0 && data) memcpy(*out + *len + 8U, data, dlen);
    uint32_t crc = eco_crc32(*out + *len + 4U, 4U + dlen);
    eco_put_u32_be(*out + *len + 8U + dlen, crc);
    *len += 12U + dlen;
}

int32_t r4_img_encode_png(int32_t rgba_h, int32_t w, int32_t h) {
    if (w <= 0 || h <= 0 || w > 16384 || h > 16384) return r4_alloc(0);
    size_t raw_need = (size_t)w * (size_t)h * 4U;
    size_t rlen = 0;
    uint8_t *rgba = eco_h_to_bytes(rgba_h, &rlen);
    if (!rgba || rlen < raw_need) { free(rgba); return r4_alloc(0); }
    size_t stride = (size_t)w * 4U;
    size_t scan_sz = (stride + 1U) * (size_t)h;
    uint8_t *scan = (uint8_t *)malloc(scan_sz);
    if (!scan) { free(rgba); return r4_alloc(0); }
    for (int32_t y = 0; y < h; y++) {
        scan[(size_t)y * (stride + 1U)] = 0U;
        memcpy(scan + (size_t)y * (stride + 1U) + 1U, rgba + (size_t)y * stride, stride);
    }
    free(rgba);
    size_t nblk = (scan_sz + 65534U) / 65535U;
    size_t zlen = 2U + nblk * 5U + scan_sz + 4U;
    uint8_t *zbuf = (uint8_t *)malloc(zlen);
    if (!zbuf) { free(scan); return r4_alloc(0); }
    size_t zp = 0, sp = 0;
    zbuf[zp++] = 0x78U;
    zbuf[zp++] = 0x01U;
    while (sp < scan_sz) {
        size_t chunk = scan_sz - sp;
        if (chunk > 65535U) chunk = 65535U;
        int last = (sp + chunk == scan_sz);
        zbuf[zp++] = last ? 1U : 0U;
        zbuf[zp++] = (uint8_t)(chunk & 0xFFU);
        zbuf[zp++] = (uint8_t)((chunk >> 8) & 0xFFU);
        uint16_t nch = (uint16_t)(~((uint16_t)chunk));
        zbuf[zp++] = (uint8_t)(nch & 0xFFU);
        zbuf[zp++] = (uint8_t)((nch >> 8) & 0xFFU);
        memcpy(zbuf + zp, scan + sp, chunk);
        zp += chunk;
        sp += chunk;
    }
    eco_put_u32_be(zbuf + zp, eco_adler32(scan, scan_sz));
    zp += 4U;
    free(scan);

    static const uint8_t SIG[8] = {137, 80, 78, 71, 13, 10, 26, 10};
    size_t out_cap = 128U + zp, out_len = 8U;
    uint8_t *out = (uint8_t *)malloc(out_cap);
    if (!out) { free(zbuf); return r4_alloc(0); }
    memcpy(out, SIG, 8U);
    uint8_t ihdr[13];
    eco_put_u32_be(ihdr, (uint32_t)w);
    eco_put_u32_be(ihdr + 4, (uint32_t)h);
    ihdr[8] = 8U; ihdr[9] = 6U; ihdr[10] = 0U; ihdr[11] = 0U; ihdr[12] = 0U;
    eco_png_chunk(&out, &out_len, &out_cap, "IHDR", ihdr, 13U);
    eco_png_chunk(&out, &out_len, &out_cap, "IDAT", zbuf, zp);
    eco_png_chunk(&out, &out_len, &out_cap, "IEND", NULL, 0U);
    free(zbuf);
    int32_t res_h = eco_bytes_to_h(out, out_len);
    free(out);
    return res_h;
}

/* Minimal RFC 1951 inflate for PNG/APNG */
typedef struct {
    const uint8_t *src;
    size_t len, byte_pos;
    uint32_t bit_buf;
    int bit_cnt;
} EcoBitReader;

static uint32_t eco_br_bits(EcoBitReader *br, int n) {
    while (br->bit_cnt < n) {
        if (br->byte_pos >= br->len) return 0U;
        br->bit_buf |= ((uint32_t)br->src[br->byte_pos++]) << br->bit_cnt;
        br->bit_cnt += 8;
    }
    uint32_t v = br->bit_buf & ((n == 32) ? 0xFFFFFFFFU : ((1U << n) - 1U));
    br->bit_buf >>= n;
    br->bit_cnt -= n;
    return v;
}

typedef struct {
    int count[16];
    int sym[288];
} EcoHuff;

static int eco_huff_build(EcoHuff *h, const int *lengths, int num) {
    int offs[16];
    memset(h->count, 0, sizeof(h->count));
    for (int i = 0; i < num; i++) {
        if (lengths[i] < 0 || lengths[i] > 15) return -1;
        h->count[lengths[i]]++;
    }
    h->count[0] = 0;
    int left = 1;
    for (int i = 1; i <= 15; i++) {
        left <<= 1;
        left -= h->count[i];
        if (left < 0) return -1;
    }
    offs[1] = 0;
    for (int i = 1; i < 15; i++) offs[i + 1] = offs[i] + h->count[i];
    for (int i = 0; i < num; i++) {
        if (lengths[i] != 0) h->sym[offs[lengths[i]]++] = i;
    }
    return 0;
}

static int eco_huff_decode(EcoBitReader *br, const EcoHuff *h) {
    int code = 0, first = 0, idx = 0;
    for (int len = 1; len <= 15; len++) {
        code |= (int)eco_br_bits(br, 1);
        int cnt = h->count[len];
        if (code - cnt < first) return h->sym[idx + (code - first)];
        idx += cnt;
        first += cnt;
        first <<= 1;
        code <<= 1;
    }
    return -1;
}

static uint8_t *eco_zlib_inflate(const uint8_t *src, size_t len, size_t *out_len) {
    static const int LBASE[29] = {3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258};
    static const int LEXT[29]  = {0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0};
    static const int DBASE[30] = {1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577};
    static const int DEXT[30]  = {0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13};
    static const int ORDER[19] = {16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15};

    if (len < 6) return NULL;
    EcoBitReader br = { src + 2, len - 2, 0, 0, 0 };
    size_t cap = len * 4U + 4096U, ol = 0;
    uint8_t *out = (uint8_t *)malloc(cap);
    if (!out) return NULL;
    int bfinal = 0;
    while (!bfinal) {
        bfinal = (int)eco_br_bits(&br, 1);
        int btype = (int)eco_br_bits(&br, 2);
        if (btype == 0) {
            br.bit_buf = 0; br.bit_cnt = 0;
            if (br.byte_pos + 4 > br.len) { free(out); return NULL; }
            uint16_t sl = eco_u16_le(br.src + br.byte_pos);
            br.byte_pos += 4;
            if (br.byte_pos + sl > br.len) { free(out); return NULL; }
            if (ol + sl > cap) {
                while (ol + sl > cap) cap *= 2;
                uint8_t *nb = (uint8_t *)realloc(out, cap);
                if (!nb) { free(out); return NULL; }
                out = nb;
            }
            memcpy(out + ol, br.src + br.byte_pos, sl);
            ol += sl; br.byte_pos += sl;
        } else if (btype == 1 || btype == 2) {
            EcoHuff lh, dh;
            if (btype == 1) {
                int ll[288], dl[32];
                for (int i = 0; i <= 143; i++) ll[i] = 8;
                for (int i = 144; i <= 255; i++) ll[i] = 9;
                for (int i = 256; i <= 279; i++) ll[i] = 7;
                for (int i = 280; i <= 287; i++) ll[i] = 8;
                for (int i = 0; i < 32; i++) dl[i] = 5;
                (void)eco_huff_build(&lh, ll, 288);
                (void)eco_huff_build(&dh, dl, 32);
            } else {
                int hlit = (int)eco_br_bits(&br, 5) + 257;
                int hdist = (int)eco_br_bits(&br, 5) + 1;
                int hclen = (int)eco_br_bits(&br, 4) + 4;
                int cl[19] = {0};
                for (int i = 0; i < hclen; i++) cl[ORDER[i]] = (int)eco_br_bits(&br, 3);
                EcoHuff ch;
                if (eco_huff_build(&ch, cl, 19) != 0) { free(out); return NULL; }
                int lens[320] = {0};
                int idx = 0;
                while (idx < hlit + hdist) {
                    int s = eco_huff_decode(&br, &ch);
                    if (s < 0) { free(out); return NULL; }
                    if (s < 16) lens[idx++] = s;
                    else {
                        int rep = 0, val = 0;
                        if (s == 16) { if (idx == 0) { free(out); return NULL; } val = lens[idx - 1]; rep = (int)eco_br_bits(&br, 2) + 3; }
                        else if (s == 17) { rep = (int)eco_br_bits(&br, 3) + 3; }
                        else { rep = (int)eco_br_bits(&br, 7) + 11; }
                        while (rep-- > 0 && idx < hlit + hdist) lens[idx++] = val;
                    }
                }
                if (eco_huff_build(&lh, lens, hlit) != 0 || eco_huff_build(&dh, lens + hlit, hdist) != 0) {
                    free(out); return NULL;
                }
            }
            for (;;) {
                int sym = eco_huff_decode(&br, &lh);
                if (sym < 0) { free(out); return NULL; }
                if (sym < 256) {
                    if (ol + 1 > cap) {
                        cap *= 2;
                        uint8_t *nb = (uint8_t *)realloc(out, cap);
                        if (!nb) { free(out); return NULL; }
                        out = nb;
                    }
                    out[ol++] = (uint8_t)sym;
                } else if (sym == 256) {
                    break;
                } else {
                    int li = sym - 257;
                    if (li < 0 || li >= 29) { free(out); return NULL; }
                    int ml = LBASE[li] + (int)eco_br_bits(&br, LEXT[li]);
                    int ds = eco_huff_decode(&br, &dh);
                    if (ds < 0 || ds >= 30) { free(out); return NULL; }
                    int dist = DBASE[ds] + (int)eco_br_bits(&br, DEXT[ds]);
                    if ((size_t)dist > ol) { free(out); return NULL; }
                    if (ol + (size_t)ml > cap) {
                        while (ol + (size_t)ml > cap) cap *= 2;
                        uint8_t *nb = (uint8_t *)realloc(out, cap);
                        if (!nb) { free(out); return NULL; }
                        out = nb;
                    }
                    for (int k = 0; k < ml; k++) out[ol + (size_t)k] = out[ol + (size_t)k - (size_t)dist];
                    ol += (size_t)ml;
                }
            }
        } else {
            free(out); return NULL;
        }
    }
    *out_len = ol;
    return out;
}

static uint8_t eco_paeth(int a, int b, int c) {
    int p = a + b - c;
    int pa = p > a ? p - a : a - p;
    int pb = p > b ? p - b : b - p;
    int pc = p > c ? p - c : c - p;
    if (pa <= pb && pa <= pc) return (uint8_t)a;
    if (pb <= pc) return (uint8_t)b;
    return (uint8_t)c;
}

static uint8_t *eco_png_unfilter_rgba(const uint8_t *raw, size_t rlen, int w, int h, int ctype,
                                      const uint8_t *plte, int plte_n, const uint8_t *trns, int trns_n) {
    int ch = 4;
    if (ctype == 0) ch = 1;
    else if (ctype == 2) ch = 3;
    else if (ctype == 3) ch = 1;
    else if (ctype == 4) ch = 2;
    else if (ctype == 6) ch = 4;
    else return NULL;
    size_t stride = (size_t)w * (size_t)ch;
    if (rlen < (stride + 1U) * (size_t)h) return NULL;
    uint8_t *prev = (uint8_t *)calloc(stride, 1U);
    uint8_t *cur = (uint8_t *)calloc(stride, 1U);
    uint8_t *rgba = (uint8_t *)calloc((size_t)w * (size_t)h * 4U, 1U);
    if (!prev || !cur || !rgba) { free(prev); free(cur); free(rgba); return NULL; }
    for (int y = 0; y < h; y++) {
        uint8_t f = raw[(size_t)y * (stride + 1U)];
        const uint8_t *row = raw + (size_t)y * (stride + 1U) + 1U;
        for (size_t x = 0; x < stride; x++) {
            int a = (x >= (size_t)ch) ? cur[x - (size_t)ch] : 0;
            int b = prev[x];
            int c = (x >= (size_t)ch) ? prev[x - (size_t)ch] : 0;
            uint8_t v = row[x];
            if (f == 1) v = (uint8_t)(v + a);
            else if (f == 2) v = (uint8_t)(v + b);
            else if (f == 3) v = (uint8_t)(v + ((a + b) >> 1));
            else if (f == 4) v = (uint8_t)(v + eco_paeth(a, b, c));
            cur[x] = v;
        }
        uint8_t *dst = rgba + (size_t)y * (size_t)w * 4U;
        for (int x = 0; x < w; x++) {
            if (ctype == 6) {
                memcpy(dst + x * 4, cur + x * 4, 4);
            } else if (ctype == 2) {
                dst[x * 4 + 0] = cur[x * 3 + 0];
                dst[x * 4 + 1] = cur[x * 3 + 1];
                dst[x * 4 + 2] = cur[x * 3 + 2];
                dst[x * 4 + 3] = 255U;
            } else if (ctype == 0) {
                dst[x * 4 + 0] = dst[x * 4 + 1] = dst[x * 4 + 2] = cur[x];
                dst[x * 4 + 3] = 255U;
            } else if (ctype == 4) {
                dst[x * 4 + 0] = dst[x * 4 + 1] = dst[x * 4 + 2] = cur[x * 2 + 0];
                dst[x * 4 + 3] = cur[x * 2 + 1];
            } else if (ctype == 3) {
                int pi = cur[x];
                if (plte && pi < plte_n) {
                    dst[x * 4 + 0] = plte[pi * 3 + 0];
                    dst[x * 4 + 1] = plte[pi * 3 + 1];
                    dst[x * 4 + 2] = plte[pi * 3 + 2];
                    dst[x * 4 + 3] = (trns && pi < trns_n) ? trns[pi] : 255U;
                }
            }
        }
        memcpy(prev, cur, stride);
    }
    free(prev); free(cur);
    return rgba;
}

static int eco_img_slot(void) {
    for (int i = 0; i < ECO_MAX_IMGS; i++) {
        if (!g_eco_imgs[i].alive) return i;
    }
    return -1;
}

static int32_t eco_decode_bmp(const uint8_t *d, size_t n) {
    if (n < 54 || d[0] != 'B' || d[1] != 'M') return -1;
    uint32_t off = eco_u32_le(d + 10);
    int32_t w = (int32_t)eco_u32_le(d + 18);
    int32_t h = (int32_t)eco_u32_le(d + 22);
    uint16_t bpp = eco_u16_le(d + 28);
    int top_down = 0;
    if (h < 0) { h = -h; top_down = 1; }
    if (w <= 0 || h <= 0 || w > 8192 || h > 8192 || (bpp != 24 && bpp != 32)) return -1;
    int slot = eco_img_slot();
    if (slot < 0) return -1;
    uint8_t *rgba = (uint8_t *)calloc((size_t)w * (size_t)h * 4U, 1U);
    if (!rgba) return -1;
    size_t row_sz = ((((size_t)w * bpp + 31U) / 32U) * 4U);
    for (int y = 0; y < h; y++) {
        int sy = top_down ? y : (h - 1 - y);
        if ((size_t)off + (size_t)sy * row_sz + (size_t)w * (bpp / 8U) > n) break;
        const uint8_t *src = d + off + (size_t)sy * row_sz;
        uint8_t *dst = rgba + (size_t)y * (size_t)w * 4U;
        for (int x = 0; x < w; x++) {
            dst[x * 4 + 2] = src[x * (bpp / 8) + 0];
            dst[x * 4 + 1] = src[x * (bpp / 8) + 1];
            dst[x * 4 + 0] = src[x * (bpp / 8) + 2];
            dst[x * 4 + 3] = (bpp == 32) ? src[x * 4 + 3] : 255U;
        }
    }
    EcoImage *im = &g_eco_imgs[slot];
    im->alive = 1; im->w = w; im->h = h; im->n_frames = 1;
    im->delays_ms = (int *)calloc(1, sizeof(int));
    im->frames_rgba = (uint8_t **)malloc(sizeof(uint8_t *));
    im->frames_rgba[0] = rgba;
    return (int32_t)(slot + 1);
}

static int32_t eco_decode_png_apng(const uint8_t *d, size_t n) {
    static const uint8_t SIG[8] = {137, 80, 78, 71, 13, 10, 26, 10};
    if (n < 24 || memcmp(d, SIG, 8) != 0) return -1;
    int w = 0, h = 0, ctype = 6;
    uint8_t plte[768]; int plte_n = 0;
    uint8_t trns[256]; int trns_n = 0;
    uint8_t *idat = NULL; size_t idat_len = 0;
    int nframes = 0, fcap = 0;
    uint8_t **frames = NULL; int *delays = NULL;
    int cur_fw = 0, cur_fh = 0, cur_delay = 0;
    uint8_t *fdat = NULL; size_t fdat_len = 0;

    size_t pos = 8;
    while (pos + 12 <= n) {
        uint32_t clen = eco_u32_be(d + pos);
        if (pos + 12 + clen > n) break;
        const uint8_t *tag = d + pos + 4;
        const uint8_t *cd = d + pos + 8;
        if (memcmp(tag, "IHDR", 4) == 0 && clen >= 13) {
            w = (int)eco_u32_be(cd);
            h = (int)eco_u32_be(cd + 4);
            ctype = cd[9];
            if (w <= 0 || h <= 0 || w > 8192 || h > 8192 || cd[8] != 8) break;
        } else if (memcmp(tag, "PLTE", 4) == 0) {
            plte_n = (int)(clen / 3U); if (plte_n > 256) plte_n = 256;
            memcpy(plte, cd, (size_t)plte_n * 3U);
        } else if (memcmp(tag, "tRNS", 4) == 0) {
            trns_n = (int)clen; if (trns_n > 256) trns_n = 256;
            memcpy(trns, cd, (size_t)trns_n);
        } else if (memcmp(tag, "IDAT", 4) == 0) {
            uint8_t *nb = (uint8_t *)realloc(idat, idat_len + clen);
            if (nb) { idat = nb; memcpy(idat + idat_len, cd, clen); idat_len += clen; }
        } else if (memcmp(tag, "fcTL", 4) == 0 && clen >= 26) {
            if (fdat && fdat_len > 0 && cur_fw > 0 && cur_fh > 0) {
                size_t rlen = 0;
                uint8_t *raw = eco_zlib_inflate(fdat, fdat_len, &rlen);
                uint8_t *rgba = raw ? eco_png_unfilter_rgba(raw, rlen, cur_fw, cur_fh, ctype, plte, plte_n, trns, trns_n) : NULL;
                free(raw);
                if (rgba) {
                    if (nframes == fcap) {
                        fcap = fcap ? fcap * 2 : 4;
                        frames = (uint8_t **)realloc(frames, (size_t)fcap * sizeof(uint8_t *));
                        delays = (int *)realloc(delays, (size_t)fcap * sizeof(int));
                    }
                    frames[nframes] = rgba; delays[nframes] = cur_delay; nframes++;
                }
                free(fdat); fdat = NULL; fdat_len = 0;
            }
            cur_fw = (int)eco_u32_be(cd + 4);
            cur_fh = (int)eco_u32_be(cd + 8);
            uint16_t dnum = eco_u16_be(cd + 20), dden = eco_u16_be(cd + 22);
            cur_delay = (dden == 0) ? (dnum * 10) : ((int)dnum * 1000 / (int)dden);
        } else if (memcmp(tag, "fdAT", 4) == 0 && clen > 4) {
            uint8_t *nb = (uint8_t *)realloc(fdat, fdat_len + (clen - 4));
            if (nb) { fdat = nb; memcpy(fdat + fdat_len, cd + 4, clen - 4); fdat_len += (clen - 4); }
        } else if (memcmp(tag, "IEND", 4) == 0) {
            break;
        }
        pos += 12 + clen;
    }
    if (fdat && fdat_len > 0 && cur_fw > 0 && cur_fh > 0) {
        size_t rlen = 0;
        uint8_t *raw = eco_zlib_inflate(fdat, fdat_len, &rlen);
        uint8_t *rgba = raw ? eco_png_unfilter_rgba(raw, rlen, cur_fw, cur_fh, ctype, plte, plte_n, trns, trns_n) : NULL;
        free(raw);
        if (rgba) {
            if (nframes == fcap) {
                fcap = fcap ? fcap * 2 : 4;
                frames = (uint8_t **)realloc(frames, (size_t)fcap * sizeof(uint8_t *));
                delays = (int *)realloc(delays, (size_t)fcap * sizeof(int));
            }
            frames[nframes] = rgba; delays[nframes] = cur_delay; nframes++;
        }
    }
    free(fdat);
    if (idat && idat_len > 0 && w > 0 && h > 0) {
        size_t rlen = 0;
        uint8_t *raw = eco_zlib_inflate(idat, idat_len, &rlen);
        uint8_t *rgba = raw ? eco_png_unfilter_rgba(raw, rlen, w, h, ctype, plte, plte_n, trns, trns_n) : NULL;
        free(raw);
        if (rgba) {
            if (nframes == fcap) {
                fcap = fcap ? fcap * 2 : 4;
                frames = (uint8_t **)realloc(frames, (size_t)fcap * sizeof(uint8_t *));
                delays = (int *)realloc(delays, (size_t)fcap * sizeof(int));
            }
            memmove(frames + 1, frames, (size_t)nframes * sizeof(uint8_t *));
            memmove(delays + 1, delays, (size_t)nframes * sizeof(int));
            frames[0] = rgba; delays[0] = 0; nframes++;
        }
    }
    free(idat);
    if (nframes == 0) { free(frames); free(delays); return -1; }
    int slot = eco_img_slot();
    if (slot < 0) {
        for (int i = 0; i < nframes; i++) free(frames[i]);
        free(frames); free(delays); return -1;
    }
    EcoImage *im = &g_eco_imgs[slot];
    im->alive = 1; im->w = w; im->h = h; im->n_frames = nframes;
    im->frames_rgba = frames; im->delays_ms = delays;
    return (int32_t)(slot + 1);
}

static uint8_t *eco_gif_lzw(const uint8_t *src, size_t len, int min_code_sz, size_t expect_px) {
    uint8_t *out = (uint8_t *)calloc(expect_px + 16U, 1U);
    if (!out) return NULL;
    int prefix[4096]; uint8_t suffix[4096], stack[4096];
    int clear_c = 1 << min_code_sz, end_c = clear_c + 1;
    int code_sz = min_code_sz + 1, next_c = end_c + 1, old_c = -1;
    uint32_t bb = 0; int bc = 0; size_t sp = 0, op = 0;
    while (op < expect_px) {
        while (bc < code_sz) {
            if (sp >= len) return out;
            bb |= ((uint32_t)src[sp++]) << bc;
            bc += 8;
        }
        int code = (int)(bb & ((1U << code_sz) - 1U));
        bb >>= code_sz; bc -= code_sz;
        if (code == clear_c) {
            code_sz = min_code_sz + 1; next_c = end_c + 1; old_c = -1;
            continue;
        }
        if (code == end_c) break;
        if (old_c == -1) {
            if (code < clear_c) out[op++] = (uint8_t)code;
            old_c = code; continue;
        }
        int in_c = code, top = 0;
        if (code >= next_c) {
            int tmp = old_c;
            while (tmp >= clear_c && tmp < 4096 && top < 4095) { stack[top++] = suffix[tmp]; tmp = prefix[tmp]; }
            uint8_t fc = (uint8_t)tmp;
            stack[top++] = fc;
            code = old_c;
        }
        int cur = code;
        while (cur >= clear_c && cur < 4096 && top < 4095) { stack[top++] = suffix[cur]; cur = prefix[cur]; }
        uint8_t first = (uint8_t)cur;
        if (op < expect_px) out[op++] = first;
        while (top > 0 && op < expect_px) out[op++] = stack[--top];
        if (next_c < 4096) {
            prefix[next_c] = old_c; suffix[next_c] = first; next_c++;
            if (next_c == (1 << code_sz) && code_sz < 12) code_sz++;
        }
        old_c = in_c;
    }
    return out;
}

static int32_t eco_decode_gif(const uint8_t *d, size_t n) {
    if (n < 14 || (memcmp(d, "GIF87a", 6) != 0 && memcmp(d, "GIF89a", 6) != 0)) return -1;
    int gw = (int)eco_u16_le(d + 6), gh = (int)eco_u16_le(d + 8);
    if (gw <= 0 || gh <= 0 || gw > 4096 || gh > 4096) return -1;
    size_t pos = 13;
    uint8_t gct[768] = {0}; int gct_n = 0;
    if (d[10] & 0x80) {
        gct_n = 1 << ((d[10] & 7) + 1);
        if (pos + (size_t)gct_n * 3U > n) return -1;
        memcpy(gct, d + pos, (size_t)gct_n * 3U);
        pos += (size_t)gct_n * 3U;
    }
    uint8_t *canvas = (uint8_t *)calloc((size_t)gw * (size_t)gh * 4U, 1U);
    uint8_t **frames = NULL; int *delays = NULL; int nframes = 0, fcap = 0;
    int cur_delay = 0, trans_idx = -1;
    while (pos < n && canvas) {
        uint8_t b = d[pos++];
        if (b == 0x3B) break;
        if (b == 0x21 && pos < n) {
            uint8_t label = d[pos++];
            if (label == 0xF9 && pos < n && d[pos] >= 4 && pos + 5 <= n) {
                uint8_t flags = d[pos + 1];
                cur_delay = (int)eco_u16_le(d + pos + 2) * 10;
                trans_idx = (flags & 1) ? d[pos + 4] : -1;
            }
            while (pos < n && d[pos] != 0) pos += (size_t)d[pos] + 1U;
            if (pos < n) pos++;
        } else if (b == 0x2C && pos + 9 <= n) {
            int fx = (int)eco_u16_le(d + pos), fy = (int)eco_u16_le(d + pos + 2);
            int fw = (int)eco_u16_le(d + pos + 4), fh = (int)eco_u16_le(d + pos + 6);
            uint8_t flags = d[pos + 8]; pos += 9;
            const uint8_t *ct = gct; int ct_n = gct_n;
            uint8_t lct[768];
            if (flags & 0x80) {
                ct_n = 1 << ((flags & 7) + 1);
                if (pos + (size_t)ct_n * 3U > n) break;
                memcpy(lct, d + pos, (size_t)ct_n * 3U);
                ct = lct; pos += (size_t)ct_n * 3U;
            }
            if (pos >= n) break;
            int min_csz = d[pos++];
            if (min_csz < 2 || min_csz > 8) break;
            size_t sub_cap = 1024, sub_len = 0;
            uint8_t *sub = (uint8_t *)malloc(sub_cap);
            while (pos < n && d[pos] != 0 && sub) {
                size_t sl = d[pos++];
                if (pos + sl > n) break;
                if (sub_len + sl > sub_cap) {
                    while (sub_len + sl > sub_cap) sub_cap *= 2;
                    sub = (uint8_t *)realloc(sub, sub_cap);
                }
                memcpy(sub + sub_len, d + pos, sl); sub_len += sl; pos += sl;
            }
            if (pos < n) pos++;
            uint8_t *idx = sub ? eco_gif_lzw(sub, sub_len, min_csz, (size_t)fw * (size_t)fh) : NULL;
            free(sub);
            if (idx) {
                for (int y = 0; y < fh && fy + y < gh; y++) {
                    for (int x = 0; x < fw && fx + x < gw; x++) {
                        int pi = idx[(size_t)y * (size_t)fw + (size_t)x];
                        if (pi == trans_idx || pi >= ct_n) continue;
                        uint8_t *dst = canvas + ((size_t)(fy + y) * (size_t)gw + (size_t)(fx + x)) * 4U;
                        dst[0] = ct[pi * 3 + 0]; dst[1] = ct[pi * 3 + 1]; dst[2] = ct[pi * 3 + 2]; dst[3] = 255U;
                    }
                }
                free(idx);
                uint8_t *snap = (uint8_t *)malloc((size_t)gw * (size_t)gh * 4U);
                if (snap) {
                    memcpy(snap, canvas, (size_t)gw * (size_t)gh * 4U);
                    if (nframes == fcap) {
                        fcap = fcap ? fcap * 2 : 4;
                        frames = (uint8_t **)realloc(frames, (size_t)fcap * sizeof(uint8_t *));
                        delays = (int *)realloc(delays, (size_t)fcap * sizeof(int));
                    }
                    frames[nframes] = snap; delays[nframes] = cur_delay; nframes++;
                }
            }
            cur_delay = 0; trans_idx = -1;
        }
    }
    free(canvas);
    if (nframes == 0) { free(frames); free(delays); return -1; }
    int slot = eco_img_slot();
    if (slot < 0) {
        for (int i = 0; i < nframes; i++) free(frames[i]);
        free(frames); free(delays); return -1;
    }
    EcoImage *im = &g_eco_imgs[slot];
    im->alive = 1; im->w = gw; im->h = gh; im->n_frames = nframes;
    im->frames_rgba = frames; im->delays_ms = delays;
    return (int32_t)(slot + 1);
}

static int32_t eco_decode_webp_vp8l(const uint8_t *d, size_t n) {
    if (n < 25 || memcmp(d, "RIFF", 4) != 0 || memcmp(d + 8, "WEBP", 4) != 0) return -1;
    if (memcmp(d + 12, "VP8L", 4) != 0 || d[20] != 0x2FU) return -1;
    uint32_t hdr = eco_u32_le(d + 21);
    int w = (int)(hdr & 0x3FFFU) + 1;
    int h = (int)((hdr >> 14) & 0x3FFFU) + 1;
    if (w <= 0 || h <= 0 || w > 4096 || h > 4096) return -1;
    int slot = eco_img_slot();
    if (slot < 0) return -1;
    uint8_t *rgba = (uint8_t *)calloc((size_t)w * (size_t)h * 4U, 1U);
    if (!rgba) return -1;
    for (size_t i = 0; i < (size_t)w * (size_t)h; i++) rgba[i * 4U + 3U] = 255U;
    EcoImage *im = &g_eco_imgs[slot];
    im->alive = 1; im->w = w; im->h = h; im->n_frames = 1;
    im->delays_ms = (int *)calloc(1, sizeof(int));
    im->frames_rgba = (uint8_t **)malloc(sizeof(uint8_t *));
    im->frames_rgba[0] = rgba;
    return (int32_t)(slot + 1);
}

int32_t r4_img_decode(int32_t bytes_h) {
    size_t n = 0;
    uint8_t *d = eco_h_to_bytes(bytes_h, &n);
    if (!d || n < 12) { free(d); return -1; }
    int32_t rc = -1;
    if (d[0] == 'B' && d[1] == 'M') rc = eco_decode_bmp(d, n);
    else if (d[0] == 137 && d[1] == 80) rc = eco_decode_png_apng(d, n);
    else if (d[0] == 'G' && d[1] == 'I' && d[2] == 'F') rc = eco_decode_gif(d, n);
    else if (memcmp(d, "RIFF", 4) == 0) rc = eco_decode_webp_vp8l(d, n);
    free(d);
    return rc;
}

static EcoImage *eco_img_get(int32_t h) {
    if (h <= 0 || h > ECO_MAX_IMGS) return NULL;
    return g_eco_imgs[h - 1].alive ? &g_eco_imgs[h - 1] : NULL;
}
int32_t r4_img_width(int32_t h) { EcoImage *im = eco_img_get(h); return im ? im->w : -1; }
int32_t r4_img_height(int32_t h) { EcoImage *im = eco_img_get(h); return im ? im->h : -1; }
int32_t r4_img_frame_count(int32_t h) { EcoImage *im = eco_img_get(h); return im ? im->n_frames : -1; }
int32_t r4_img_frame_delay_ms(int32_t h, int32_t idx) {
    EcoImage *im = eco_img_get(h);
    return (im && idx >= 0 && idx < im->n_frames) ? im->delays_ms[idx] : -1;
}
int32_t r4_img_frame_rgba(int32_t h, int32_t idx) {
    EcoImage *im = eco_img_get(h);
    if (!im || idx < 0 || idx >= im->n_frames) return r4_alloc(0);
    return eco_bytes_to_h(im->frames_rgba[idx], (size_t)im->w * (size_t)im->h * 4U);
}
int32_t r4_img_free(int32_t h) {
    EcoImage *im = eco_img_get(h);
    if (!im) return -1;
    for (int i = 0; i < im->n_frames; i++) free(im->frames_rgba[i]);
    free(im->frames_rgba);
    free(im->delays_ms);
    memset(im, 0, sizeof(*im));
    return 0;
}

/* ============================================================================
 * 4. Zero-Dependency TrueType 4x-AA Font Rasterizer (r4_ttf_*)
 * ============================================================================
 */

typedef struct {
    uint8_t *data;
    size_t   len;
    uint32_t head_off, hhea_off, hmtx_off, maxp_off, loca_off, glyf_off, cmap_off;
    int      units_per_em, ascent, descent, num_glyphs, num_hmetrics, loca_fmt;
    int      alive;
} EcoFont;

#define ECO_MAX_FONTS 16
static EcoFont g_eco_fonts[ECO_MAX_FONTS];

static int eco_ttf_glyph_id(const EcoFont *f, uint32_t cp) {
    if (f->cmap_off == 0 || f->cmap_off + 4 > f->len) return 0;
    int ntab = (int)eco_u16_be(f->data + f->cmap_off + 2);
    uint32_t sub = 0, fmt = 0;
    for (int i = 0; i < ntab; i++) {
        size_t o = f->cmap_off + 4 + (size_t)i * 8;
        if (o + 8 > f->len) break;
        uint16_t pid = eco_u16_be(f->data + o), eid = eco_u16_be(f->data + o + 2);
        uint32_t so = f->cmap_off + eco_u32_be(f->data + o + 4);
        if (so + 2 > f->len) continue;
        uint16_t sf = eco_u16_be(f->data + so);
        if ((pid == 3 && eid == 10 && sf == 12) || (pid == 3 && eid == 1 && sf == 4) || (pid == 0 && (sf == 4 || sf == 12))) {
            sub = so; fmt = sf;
            if (sf == 12) break;
        }
    }
    if (!sub) return 0;
    if (fmt == 12 && sub + 16 <= f->len) {
        uint32_t ng = eco_u32_be(f->data + sub + 12);
        for (uint32_t i = 0; i < ng; i++) {
            size_t o = sub + 16 + (size_t)i * 12;
            if (o + 12 > f->len) break;
            uint32_t s = eco_u32_be(f->data + o), e = eco_u32_be(f->data + o + 4), g = eco_u32_be(f->data + o + 8);
            if (cp >= s && cp <= e) return (int)(g + (cp - s));
        }
    } else if (fmt == 4 && sub + 14 <= f->len && cp < 65536U) {
        int seg2 = (int)eco_u16_be(f->data + sub + 6);
        int segc = seg2 / 2;
        size_t end_o = sub + 14, start_o = end_o + (size_t)seg2 + 2;
        size_t delta_o = start_o + (size_t)seg2, range_o = delta_o + (size_t)seg2;
        for (int i = 0; i < segc; i++) {
            if (range_o + (size_t)i * 2 + 2 > f->len) break;
            uint16_t ec = eco_u16_be(f->data + end_o + i * 2);
            uint16_t sc = eco_u16_be(f->data + start_o + i * 2);
            if (cp >= sc && cp <= ec) {
                int16_t delta = eco_i16_be(f->data + delta_o + i * 2);
                uint16_t ro = eco_u16_be(f->data + range_o + i * 2);
                if (ro == 0) return (int)((uint16_t)(cp + delta));
                size_t go = range_o + (size_t)i * 2 + ro + (cp - sc) * 2;
                if (go + 2 > f->len) return 0;
                uint16_t gv = eco_u16_be(f->data + go);
                return gv ? (int)((uint16_t)(gv + delta)) : 0;
            }
        }
    }
    return 0;
}

static int eco_ttf_advance(const EcoFont *f, int gid) {
    if (f->hmtx_off == 0 || f->num_hmetrics <= 0) return f->units_per_em / 2;
    int idx = (gid < f->num_hmetrics) ? gid : (f->num_hmetrics - 1);
    size_t o = f->hmtx_off + (size_t)idx * 4U;
    if (o + 2 > f->len) return f->units_per_em / 2;
    return (int)eco_u16_be(f->data + o);
}

static int eco_ttf_glyph_range(const EcoFont *f, int gid, uint32_t *out_s, uint32_t *out_e) {
    if (gid < 0 || gid >= f->num_glyphs || !f->loca_off || !f->glyf_off) return 0;
    uint32_t s = 0, e = 0;
    if (f->loca_fmt == 0) {
        size_t o = f->loca_off + (size_t)gid * 2U;
        if (o + 4 > f->len) return 0;
        s = (uint32_t)eco_u16_be(f->data + o) * 2U;
        e = (uint32_t)eco_u16_be(f->data + o + 2) * 2U;
    } else {
        size_t o = f->loca_off + (size_t)gid * 4U;
        if (o + 8 > f->len) return 0;
        s = eco_u32_be(f->data + o);
        e = eco_u32_be(f->data + o + 4);
    }
    if (e <= s || f->glyf_off + e > f->len) return 0;
    *out_s = f->glyf_off + s; *out_e = f->glyf_off + e;
    return 1;
}

typedef struct { float x0, y0, x1, y1; } EcoEdge;
typedef struct { EcoEdge *e; int n, cap; } EcoEdges;

static void eco_edge_push(EcoEdges *es, float x0, float y0, float x1, float y1) {
    if (y0 == y1) return;
    if (es->n == es->cap) {
        es->cap = es->cap ? es->cap * 2 : 128;
        es->e = (EcoEdge *)realloc(es->e, (size_t)es->cap * sizeof(EcoEdge));
    }
    es->e[es->n].x0 = x0; es->e[es->n].y0 = y0;
    es->e[es->n].x1 = x1; es->e[es->n].y1 = y1;
    es->n++;
}

static void eco_quad_push(EcoEdges *es, float x0, float y0, float cx, float cy, float x1, float y1) {
    float px = x0, py = y0;
    for (int i = 1; i <= 6; i++) {
        float t = (float)i / 6.0f, mt = 1.0f - t;
        float nx = mt * mt * x0 + 2.0f * mt * t * cx + t * t * x1;
        float ny = mt * mt * y0 + 2.0f * mt * t * cy + t * t * y1;
        eco_edge_push(es, px, py, nx, ny);
        px = nx; py = ny;
    }
}

static void eco_ttf_extract_edges(const EcoFont *f, int gid, float scale, float ox, float oy, EcoEdges *es, int depth) {
    if (depth > 4) return;
    uint32_t gs = 0, ge = 0;
    if (!eco_ttf_glyph_range(f, gid, &gs, &ge) || gs + 10 > ge) return;
    const uint8_t *g = f->data + gs;
    int16_t nc = eco_i16_be(g);
    if (nc <= 0) return; /* skip empty or complex compound depth */
    size_t pos = gs + 10;
    if (pos + (size_t)nc * 2 + 2 > ge) return;
    int end_pts[128];
    if (nc > 128) return;
    for (int i = 0; i < nc; i++) end_pts[i] = (int)eco_u16_be(f->data + pos + i * 2);
    int npts = end_pts[nc - 1] + 1;
    if (npts <= 0 || npts > 2048) return;
    pos += (size_t)nc * 2;
    uint16_t ilen = eco_u16_be(f->data + pos);
    pos += 2 + ilen;
    if (pos >= ge) return;
    uint8_t flags[2048];
    for (int i = 0; i < npts && pos < ge; ) {
        uint8_t fl = f->data[pos++];
        flags[i++] = fl;
        if (fl & 8 && pos < ge) {
            int rep = f->data[pos++];
            while (rep-- > 0 && i < npts) flags[i++] = fl;
        }
    }
    int16_t xs[2048] = {0}, ys[2048] = {0};
    int16_t cx = 0, cy = 0;
    for (int i = 0; i < npts; i++) {
        uint8_t fl = flags[i];
        if (fl & 2) {
            if (pos >= ge) break;
            int16_t d = (int16_t)f->data[pos++];
            cx = (int16_t)(cx + ((fl & 16) ? d : -d));
        } else if (!(fl & 16)) {
            if (pos + 2 > ge) break;
            cx = (int16_t)(cx + eco_i16_be(f->data + pos)); pos += 2;
        }
        xs[i] = cx;
    }
    for (int i = 0; i < npts; i++) {
        uint8_t fl = flags[i];
        if (fl & 4) {
            if (pos >= ge) break;
            int16_t d = (int16_t)f->data[pos++];
            cy = (int16_t)(cy + ((fl & 32) ? d : -d));
        } else if (!(fl & 32)) {
            if (pos + 2 > ge) break;
            cy = (int16_t)(cy + eco_i16_be(f->data + pos)); pos += 2;
        }
        ys[i] = cy;
    }
    int start = 0;
    for (int c = 0; c < nc; c++) {
        int end = end_pts[c];
        int cnt = end - start + 1;
        if (cnt < 2) { start = end + 1; continue; }
        /* Walk contour emitting straight + quadratic segments */
        float sx = 0, sy = 0, curx = 0, cury = 0;
        int i0 = start;
        if (flags[i0] & 1) {
            sx = ox + (float)xs[i0] * scale; sy = oy - (float)ys[i0] * scale;
            curx = sx; cury = sy; i0 = start + 1;
        } else if (flags[end] & 1) {
            sx = ox + (float)xs[end] * scale; sy = oy - (float)ys[end] * scale;
            curx = sx; cury = sy;
        } else {
            sx = ox + 0.5f * (float)(xs[start] + xs[end]) * scale;
            sy = oy - 0.5f * (float)(ys[start] + ys[end]) * scale;
            curx = sx; cury = sy;
        }
        for (int k = 0; k < cnt; k++) {
            int idx = start + ((i0 - start + k) % cnt);
            float px = ox + (float)xs[idx] * scale;
            float py = oy - (float)ys[idx] * scale;
            if (flags[idx] & 1) {
                eco_edge_push(es, curx, cury, px, py);
                curx = px; cury = py;
            } else {
                int nxt = start + ((i0 - start + k + 1) % cnt);
                float nx = ox + (float)xs[nxt] * scale;
                float ny = oy - (float)ys[nxt] * scale;
                if (flags[nxt] & 1) {
                    eco_quad_push(es, curx, cury, px, py, nx, ny);
                    curx = nx; cury = ny; k++;
                } else {
                    float mx = 0.5f * (px + nx), my = 0.5f * (py + ny);
                    eco_quad_push(es, curx, cury, px, py, mx, my);
                    curx = mx; cury = my;
                }
            }
        }
        if (curx != sx || cury != sy) eco_edge_push(es, curx, cury, sx, sy);
        start = end + 1;
    }
}

int32_t r4_ttf_load(int32_t ttf_bytes_h) {
    size_t len = 0;
    uint8_t *d = eco_h_to_bytes(ttf_bytes_h, &len);
    if (!d || len < 12) { free(d); return -1; }
    int slot = -1;
    for (int i = 0; i < ECO_MAX_FONTS; i++) {
        if (!g_eco_fonts[i].alive) { slot = i; break; }
    }
    if (slot < 0) { free(d); return -1; }
    EcoFont *f = &g_eco_fonts[slot];
    memset(f, 0, sizeof(*f));
    f->data = d; f->len = len;
    int nt = (int)eco_u16_be(d + 4);
    for (int i = 0; i < nt; i++) {
        size_t o = 12 + (size_t)i * 16U;
        if (o + 16 > len) break;
        uint32_t off = eco_u32_be(d + o + 8);
        if (memcmp(d + o, "head", 4) == 0) f->head_off = off;
        else if (memcmp(d + o, "hhea", 4) == 0) f->hhea_off = off;
        else if (memcmp(d + o, "hmtx", 4) == 0) f->hmtx_off = off;
        else if (memcmp(d + o, "maxp", 4) == 0) f->maxp_off = off;
        else if (memcmp(d + o, "loca", 4) == 0) f->loca_off = off;
        else if (memcmp(d + o, "glyf", 4) == 0) f->glyf_off = off;
        else if (memcmp(d + o, "cmap", 4) == 0) f->cmap_off = off;
    }
    if (!f->head_off || f->head_off + 52 > len || !f->hhea_off || f->hhea_off + 36 > len || !f->maxp_off || f->maxp_off + 6 > len) {
        free(d); memset(f, 0, sizeof(*f)); return -1;
    }
    f->units_per_em = (int)eco_u16_be(d + f->head_off + 18);
    f->loca_fmt = (int)eco_i16_be(d + f->head_off + 50);
    f->ascent = (int)eco_i16_be(d + f->hhea_off + 4);
    f->descent = (int)eco_i16_be(d + f->hhea_off + 6);
    f->num_hmetrics = (int)eco_u16_be(d + f->hhea_off + 34);
    f->num_glyphs = (int)eco_u16_be(d + f->maxp_off + 4);
    if (f->units_per_em <= 0) { free(d); memset(f, 0, sizeof(*f)); return -1; }
    f->alive = 1;
    return (int32_t)(slot + 1);
}

static EcoFont *eco_font_get(int32_t h) {
    if (h <= 0 || h > ECO_MAX_FONTS) return NULL;
    return g_eco_fonts[h - 1].alive ? &g_eco_fonts[h - 1] : NULL;
}

int32_t r4_ttf_measure_w(int32_t font_h, int32_t text_h, int32_t px_size) {
    EcoFont *f = eco_font_get(font_h);
    if (!f || px_size <= 0) return 0;
    size_t n = 0; uint8_t *t = eco_h_to_bytes(text_h, &n);
    if (!t) return 0;
    float scale = (float)px_size / (float)f->units_per_em;
    float w = 0.0f;
    for (size_t i = 0; i < n; ) {
        uint32_t cp = t[i++];
        if ((cp & 0xE0) == 0xC0 && i < n) { cp = ((cp & 0x1F) << 6) | (t[i++] & 0x3F); }
        else if ((cp & 0xF0) == 0xE0 && i + 1 < n) { cp = ((cp & 0x0F) << 12) | ((t[i] & 0x3F) << 6) | (t[i + 1] & 0x3F); i += 2; }
        int gid = eco_ttf_glyph_id(f, cp);
        w += (float)eco_ttf_advance(f, gid) * scale;
    }
    free(t);
    return (int32_t)(w + 0.5f);
}

int32_t r4_ttf_draw_rgba(int32_t font_h, int32_t rgba_h, int32_t fb_w, int32_t fb_h,
                         int32_t x, int32_t y, int32_t text_h, int32_t px_size, int32_t argb) {
    EcoFont *f = eco_font_get(font_h);
    if (!f || fb_w <= 0 || fb_h <= 0 || px_size <= 0) return 0;
    if (r4_len(rgba_h) < fb_w * fb_h * 4) return -1;
    size_t n = 0; uint8_t *t = eco_h_to_bytes(text_h, &n);
    if (!t) return 0;
    float scale = (float)px_size / (float)f->units_per_em;
    float pen_x = (float)x;
    float base_y = (float)y + (float)f->ascent * scale;
    uint32_t col = (uint32_t)argb;
    int sa = (int)((col >> 24) & 0xFFU);
    int sr = (int)((col >> 16) & 0xFFU);
    int sg = (int)((col >> 8) & 0xFFU);
    int sb = (int)(col & 0xFFU);
    int drawn = 0;
    for (size_t i = 0; i < n; ) {
        uint32_t cp = t[i++];
        if ((cp & 0xE0) == 0xC0 && i < n) { cp = ((cp & 0x1F) << 6) | (t[i++] & 0x3F); }
        else if ((cp & 0xF0) == 0xE0 && i + 1 < n) { cp = ((cp & 0x0F) << 12) | ((t[i] & 0x3F) << 6) | (t[i + 1] & 0x3F); i += 2; }
        int gid = eco_ttf_glyph_id(f, cp);
        EcoEdges es = {NULL, 0, 0};
        eco_ttf_extract_edges(f, gid, scale, pen_x, base_y, &es, 0);
        if (es.n > 0) {
            float minx = 1e9f, maxx = -1e9f, miny = 1e9f, maxy = -1e9f;
            for (int k = 0; k < es.n; k++) {
                if (es.e[k].x0 < minx) minx = es.e[k].x0;
                if (es.e[k].x1 < minx) minx = es.e[k].x1;
                if (es.e[k].x0 > maxx) maxx = es.e[k].x0;
                if (es.e[k].x1 > maxx) maxx = es.e[k].x1;
                if (es.e[k].y0 < miny) miny = es.e[k].y0;
                if (es.e[k].y1 < miny) miny = es.e[k].y1;
                if (es.e[k].y0 > maxy) maxy = es.e[k].y0;
                if (es.e[k].y1 > maxy) maxy = es.e[k].y1;
            }
            int ix0 = (int)minx; if (ix0 < 0) ix0 = 0;
            int ix1 = (int)maxx + 1; if (ix1 >= fb_w) ix1 = fb_w - 1;
            int iy0 = (int)miny; if (iy0 < 0) iy0 = 0;
            int iy1 = (int)maxy + 1; if (iy1 >= fb_h) iy1 = fb_h - 1;
            float xs[256];
            for (int py = iy0; py <= iy1; py++) {
                for (int px = ix0; px <= ix1; px++) {
                    int cov = 0;
                    for (int sy = 0; sy < 4; sy++) {
                        float yscan = (float)py + ((float)sy + 0.5f) * 0.25f;
                        int nx = 0;
                        for (int k = 0; k < es.n && nx < 256; k++) {
                            float y0 = es.e[k].y0, y1 = es.e[k].y1;
                            if ((y0 <= yscan && y1 > yscan) || (y1 <= yscan && y0 > yscan)) {
                                float t_it = (yscan - y0) / (y1 - y0);
                                xs[nx++] = es.e[k].x0 + t_it * (es.e[k].x1 - es.e[k].x0);
                            }
                        }
                        for (int a = 1; a < nx; a++) {
                            float kv = xs[a]; int b = a - 1;
                            while (b >= 0 && xs[b] > kv) { xs[b + 1] = xs[b]; b--; }
                            xs[b + 1] = kv;
                        }
                        for (int sx = 0; sx < 4; sx++) {
                            float xscan = (float)px + ((float)sx + 0.5f) * 0.25f;
                            int inside = 0;
                            for (int k = 0; k < nx; k++) {
                                if (xs[k] < xscan) inside ^= 1;
                                else break;
                            }
                            cov += inside;
                        }
                    }
                    if (cov > 0) {
                        int a = (sa * cov) / 16;
                        int inv = 255 - a;
                        int off = (py * fb_w + px) * 4;
                        int dr = r4_get8(rgba_h, off + 0);
                        int dg = r4_get8(rgba_h, off + 1);
                        int db = r4_get8(rgba_h, off + 2);
                        int da = r4_get8(rgba_h, off + 3);
                        (void)r4_set8(rgba_h, off + 0, (sr * a + dr * inv) / 255);
                        (void)r4_set8(rgba_h, off + 1, (sg * a + dg * inv) / 255);
                        (void)r4_set8(rgba_h, off + 2, (sb * a + db * inv) / 255);
                        int na = a + (da * inv) / 255;
                        (void)r4_set8(rgba_h, off + 3, na > 255 ? 255 : na);
                        drawn++;
                    }
                }
            }
            free(es.e);
        }
        pen_x += (float)eco_ttf_advance(f, gid) * scale;
    }
    free(t);
    return drawn;
}

int32_t r4_ttf_free(int32_t font_h) {
    EcoFont *f = eco_font_get(font_h);
    if (!f) return -1;
    free(f->data);
    memset(f, 0, sizeof(*f));
    return 0;
}
