/* Linux-only deterministic resolver control. Link with -Wl,--wrap=getaddrinfo. */
#define R6_NO_MAIN
#include "../bootstrap/linux/x64/stage6/runtime-stage6-vheap.c"
#include <assert.h>

static r6_atomic_i64_t release_jobs;

int __wrap_getaddrinfo(const char *host, const char *service, const struct addrinfo *hints,
                       struct addrinfo **answer) {
    assert(!strcmp(host, "localhost") && !strcmp(service, "0"));
    assert(hints->ai_socktype == SOCK_STREAM);
    while (!r6_atomic_load_i64(&release_jobs)) r6_sleep_ms(1);
    *answer = NULL;
    return EAI_FAIL;
}

static unsigned active(void) {
    r6_lock_acquire(&net_lock);
    unsigned n = net_jobs;
    r6_lock_release(&net_lock);
    return n;
}

int main(void) {
    r6_atomic_init_i64(&release_jobs, 0);
    uint64_t host = io_bytes("localhost", 9);
    for (unsigned i = 1; i <= 8; ++i) {
        assert(!r6_net_begin(30, 0));
        assert(!r6_dns_lookup(host) && r6_net_end() == 1);
        assert(active() == i);
    }
    assert(!r6_net_begin(1000, 0));
    assert(!r6_dns_lookup(host) && r6_net_end() == 0 && active() == 8);
    r6_free(host);
    r6_atomic_store_i64(&release_jobs, 1);
    for (int i = 0; i < 1000 && active(); ++i) r6_sleep_ms(1);
    assert(!active());
    puts("Bounded resolver timeout, saturation, late cleanup OK");
    return 0;
}
