"""Native Stage-6 TLS regression. Only temporary certificates and loopback."""
import os
import socket
import ssl
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

SOURCE = Path(__file__).resolve().with_suffix(".c")


def issue(tmp, name, san):
    def openssl(*args):
        subprocess.run(["openssl", *args], cwd=tmp, check=True, timeout=10,
                       stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)

    key = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes"]
    openssl("req", "-new", "-x509", *key, "-keyout", name+".key", "-days", "1",
            "-subj", "/CN=test-only", "-out", name+".pem",
            "-addext", "basicConstraints=critical,CA:TRUE")
    openssl("req", "-new", *key, "-keyout", name+".leaf.key", "-subj",
            "/CN=localhost", "-out", name+".csr")
    (tmp / "extensions").write_text("basicConstraints=CA:FALSE\n"
                                    "extendedKeyUsage=serverAuth\n"
                                    "subjectAltName=" + san + "\n")
    openssl("x509", "-req", "-in", name+".csr", "-CA", name+".pem", "-CAkey",
            name+".key", "-CAcreateserial", "-out", name+".leaf.pem",
            "-days", "1", "-extfile", "extensions")


def serve(listener, context, mode):
    raw, _ = listener.accept()
    with raw:
        raw.settimeout(5)
        try:
            conn = context.wrap_socket(raw, server_side=True)
        except ssl.SSLError:
            if mode != "reject":
                raise
            return
        with conn:
            if mode == "reject":
                raise AssertionError("unexpected TLS acceptance")
            message = conn.recv(3)
            assert message == b"a\0b"
            if mode != "truncated":
                conn.sendall(message)
                conn.unwrap().close()


def case(tmp, cert, host, authority, mode):
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(tmp / (cert+".leaf.pem"), tmp / (cert+".leaf.key"))
    names = []
    context.set_servername_callback(lambda sock, name, ctx: names.append(name))
    env = dict(os.environ, SSL_CERT_FILE=str(tmp / (authority+".pem")),
               SSL_CERT_DIR=str(tmp / "empty"))
    with socket.socket() as listener, ThreadPoolExecutor(max_workers=1) as pool:
        listener.settimeout(6)
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        task = pool.submit(serve, listener, context, mode)
        subprocess.run([tmp / "client", host, str(listener.getsockname()[1]), mode],
                       check=True, timeout=10, env=env)
        task.result()
    assert names == [None if host == "127.0.0.1" else "localhost"]
    print("PASS", cert, host, authority, mode)


with tempfile.TemporaryDirectory() as folder:
    root = Path(folder)
    (root / "empty").mkdir()
    common = [os.environ.get("CC", "cc"), "-std=c11", "-O2", "-Wall", "-Wextra",
              "-Wpedantic", "-Werror", str(SOURCE), "-o", root / "client"]
    libs = ["-lws2_32", "-lbcrypt"] if os.name == "nt" else ["-pthread", "-ldl"]
    subprocess.run([*common, *libs], check=True)
    subprocess.run([root / "client", "localhost", "1", "reject"], check=True)
    print("PASS disabled")
    subprocess.run([*common, "-DR6_OPENSSL", "-lssl", "-lcrypto", *libs], check=True)
    issue(root, "dns", "DNS:localhost")
    issue(root, "ip", "IP:127.0.0.1")
    case(root, "dns", "localhost", "dns", "accept")
    case(root, "ip", "127.0.0.1", "ip", "accept")
    case(root, "ip", "localhost", "ip", "reject")
    case(root, "dns", "127.0.0.1", "dns", "reject")
    case(root, "dns", "localhost", "ip", "reject")
    case(root, "dns", "localhost", "dns", "truncated")
