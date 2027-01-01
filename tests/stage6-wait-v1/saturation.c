/* Linux only. Force eight simultaneous name-service calls inside the real
 * resolver workers. The numeric control must never need a ninth worker. */
#define R6_NO_MAIN
#ifdef NUMERIC_REVIEW
#include "numeric-runtime.c"
#else
#include "connect.c"
#endif
#include <assert.h>
#ifdef NDEBUG
#error "resolver acceptance requires assertions"
#endif

static pthread_mutex_t gate = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t changed = PTHREAD_COND_INITIALIZER;
static int arrived, released;
static uint64_t host, lookup_host;
static int64_t port;

#ifdef NUMERIC_REVIEW
int __real_getaddrinfo(const char *, const char *, const struct addrinfo *, struct addrinfo **);
static int numeric_calls, action;
static uint64_t stop;
#endif

int __wrap_getaddrinfo(const char *name, const char *service,
                       const struct addrinfo *hints, struct addrinfo **answer) {
    (void)service;
    (void)hints;
    (void)answer;
#ifdef NUMERIC_REVIEW
    if (hints->ai_flags & AI_NUMERICHOST) {
        assert(hints->ai_flags & AI_NUMERICSERV);
        ++numeric_calls;
        int rc = __real_getaddrinfo(name, service, hints, answer);
        if (action == 1) net_budget.end = 1;
        if (action == 2) r6_atomic_store(stop, 1);
        return rc;
    }
    assert(!strcmp(name, "localhost"));
#else
    assert(!strcmp(name, "127.0.0.1"));
#endif
    pthread_mutex_lock(&gate);
    ++arrived;
    pthread_cond_broadcast(&changed);
    while (!released) pthread_cond_wait(&changed, &gate);
    pthread_mutex_unlock(&gate);
    return EAI_AGAIN;
}

static void *busy_lookup(void *arg) {
    (void)arg;
    assert(!r6_net_begin(5000, 0));
    assert(!r6_tcp_connect(lookup_host, port));
    assert(!r6_net_end());
    return NULL;
}

int main(void) {
    uint64_t before = r6_vheap_live_handles();
    host = io_bytes("127.0.0.1", 9);
    int listener = socket(AF_INET, SOCK_STREAM, 0);
    struct sockaddr_in addr = {0};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    assert(listener >= 0 && !bind(listener, (struct sockaddr *)&addr, sizeof addr));
    socklen_t len = sizeof addr;
    assert(!getsockname(listener, (struct sockaddr *)&addr, &len));
    port = ntohs(addr.sin_port);
    assert(!listen(listener, 4));
#ifdef NUMERIC_REVIEW
    lookup_host = io_bytes("localhost", 9);
#else
    lookup_host = host;
#endif
    pthread_t slots[8];
    for (int i = 0; i < 8; ++i)
        assert(!pthread_create(&slots[i], NULL, busy_lookup, NULL));
    pthread_mutex_lock(&gate);
    while (arrived < 8) pthread_cond_wait(&changed, &gate);
    pthread_mutex_unlock(&gate);
#ifdef NUMERIC_REVIEW
    assert(!r6_net_begin(3000, 0));
    assert(!r6_tcp_connect(lookup_host, port));
    assert(!net_resolve("127.1", port, SOCK_STREAM, AF_INET));
    assert(!net_resolve("127.0.0.1 ", port, SOCK_STREAM, AF_INET));
    assert(!net_resolve("127.0.0.1", -1, SOCK_STREAM, AF_INET));
    assert(!net_resolve("127.0.0.1", 65536, SOCK_STREAM, AF_INET));
    assert(!numeric_calls);
    assert(!net_resolve("127.0.0.1", port, SOCK_STREAM, AF_INET6));
    assert(!net_resolve("::1", port, SOCK_STREAM, AF_INET));
    struct addrinfo *a = net_resolve("::1", 0, SOCK_DGRAM, AF_INET6);
    assert(a && a->ai_family == AF_INET6 && a->ai_socktype == SOCK_DGRAM);
    freeaddrinfo(a);
    uint64_t stream = r6_tcp_connect(host, port);
    assert(stream && !r6_net_end() && numeric_calls == 4);
    int first = accept(listener, NULL, NULL);
    assert(first >= 0);
    close(first);
    assert(!r6_net_close(stream));
    stop = r6_atomic_new(0);
    for (action = 1; action <= 2; ++action) {
        assert(!r6_net_begin(3000, stop));
        assert(!r6_tcp_connect(host, port));
        assert(r6_net_end() == action);
    }
    assert(!r6_net_begin(3000, stop));
    assert(!r6_tcp_connect(host, port) && r6_net_end() == 2);
    assert(numeric_calls == 6);
    r6_atomic_free(stop);
    action = 0;
    r6_free(lookup_host);
#else
    /* The ninth scoped call fails with an unexpired budget. */
    assert(!r6_net_begin(3000, 0));
    assert(!r6_tcp_connect(host, port) && !r6_net_end());
#endif
    uint64_t bad = io_bytes("localhost", 9);
    assert(!r6_tcp_start_numeric_v1(bad, port));
    r6_free(bad);
    assert(!r6_tcp_start_numeric_v1(host, 0));
    uint64_t token = r6_tcp_start_numeric_v1(host, port);
    assert(token && r6_tcp_send(token, host) == -1);
    assert(r6_net_poll(token, 2, 500) == 2);
    assert(r6_tcp_finish_v1(token) == 1);
    assert(r6_tcp_finish_v1(token) == -1);
    int peer = accept(listener, NULL, NULL);
    assert(peer >= 0);
    assert(!r6_net_begin(1000, 0));
    assert(r6_tcp_send(token, host) == 9 && !r6_net_end());
    char bytes[9];
    assert(recv(peer, bytes, sizeof bytes, MSG_WAITALL) == 9 && !memcmp(bytes, "127.0.0.1", 9));
    assert(!r6_net_close(token) && r6_tcp_finish_v1(token) == -1);
    close(peer);
    /* A bound, non-listening endpoint gives a local refusal without a port race. */
    int refused = socket(AF_INET, SOCK_STREAM, 0);
    addr.sin_port = 0;
    assert(refused >= 0 && !bind(refused, (struct sockaddr *)&addr, sizeof addr));
    assert(!getsockname(refused, (struct sockaddr *)&addr, &len));
    token = r6_tcp_start_numeric_v1(host, ntohs(addr.sin_port));
    if (token) {
        assert(r6_net_poll(token, 2, 500) > 0);
        assert(r6_tcp_finish_v1(token) == -1);
        assert(r6_tcp_finish_v1(token) == -1 && r6_tcp_send(token, host) == -1);
        assert(!r6_net_close(token));
    }
    close(refused);
    token = r6_tcp_start_numeric_v1(host, port);
    assert(token && !r6_net_close(token) && r6_tcp_finish_v1(token) == -1);
    close(listener);
    pthread_mutex_lock(&gate);
    assert(arrived == 8);
    released = 1;
    pthread_cond_broadcast(&changed);
    pthread_mutex_unlock(&gate);
    for (int i = 0; i < 8; ++i) assert(!pthread_join(slots[i], NULL));
    r6_lock_acquire(&net_lock);
    assert(net_jobs == 0);
    r6_lock_release(&net_lock);
    r6_free(host);
    assert(r6_vheap_live_handles() == before);
#ifdef NUMERIC_REVIEW
    puts("PASS saturated 8 slots, hostname refused, scoped numeric success, families and stops");
#else
    puts("PASS saturated 8 resolver slots, ninth timed refusal, numeric connect and refusal");
#endif
    return 0;
}
