"""Native Stage-6 TLS regression. Only temporary certificates and loopback."""
import os
import socket
import ssl
import sys
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

SOURCE = Path(__file__).resolve().with_suffix(".c")


WINDOWS = os.name == "nt"
CLIENT = "client.exe" if WINDOWS else "client"


def openssl_prefix():
    if os.environ.get("OPENSSL_ROOT_DIR"):
        return Path(os.environ["OPENSSL_ROOT_DIR"]).resolve()
    if sys.platform == "darwin":
        return Path(subprocess.check_output(
            ["brew", "--prefix", "openssl@3"], text=True, timeout=30).strip())
    if WINDOWS:
        for name in ("OpenSSL", "OpenSSL-Win64"):
            prefix = Path(os.environ["ProgramFiles"]) / name
            if (prefix / "bin/openssl.exe").is_file() and (prefix / "include/openssl/ssl.h").is_file():
                return prefix
        raise RuntimeError("Set OPENSSL_ROOT_DIR to an x64 OpenSSL 3 development installation")
    return None


PREFIX = openssl_prefix()
if PREFIX:
    os.environ["PATH"] = str(PREFIX / "bin") + os.pathsep + os.environ["PATH"]
OPENSSL = PREFIX / "bin" / ("openssl.exe" if WINDOWS else "openssl") if PREFIX else "openssl"


def build(tmp, enabled):
    if WINDOWS:
        args = ["cl", "/nologo", "/std:c11", "/O2", "/MD", "/W3", SOURCE, "/Fe:" + CLIENT]
        if enabled:
            libraries = ("libssl.lib", "libcrypto.lib")
            for folder in (PREFIX / "lib/VC/x64/MD", PREFIX / "lib"):
                if all((folder / lib).is_file() for lib in libraries):
                    break
            else:
                raise RuntimeError(f"Missing MSVC x64 OpenSSL import libraries in {PREFIX}")
            args += ["/DR6_OPENSSL", "/I" + str(PREFIX / "include"),
                     "/link", "/LIBPATH:" + str(folder), *libraries]
    else:
        args = [os.environ.get("CC", "cc"), "-std=c11", "-O2", "-Wall", "-Wextra",
                "-Wpedantic", "-Werror", SOURCE, "-o", CLIENT, "-pthread", "-ldl"]
        if enabled:
            if PREFIX:
                args += ["-I", PREFIX / "include", "-L", PREFIX / "lib",
                         "-Wl,-rpath," + str(PREFIX / "lib")]
            args += ["-DR6_OPENSSL", "-lssl", "-lcrypto"]
    subprocess.run(args, cwd=tmp, check=True, timeout=90)
    subprocess.run([tmp / CLIENT, "dependency"], cwd=tmp, check=True, timeout=10)


def issue(tmp, name, san):
    def openssl(*args):
        subprocess.run([OPENSSL, *args], cwd=tmp, check=True, timeout=10,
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
        if mode == "stall":
            # Drain the ClientHello but never answer. The client must close.
            assert raw.recv(4096)
            try:
                while raw.recv(4096):
                    pass
            except ConnectionResetError:
                pass
            return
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
            if mode == "cancel":
                try:
                    assert conn.recv(1) == b""
                except (ConnectionResetError, ssl.SSLEOFError):
                    pass
                return
            if mode == "trickle":
                # Each gap fits comfortably inside the deadline. The entire
                # exchange cannot, even if every TLS record makes progress.
                conn.settimeout(0.15)
                for _ in range(16):
                    try:
                        conn.sendall(b"x")
                        assert conn.recv(1) == b""
                        return
                    except socket.timeout:
                        continue
                    except (ConnectionResetError, BrokenPipeError, ssl.SSLEOFError):
                        return
                raise AssertionError("TLS deadline restarted on progress")
            if mode != "truncated":
                conn.sendall(message)
                conn.unwrap().close()


def case(tmp, cert, host, authority, mode, directory="empty"):
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(tmp / (cert+".leaf.pem"), tmp / (cert+".leaf.key"))
    names = []
    context.set_servername_callback(lambda sock, name, ctx: names.append(name))
    env = dict(os.environ, SSL_CERT_FILE=str(tmp / (authority+".pem")),
               SSL_CERT_DIR=str(tmp / directory))
    with socket.socket() as listener, ThreadPoolExecutor(max_workers=1) as pool:
        listener.settimeout(6)
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        task = pool.submit(serve, listener, context, mode)
        subprocess.run([tmp / CLIENT, host, str(listener.getsockname()[1]), mode],
                       check=True, timeout=10, env=env)
        task.result()
    expected = [None if host == "127.0.0.1" else "localhost"]
    assert names == ([] if mode == "stall" else expected)
    print("PASS", cert, host, authority, directory, mode)


with tempfile.TemporaryDirectory() as folder:
    root = Path(folder)
    (root / "empty").mkdir()
    version = subprocess.check_output([OPENSSL, "version"], text=True, timeout=10).strip()
    if not version.startswith("OpenSSL 3."):
        raise RuntimeError(f"OpenSSL 3 required, found {version}")
    print(version, flush=True)
    build(root, False)
    subprocess.run([root / CLIENT, "localhost", "1", "reject"], check=True, timeout=10)
    print("PASS disabled")
    build(root, True)
    issue(root, "dns", "DNS:localhost")
    issue(root, "ip", "IP:127.0.0.1")
    # Isolate explicit trust sources. No installed root can sign this leaf.
    (root / "malformed.pem").write_bytes(b"not a certificate\n")
    (root / "roots").mkdir()
    subject = subprocess.check_output([OPENSSL, "x509", "-in", "ip.pem",
                                       "-subject_hash", "-noout"], cwd=root,
                                      timeout=10, text=True).strip()
    if len(subject) != 8 or any(c not in "0123456789abcdef" for c in subject):
        raise RuntimeError("unexpected OpenSSL subject hash")
    (root / "roots" / (subject + ".0")).write_bytes((root / "ip.pem").read_bytes())
    case(root, "ip", "127.0.0.1", "missing", "reject")
    case(root, "ip", "127.0.0.1", "malformed", "reject")
    case(root, "ip", "127.0.0.1", "missing", "accept", "roots")
    case(root, "dns", "localhost", "dns", "accept")
    case(root, "ip", "127.0.0.1", "ip", "accept")
    case(root, "ip", "localhost", "ip", "reject")
    case(root, "dns", "127.0.0.1", "dns", "reject")
    case(root, "dns", "localhost", "ip", "reject")
    case(root, "dns", "localhost", "dns", "truncated")
    case(root, "dns", "localhost", "dns", "scoped")
    for mode in ("stall", "trickle", "cancel"):
        case(root, "ip", "127.0.0.1", "ip", mode)
