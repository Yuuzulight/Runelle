"""Pass the trusted native kit and its installed prefix. IPv4 loopback only."""
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import runpy
import shutil
import socket
import ssl
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
certificate = runpy.run_path(str(HERE / 'stage6-loopback.py'))['certificate']
body = bytes(range(256)) * 64 + b'\0'


def require(ok, detail):
    if not ok:
        raise AssertionError(detail)


def serve(listener, context, mode):
    raw, _ = listener.accept()
    with raw:
        raw.settimeout(7)
        try:
            stream = context.wrap_socket(raw, server_side=True)
        except ssl.SSLError:
            if mode in ('hostname', 'untrusted'):
                return
            raise
        with stream:
            require(mode not in ('hostname', 'untrusted'), 'invalid peer accepted')
            message = b''
            while len(message) < 4:
                part = stream.recv(4-len(message))
                require(part, 'request missing')
                message += part
            require(message == b'ping', 'request mismatch')
            if mode in ('cancel', 'timeout'):
                stream.sendall(b'partial')
                try:
                    require(not stream.recv(1), 'unexpected extra request')
                except (ConnectionResetError, ssl.SSLEOFError):
                    pass
            elif mode == 'broken':
                stream.sendall(b'partial')
                # Deliberate transport EOF without a TLS close notification.
                socket.socket(fileno=stream.detach()).close()
            else:
                if mode != 'empty':
                    stream.sendall(body[:20])
                    stream.sendall(body[20:] + (b'x' if mode == 'large' else b''))
                stream.unwrap().close()


def main():
    kit, prefix = (Path(p).resolve(strict=True) for p in sys.argv[1:])
    suffix = '.exe' if os.name == 'nt' else ''
    with tempfile.TemporaryDirectory(prefix='installed TLS ') as name:
        work = Path(name)
        exe = work / ('test client' + suffix)
        build = [sys.executable, kit / 'tools/stage6/build-tls.py', prefix,
                 HERE / 'stage6-installed-tls.runelle', exe]
        # The mismatched prefix deliberately has no CLI. Reject it before execution.
        mismatch = work / 'mismatch'
        (mismatch / 'bin').mkdir(parents=True)
        for file in ('runelle2.target', 'rc6' + suffix):
            shutil.copyfile(prefix / 'bin' / file, mismatch / 'bin' / file)
        (mismatch / 'stdlib/stage6').mkdir(parents=True)
        (mismatch / 'stdlib/stage6/tls.runelle').write_bytes(b'mismatched module')
        bad = subprocess.run([*build[:2], mismatch, *build[3:]], cwd=work,
                             capture_output=True, timeout=30)
        require(bad.returncode and b'installed compiler or TLS module mismatch' in bad.stderr
                and not exe.exists(), 'mismatched installation accepted')
        subprocess.run(build, cwd=work, check=True, timeout=180)
        original = exe.read_bytes()
        refusal = subprocess.run(build, cwd=work, capture_output=True, timeout=10)
        require(refusal.returncode and b'refusing existing output' in refusal.stderr
                and exe.read_bytes() == original, 'output overwritten')
        if sys.platform == 'linux':
            deps = subprocess.check_output(['readelf', '-d', exe], timeout=10)
            require(b'libssl.so.3' in deps and b'libcrypto.so.3' in deps, 'wrong backend')
        context = certificate(work)
        (work / 'empty').mkdir()
        for mode in ('ok', 'empty', 'large', 'broken', 'untrusted', 'hostname', 'timeout', 'cancel'):
            env = dict(os.environ, SSL_CERT_FILE=str(work / ('missing' if mode == 'untrusted' else 'ca.pem')),
                       SSL_CERT_DIR=str(work / 'empty'))
            with socket.socket() as listener, ThreadPoolExecutor(max_workers=1) as pool:
                listener.bind(('127.0.0.1', 0))
                listener.listen(1)
                listener.settimeout(7)
                task = pool.submit(serve, listener, context, mode)
                start = time.monotonic()
                result = subprocess.run([exe, str(listener.getsockname()[1]), mode],
                                        cwd=work, env=env, timeout=9, capture_output=True)
                elapsed = time.monotonic() - start
                require(result.returncode == 0 and not result.stdout and not result.stderr,
                        (mode, result.returncode, result.stderr[:180]))
                task.result()
                if mode in ('timeout', 'cancel'):
                    require((0.7 if mode == 'timeout' else 0.55) <= elapsed < 3, (mode, elapsed))
                print('PASS', mode, round(elapsed, 3), flush=True)


if __name__ == '__main__':
    main()
