// Linux x64, linked only to the pinned benchmark objects. No timings.
#define _POSIX_C_SOURCE 200809L
#include <errno.h>
#include <netdb.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <time.h>
#include <unistd.h>

extern void *__real_calloc(size_t, size_t);
extern void __real_free(void *);
extern int __real_pthread_attr_init(pthread_attr_t *);
extern int __real_connect(int, const struct sockaddr *, socklen_t);
extern uint64_t __real_r6_tcp_connect(uint64_t, int64_t);
extern int __real_getaddrinfo(const char *, const char *, const struct addrinfo *, struct addrinfo **);

static _Thread_local struct {
    int active, allocated, released, starts, connects;
    void *query;
} trace;

void *__wrap_calloc(size_t count, size_t bytes) {
    void *p = __real_calloc(count, bytes);
    // The pinned runtime object's net_resolve calls calloc(1,0x148).
    if (trace.active && count == 1 && bytes == 0x148 && p) {
        trace.allocated++;
        trace.query = p;
    }
    return p;
}

void __wrap_free(void *p) {
    if (trace.active && p && p == trace.query) {
        trace.released++;
        trace.query = NULL;
    }
    __real_free(p);
}

int __wrap_pthread_attr_init(pthread_attr_t *attr) {
    if (trace.active) trace.starts++;
    return __real_pthread_attr_init(attr);
}

int __wrap_connect(int fd, const struct sockaddr *addr, socklen_t n) {
    if (trace.active) trace.connects++;
    return __real_connect(fd, addr, n);
}

int __wrap_getaddrinfo(const char *host, const char *service,
                       const struct addrinfo *hints, struct addrinfo **out) {
#ifdef HOLD
    // Only in the separate positive and negative controls. Keep the true
    // resolution, extending worker lifetime without changing its answer.
    struct timespec pause = {0, 50000000};
    nanosleep(&pause, NULL);
#endif
    return __real_getaddrinfo(host, service, hints, out);
}

uint64_t __wrap_r6_tcp_connect(uint64_t host, int64_t port) {
    // One dial per client thread. Report before the original geis executes.
    trace.active = 1;
    uint64_t sock = __real_r6_tcp_connect(host, port);
    trace.active = 0;
    if (!sock) {
        int saved = errno;
        char line[96];
        int len = snprintf(line, sizeof line, "null %d %d %d %d\n", trace.allocated,
                           trace.released, trace.starts, trace.connects);
        if (len > 0 && len < (int)sizeof line) (void)write(STDERR_FILENO, line, (size_t)len);
        errno = saved;
    }
    return sock;
}
