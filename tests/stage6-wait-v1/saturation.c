/* Linux only. Force eight simultaneous name-service calls inside the real
 * resolver workers. The numeric control must never need a ninth worker. */
#define R6_NO_MAIN
#include "connect.c"
#include <assert.h>
#ifdef NDEBUG
#error "resolver acceptance requires assertions"
#endif

static pthread_mutex_t gate = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t changed = PTHREAD_COND_INITIALIZER;
static int arrived, released;
static uint64_t host;
static int64_t port;

int __wrap_getaddrinfo(const char *name, const char *service,
                       const struct addrinfo *hints, struct addrinfo **answer) {
    (void)service;
    (void)hints;
    (void)answer;
    assert(!strcmp(name, "127.0.0.1"));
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
    assert(!r6_tcp_connect(host, port));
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
    pthread_t slots[8];
    for (int i = 0; i < 8; ++i)
        assert(!pthread_create(&slots[i], NULL, busy_lookup, NULL));
    pthread_mutex_lock(&gate);
    while (arrived < 8) pthread_cond_wait(&changed, &gate);
    pthread_mutex_unlock(&gate);
    /* The ninth scoped call fails with an unexpired budget. */
    assert(!r6_net_begin(3000, 0));
    assert(!r6_tcp_connect(host, port) && !r6_net_end());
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
    puts("PASS saturated 8 resolver slots, ninth timed refusal, numeric connect and refusal");
    return 0;
}
