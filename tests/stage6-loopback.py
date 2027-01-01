"""Compile the Runelle client with a supplied native Stage 6 compiler. Loopback only."""
import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
import os
from pathlib import Path
import socket
import ssl
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
OK = b'HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK'
GUID = b'258EAFA5-E914-47DA-95CA-C5AB0DC85B11'


def build(tmp, compiler):
    def run(*args):
        subprocess.run(args, cwd=tmp, check=True, timeout=60)

    imports = []
    objects = []
    for name in ('ws', 'crypto'):
        src = ROOT / 'stdlib/stage6' / (name + '.runelle')
        run(compiler, src, '--lib', '--emit-rmi', name+'.rmi', '-o', name+'.o')
        imports.extend(['--import-rmi', name+'.rmi'])
        objects.append(name+'.o')
    run(compiler, ROOT / 'examples/stage6/loopback.runelle', *imports, '-o', 'client.o')
    runtime = ROOT / 'bootstrap/linux/x64/stage6/runtime-stage6-vheap.c'
    run('cc', '-std=c11', '-O2', '-no-pie', '-DR6_OPENSSL', 'client.o', *objects,
        runtime, '-lssl', '-lcrypto', '-pthread', '-ldl', '-o', 'client')


def certificate(tmp):
    def openssl(*args):
        subprocess.run(['openssl', *args], cwd=tmp, check=True, timeout=15,
                       stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)

    key = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-days', '1']
    openssl('req', '-x509', *key, '-subj', '/CN=Local test CA', '-addext',
            'basicConstraints=critical,CA:TRUE', '-keyout', 'ca.key', '-out', 'ca.pem')
    openssl('req', '-new', *key, '-subj', '/CN=loopback', '-keyout', 'leaf.key', '-out', 'leaf.csr')
    (tmp/'extensions').write_text('basicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n'
                                  'subjectAltName=IP:127.0.0.1\n')
    openssl('x509', '-req', '-in', 'leaf.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key',
            '-CAcreateserial', '-days', '1', '-extfile', 'extensions', '-out', 'leaf.pem')
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(tmp/'leaf.pem', tmp/'leaf.key')
    return context


def exact(conn, n):
    buf = b''
    while len(buf) < n:
        block = conn.recv(n-len(buf))
        assert block, 'premature end'
        buf += block
    return buf


def frame(conn, opcode, payload):
    assert exact(conn, 2) == bytes([128 | opcode, 128 | len(payload)])
    mask = exact(conn, 4)
    data = exact(conn, len(payload))
    assert bytes(b ^ mask[i % 4] for i, b in enumerate(data)) == payload


def serve(listener, context, mode, case):
    with listener.accept()[0] as raw:
        raw.settimeout(4)
        conn = raw
        if mode == 's':
            try:
                conn = context.wrap_socket(raw, server_side=True)
            except ssl.SSLError:
                if case == 'untrusted':
                    return
                raise
            assert case != 'untrusted'
        with conn:
            port = str(listener.getsockname()[1]).encode()
            start = b'GET / HTTP/1.1\r\nHost: 127.0.0.1:' + port + b'\r\n'
            assert exact(conn, len(start)) == start
            if mode != 'w':
                fields = b'Connection: close\r\n\r\n'
                assert exact(conn, len(fields)) == fields
                reply = {'extra': OK+b'!', 'short': OK[:-1], 'bad-length': OK.replace(
                    b'Length: 2', b'Length: 3')}.get(case, OK)
                conn.sendall(reply[:17])
                conn.sendall(reply[17:])
                if mode == 's' and case == 'ok':
                    conn.unwrap().close()
                return
            fields = (b'Upgrade: websocket\r\nConnection: Upgrade\r\n'
                      b'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ')
            assert exact(conn, len(fields)) == fields
            key = exact(conn, 24)
            assert len(base64.b64decode(key, validate=True)) == 16
            assert exact(conn, 4) == b'\r\n\r\n'
            digest = base64.b64encode(hashlib.sha1(key+GUID).digest())
            if case == 'bad-accept':
                digest = b'!' * 28
            conn.sendall(b'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n'
                         b'Connection: Upgrade\r\nSec-WebSocket-Accept: '+digest+b'\r\n\r\n')
            if case == 'bad-accept':
                assert conn.recv(1) == b''
                return
            frame(conn, 1, b'OK')
            if case == 'bad-frame':
                conn.sendall(b'\x01\x02OK')
                return
            conn.sendall(b'\x81\x02OK')
            frame(conn, 8, b'')
            conn.sendall(b'\x88\x00')


def trial(tmp, context, mode, case, expected):
    env = dict(os.environ, SSL_CERT_DIR=str(tmp/'empty'),
               SSL_CERT_FILE=str(tmp/('absent' if case == 'untrusted' else 'ca.pem')))
    with socket.socket() as listener, ThreadPoolExecutor(max_workers=1) as pool:
        listener.bind(('127.0.0.1', 0))
        listener.listen(1)
        listener.settimeout(5)
        task = pool.submit(serve, listener, context, mode, case)
        proc = subprocess.run([tmp/'client', mode, str(listener.getsockname()[1])],
                              timeout=10, env=env, stdout=subprocess.PIPE)
        task.result()
        assert proc.returncode == expected, (mode, case, proc.returncode)
        assert proc.stdout.strip() == (b'' if expected else b'101' if mode == 'w' else b'200')
        print('PASS', mode, case)


if __name__ == '__main__':
    if not __debug__ or len(sys.argv) != 2:
        sys.exit('Usage: python3 tests/stage6-loopback.py PATH_TO_STAGE6_COMPILER')
    with tempfile.TemporaryDirectory() as directory:
        temp = Path(directory)
        (temp/'empty').mkdir()
        build(temp, Path(sys.argv[1]).resolve())
        ctx = certificate(temp)
        for m in ('h', 's', 'w'):
            trial(temp, ctx, m, 'ok', 0)
        trial(temp, ctx, 's', 'untrusted', 2)
        trial(temp, ctx, 's', 'truncated-tls', 3)
        for neg in ('short', 'extra', 'bad-length'):
            trial(temp, ctx, 'h', neg, 3)
        for neg in ('bad-accept', 'bad-frame'):
            trial(temp, ctx, 'w', neg, 3)
