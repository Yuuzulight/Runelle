#include "../../bootstrap/linux/x64/stage6/runtime-stage6-vheap.c"

/* Review ABI v1. One exclusive, fixed vheap buffer of 64 triples
 * (socket token, interest, returned bits). No registration survives return.
 * A zero absolute limit probes once. Positive limits permit at most one
 * short wait so a cancellation or helper publication gets another turn. */
int64_t r6_net_wait_v1(uint64_t rows, int64_t count, int64_t limit_ns, uint64_t cancel) {
    enum { CAP = 64 };
#ifdef _WIN32
    WSAPOLLFD fds[CAP];
#else
    struct pollfd fds[CAP];
#endif
    R6Net *held[CAP];
    unsigned char seen[NET_CAP] = {0};
    int pinned = 0, result = -3;
    if (count < 1 || count > CAP || !rows || r6_len(rows) != CAP * 24) return -3;
    for (int i = 0; i < count; ++i) r6_set64(rows, 3*i+2, 0);
    if (limit_ns < 0 || !cancel || net_budget.end) return -3;
    int stopped = net_cancelled(cancel);
    if (stopped) return stopped > 0 ? -1 : -3;
    for (int i = 0; i < count; ++i) {
        uint64_t token = (uint64_t)r6_get64(rows, 3*i);
        int64_t mask = r6_get64(rows, 3*i+1);
        if (mask < 1 || mask > 3) goto release;
        R6Net *s = net_pin(token, 0);
        if (!s) goto release;
        held[pinned++] = s;
        if (seen[token % NET_CAP]) goto release;
        seen[token % NET_CAP] = 1;
        fds[i].fd = s->fd;
        fds[i].events = (short)(((mask & 1) ? POLLIN : 0) | ((mask & 2) ? POLLOUT : 0));
        fds[i].revents = 0;
    }
    stopped = net_cancelled(cancel);
    if (stopped) { result = stopped > 0 ? -1 : -3; goto release; }
    uint64_t now = r6_clock_ns();
    if (!now) goto release;
    if (limit_ns && now >= (uint64_t)limit_ns) { result = 0; goto release; }
    uint64_t left = limit_ns ? (uint64_t)limit_ns - now : 0;
    int ms = left > 5000000 ? 5 : (int)((left + 999999) / 1000000);
#ifdef _WIN32
    int rc = WSAPoll(fds, (ULONG)count, ms);
    if (rc < 0 && WSAGetLastError() == WSAEINTR) rc = 0;
#else
    int rc = poll(fds, (nfds_t)count, ms);
    if (rc < 0 && errno == EINTR) rc = 0;
#endif
    stopped = net_cancelled(cancel);
    if (stopped) { result = stopped > 0 ? -1 : -3; goto release; }
    now = r6_clock_ns();
    if (!now || rc < 0) goto release;
    if (!rc || (limit_ns && now >= (uint64_t)limit_ns)) { result = 0; goto release; }
    for (int i = 0; i < count; ++i) if (fds[i].revents & POLLNVAL) goto release;
    result = 0;
    for (int i = 0; i < count; ++i) {
        short bits = fds[i].revents;
        int ready = ((bits & POLLIN) ? 1 : 0) | ((bits & POLLOUT) ? 2 : 0)
                  | ((bits & POLLHUP) ? 4 : 0) | ((bits & POLLERR) ? 8 : 0);
        if (ready) {
            r6_set64(rows, 3*i+2, ready);
            ++result;
        }
    }
release:
    while (pinned) net_unpin(held[--pinned]);
    return result;
}
