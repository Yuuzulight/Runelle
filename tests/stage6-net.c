#define R6_NO_MAIN
#include "../bootstrap/linux/x64/stage6/runtime-stage6-vheap.c"
#include <assert.h>

static void net_check_data(uint64_t h, const char *data, size_t size) {
    assert(h && r6_len(h) == size);
    for (size_t i=0; i<size; ++i) assert(r6_get8(h,i) == (unsigned char)data[i]);
    r6_free(h);
}

static void check_scope(uint64_t host, uint64_t payload) {
    uint64_t stop = r6_atomic_new(0);
    assert(r6_net_begin(0, 0) == -1 && r6_net_begin(86400001, 0) == -1);
    assert(r6_net_begin(100, payload) == -1 && r6_net_end() == -1);
    assert(!r6_net_begin(3000, stop) && r6_net_begin(10, 0) == -1);
    uint64_t server = r6_tcp_listen(host, 0), udp = r6_udp_bind(host, 0);
    uint64_t client = r6_tcp_connect(host, r6_net_port(server));
    uint64_t peer = r6_tcp_accept(server);
    assert(server && udp && client && peer);
    assert(!r6_net_poll(peer, 1, 1) && !r6_net_end());
    assert(!r6_net_begin(40, 0));
    assert(!r6_tcp_recv(peer, 1) && r6_net_end() == 1);
    assert(!r6_net_begin(40, 0));
    assert(!r6_tcp_accept(server) && r6_net_end() == 1);
    assert(!r6_net_begin(40, 0));
    assert(!r6_udp_recv(udp, 1) && r6_net_end() == 1);
    assert(!r6_net_begin(40, 0));
    assert(r6_net_poll(peer, 1, 5000) == -1 && r6_net_end() == 1);
    assert(!r6_net_begin(5000, stop));
    r6_atomic_store(stop, 1);
    assert(!r6_dns_lookup(host) && !r6_tcp_connect(host, r6_net_port(server)));
    r6_atomic_store(stop, 0);
    assert(r6_tcp_send(client, payload) == -1 && r6_net_end() == 2);
    assert(!r6_net_poll(peer, 1, 0));
    r6_atomic_store(stop, 1);
    assert(!r6_net_begin(5000, stop));
    r6_atomic_store(stop, 0);
    assert(r6_net_end() == 2);
    assert(!r6_net_begin(5000, stop));
    assert(!r6_atomic_free(stop));
    assert(r6_udp_send(udp, host, r6_net_port(udp), payload) == -1);
    assert(!r6_net_close(udp) && r6_net_end() == 2);
    assert(r6_net_begin(20, stop) == -1);
    assert(r6_tcp_send(client, payload) == 3);
    net_check_data(r6_tcp_recv(peer, 3), "a\0b", 3);
    assert(!r6_net_close(client) && !r6_net_close(peer) && !r6_net_close(server));
}

int main(void) {
    uint64_t host = io_bytes("127.0.0.1",9), payload = io_bytes("a\0b",3);
    check_scope(host, payload);
    uint64_t bad = io_bytes("a\0b",3), empty = r6_alloc(0);
    assert(!r6_dns_lookup(bad) && !r6_dns_lookup(empty));
    net_check_data(r6_dns_lookup(host), "127.0.0.1", 9);
    uint64_t local = io_bytes("localhost",9), ip = r6_dns_lookup(local);
    assert(ip && r6_len(ip) > 0);
    r6_free(ip);
    r6_free(local);
    assert(!r6_tcp_listen(host,-1) && !r6_udp_bind(host,65536));
    assert(!r6_tcp_connect(host,0));
    uint64_t server = r6_tcp_listen(host,0);
    assert(server && r6_net_port(server) > 0);
    assert(r6_net_poll(server,1,0) == 0);
    assert(r6_net_poll(server,0,1) == -1 && r6_net_poll(server,1,-1) == -1);
    assert(r6_tcp_send(server,payload) == -1);
    uint64_t client = r6_tcp_connect(host,r6_net_port(server));
    assert(client && r6_net_poll(server,1,1000) == 1);
    uint64_t remote = r6_tcp_accept(server);
    uint64_t large = r6_alloc(1048577);
    assert(r6_tcp_send(client,large)==-1 && r6_net_poll(remote,1,0)==0);
    r6_free(large);
    assert(remote && r6_net_poll(client,2,1000) == 2);
    assert(!r6_tcp_recv(remote,-1) && !r6_tcp_recv(remote,16777217));
    assert(r6_tcp_send(client,payload) == 3);
    for (int i=0; i<3; ++i) {
        assert(r6_net_poll(remote,1,1000) == 1);
        net_check_data(r6_tcp_recv(remote,1), &"a\0b"[i], 1);
    }
    R6Net *pin = net_pin(client,NET_STREAM);
    assert(pin && r6_net_close(client) == -1);
    net_unpin(pin);
    assert(r6_net_close(client) == 0 && r6_net_close(client) == -1);
    assert(r6_net_poll(remote,1,1000) > 0);
    net_check_data(r6_tcp_recv(remote,16), "", 0);
    assert(r6_net_close(remote) == 0 && r6_net_close(server) == 0);

    uint64_t a = r6_udp_bind(host,0), b = r6_udp_bind(host,0);
    assert(a && b && a != server && b != client);
    assert(r6_net_port(server) == -1 && r6_net_close(client) == -1);
    assert(r6_net_close(host) == -1 && !r6_tcp_accept(a));
    assert(!r6_udp_peer_host(b) && r6_udp_peer_port(b) == -1);
    assert(r6_udp_send(a,host,0,payload) == -1);
    assert(r6_udp_send(a,host,r6_net_port(b),payload) == 3);
    assert(r6_net_poll(b,1,1000) == 1);
    net_check_data(r6_udp_recv(b,3), "a\0b", 3);
    assert(r6_udp_peer_port(b) == r6_net_port(a));
    net_check_data(r6_udp_peer_host(b), "127.0.0.1", 9);
    assert(r6_udp_send(a,host,r6_net_port(b),payload) == 3);
    assert(r6_net_poll(b,1,1000) == 1 && !r6_udp_recv(b,2));
    assert(!r6_udp_peer_host(b) && r6_udp_peer_port(b) == -1);
    assert(r6_udp_send(b,host,r6_net_port(a),empty) == 0);
    assert(r6_net_poll(a,1,1000) == 1);
    net_check_data(r6_udp_recv(a,1),"",0);
    assert(!r6_net_close(a) && !r6_net_close(b));
    uint64_t v6 = io_bytes("::1",3);
    a = r6_udp_bind(v6,0);
    if (a) {
        assert(r6_udp_send(a,v6,r6_net_port(a),payload) == 3);
        assert(r6_net_poll(a,1,1000) == 1);
        net_check_data(r6_udp_recv(a,3),"a\0b",3);
        assert(!r6_net_close(a));
        puts("IPv6 loopback OK");
    } else puts("IPv6 loopback unavailable");
    r6_free(v6);
    r6_free(bad);
    r6_free(payload);
    r6_free(empty);
    r6_free(host);
    puts("Stage-6 TCP UDP DNS poll loopback OK");
    return 0;
}
