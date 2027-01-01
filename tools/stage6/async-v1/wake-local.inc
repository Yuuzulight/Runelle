/* One private connected loopback datagram socket per helper-using scope.
 * A byte is only a hint. Completion is always read from frame atomics and
 * a lost hint costs at most the existing bounded recheck. No peer data,
 * addresses or task references cross this socket. */
enum { WAKE_LOCAL = 7 };

uint64_t r6_wake_new_v1(void) {
    if (!net_ready()) return 0;
#ifdef _WIN32
    r6_socket_t fd = WSASocketW(AF_INET, SOCK_DGRAM, IPPROTO_UDP, NULL, 0,
                               WSA_FLAG_OVERLAPPED | WSA_FLAG_NO_HANDLE_INHERIT);
#else
    r6_socket_t fd = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
#endif
    fd = net_prepare(fd);
    if (fd == NET_INVALID) return 0;
    struct sockaddr_in addr = {0};
    net_len_t len = sizeof addr;
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    if (bind(fd, (struct sockaddr *)&addr, len) ||
        getsockname(fd, (struct sockaddr *)&addr, &len) ||
        len != sizeof addr || addr.sin_family != AF_INET || !addr.sin_port ||
        addr.sin_addr.s_addr != htonl(INADDR_LOOPBACK) ||
        connect(fd, (struct sockaddr *)&addr, len)) {
        net_close_fd(fd);
        return 0;
    }
    return net_install(fd, WAKE_LOCAL, AF_INET);
}

int64_t r6_wake_signal_v1(uint64_t token) {
    R6Net *s = net_pin(token, WAKE_LOCAL);
    if (!s) return -1;
    /* Nonblocking, best effort. Even ENOBUFS cannot undo publication. */
    (void)send(s->fd, "w", 1, 0);
    net_unpin(s);
    return 0;
}

int64_t r6_wake_drain_v1(uint64_t token) {
    R6Net *s = net_pin(token, WAKE_LOCAL);
    if (!s) return -1;
    char byte;
    for (int n = 0; n < 64; ++n)
        if (recv(s->fd, &byte, 1, 0) != 1) break;
    net_unpin(s);
    return 0;
}
