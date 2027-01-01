/* Private to the Linux fixture. The only issuer binds ephemeral loopback. */
enum { LOCAL_FRESH = 8, LOCAL_FRAME = 9 };

uint64_t r6_open_udp_local_v2(void) {
    if (net_budget.end) return 0;
    int fd = socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
    if (fd < 0) return 0;
    struct sockaddr_in addr = {0};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    if (bind(fd, (struct sockaddr *)&addr, sizeof addr)) {
        net_close_fd(fd);
        return 0;
    }
    return net_install(fd, LOCAL_FRESH, AF_INET);
}

uint64_t r6_net_rekey_exclusive_v2(uint64_t old) {
    R6Net *s = &net_pool[old % NET_CAP];
    uint64_t next = 0;
    r6_lock_acquire(&net_lock);
    if (s->kind == LOCAL_FRESH && s->token == old && !s->active &&
        (old >> 40) < 0x7fffff) {
        next = old + (UINT64_C(1) << 40);
        s->token = next;
        s->kind = LOCAL_FRAME;
    }
    r6_lock_release(&net_lock);
    return next;
}

/* Only compiler-generated refusal cleanup or the terminal frame calls this.
 * Retire before OS close. Never retry, even on EINTR. */
int64_t r6_net_drop_owned_v2(uint64_t h) {
    R6Net *s = &net_pool[h % NET_CAP];
    r6_lock_acquire(&net_lock);
    if (s->token != h || s->active ||
        (s->kind != LOCAL_FRAME && s->kind != LOCAL_FRESH)) {
        r6_lock_release(&net_lock);
        abort();
    }
    int fd = s->fd;
    s->kind = 0;
    s->fd = NET_INVALID;
    r6_lock_release(&net_lock);
    return net_close_fd(fd) == 0 ? 0 : -4;
}
