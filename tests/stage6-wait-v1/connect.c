/* Optional private companion to wait v1. No resolver, inherited TLS budget
 * or blocking connect. The caller owns every nonzero token through cleanup. */
#include "runtime.c"
#ifndef _WIN32
#include <arpa/inet.h>
#endif

enum { DIAL_PENDING = 4, DIAL_CHECKING, DIAL_FAILED };

uint64_t r6_tcp_start_numeric_v1(uint64_t host, int64_t port) {
    if (net_budget.end || port < 1 || port > 65535 || !host ||
        r6_len(host) > 45 || !net_ready()) return 0;
    char *name = io_string(host);
    if (!name) return 0;
    struct sockaddr_in v4 = {0};
    struct sockaddr_in6 v6 = {0};
    struct sockaddr *addr = NULL;
    net_len_t len;
    int family;
    if (inet_pton(AF_INET, name, &v4.sin_addr) == 1) {
        family = v4.sin_family = AF_INET;
        v4.sin_port = htons((uint16_t)port);
        addr = (struct sockaddr *)&v4;
        len = sizeof v4;
    } else if (inet_pton(AF_INET6, name, &v6.sin6_addr) == 1) {
        family = v6.sin6_family = AF_INET6;
        v6.sin6_port = htons((uint16_t)port);
        addr = (struct sockaddr *)&v6;
        len = sizeof v6;
    } else {
        free(name);
        return 0;
    }
    free(name);
#ifdef _WIN32
    r6_socket_t fd = WSASocketW(family, SOCK_STREAM, IPPROTO_TCP, NULL, 0,
                                WSA_FLAG_OVERLAPPED | WSA_FLAG_NO_HANDLE_INHERIT);
#elif defined(SOCK_CLOEXEC)
    r6_socket_t fd = socket(family, SOCK_STREAM | SOCK_CLOEXEC, IPPROTO_TCP);
#else
    r6_socket_t fd = socket(family, SOCK_STREAM, IPPROTO_TCP);
#endif
    fd = net_prepare(fd);
    if (fd == NET_INVALID) return 0;
    if (connect(fd, addr, len)) {
#ifdef _WIN32
        int pending = WSAGetLastError() == WSAEWOULDBLOCK;
#else
        int pending = errno == EINPROGRESS;
#endif
        if (!pending) {
            net_close_fd(fd);
            return 0;
        }
    }
    return net_install(fd, DIAL_PENDING, family);
}

/* A single finisher consumes SO_ERROR. Never promote on an ambiguous wake.
 * 1 connected, 0 still pending, -1 failed or invalid. Caller always closes. */
int64_t r6_tcp_finish_v1(uint64_t token) {
    if (net_budget.end) return -1;
    R6Net *s = &net_pool[token % NET_CAP];
    r6_lock_acquire(&net_lock);
    if (s->token != token || s->kind != DIAL_PENDING || s->active) {
        r6_lock_release(&net_lock);
        return -1;
    }
    s->kind = DIAL_CHECKING;
    ++s->active;
    r6_lock_release(&net_lock);

    int events = net_wait(s->fd, 2, 0);
    int result = events == 0 ? 0 : -1;
    int error = 0;
    net_len_t size = sizeof error;
    struct sockaddr_storage peer;
    net_len_t length = sizeof peer;
    if (events > 0 && (events & 2) && !(events & (4 | 8)) &&
        !getsockopt(s->fd, SOL_SOCKET, SO_ERROR, (char *)&error, &size) && !error &&
        !getpeername(s->fd, (struct sockaddr *)&peer, &length))
        result = 1;
    r6_lock_acquire(&net_lock);
    s->kind = result > 0 ? NET_STREAM : result == 0 ? DIAL_PENDING : DIAL_FAILED;
    --s->active;
    r6_lock_release(&net_lock);
    return result;
}
