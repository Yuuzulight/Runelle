/* A notification only hints that atomics should be rechecked. No frame
 * references cross this descriptor. Zero selects the bounded sleep fallback. */
#ifdef __linux__
#include <sys/eventfd.h>
enum { WAKE_COUNTER = 7 };
#endif

uint64_t r6_wake_new_v1(void) {
#ifdef __linux__
    int fd = eventfd(0, EFD_CLOEXEC | EFD_NONBLOCK);
    return net_install(fd, WAKE_COUNTER, AF_UNSPEC);
#else
    return 0;
#endif
}

int64_t r6_wake_signal_v1(uint64_t token) {
#ifdef __linux__
    R6Net *s = net_pin(token, WAKE_COUNTER);
    if (!s) return -1;
    uint64_t one = 1;
    ssize_t n;
    do { n = write(s->fd, &one, sizeof one); } while (n < 0 && errno == EINTR);
    int ok = n == (ssize_t)sizeof one || (n < 0 && errno == EAGAIN);
    net_unpin(s);
    return ok ? 0 : -1;
#else
    (void)token;
    return -1;
#endif
}

int64_t r6_wake_drain_v1(uint64_t token) {
#ifdef __linux__
    R6Net *s = net_pin(token, WAKE_COUNTER);
    if (!s) return -1;
    uint64_t value;
    ssize_t n;
    do { n = read(s->fd, &value, sizeof value); } while (n < 0 && errno == EINTR);
    int ok = n == (ssize_t)sizeof value || (n < 0 && errno == EAGAIN);
    net_unpin(s);
    return ok ? 0 : -1;
#else
    (void)token;
    return -1;
#endif
}
