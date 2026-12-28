"""Single-child correctness capture with Linux wait4 peak working set."""
from contextlib import contextmanager
import base64
import time
import hashlib
import os
from pathlib import Path
import runpy
import select
import shutil
import subprocess
import sys
import tempfile

from manifest import verify, checked, FIXTURES
from paired import plan


def capture(root, cmd, payload, expected, restrict):
    with tempfile.TemporaryFile() as src, tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as err:
        src.write(payload)
        src.seek(0)
        with subprocess.Popen(cmd, cwd=root, stdin=src, stdout=out, stderr=err,
                              env={'PATH': '/usr/bin:/bin', 'HOME': str(root), 'LANG': 'C.UTF-8'},
                              preexec_fn=restrict) as proc:
            fd = os.pidfd_open(proc.pid)
            try:
                if not select.select([fd], [], [], 5)[0]:
                    proc.kill()
                    raise TimeoutError('child timeout')
                _, status, usage = os.wait4(proc.pid, 0)
                proc.returncode = os.waitstatus_to_exitcode(status)
            finally:
                os.close(fd)
        out.seek(0)
        err.seek(0)
        actual = (proc.returncode, out.read(), err.read())
        if actual != (0, expected, b'') or usage.ru_maxrss <= 0:
            raise RuntimeError((cmd, actual))
        return usage.ru_maxrss


@contextmanager
def lease(root):
    source = checked(root, 'host_gate.py', FIXTURES['host_gate.py'])
    code = "import base64;exec(base64.b64decode('" + base64.b64encode(source).decode() + "'))"
    with subprocess.Popen(['/mnt/c/Python314/python.exe', '-I', '-S', '-c', code, 'serve'],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0) as proc:
        def receive(message, timeout):
            deadline = time.monotonic() + timeout
            line = bytearray()
            while len(line) <= len(message) + 1:
                remaining = deadline - time.monotonic()
                if remaining <= 0 or not select.select([proc.stdout], [], [], remaining)[0]:
                    raise RuntimeError('Windows gate timeout')
                byte = proc.stdout.read(1)
                if not byte:
                    raise RuntimeError('Windows gate closed')
                line.extend(byte)
                if byte == b'\n':
                    break
            if line not in (message + b'\n', message + b'\r\n') or proc.poll() is not None:
                raise RuntimeError('Windows lease or clearance unavailable')

        def clearance():
            start = time.monotonic()
            proc.stdin.write(b'check\n')
            receive(b'clear', 2)
            if not .9 <= time.monotonic() - start <= 1.75:
                raise RuntimeError('stale host clearance')

        try:
            receive(b'locked', 5)
            yield clearance
            if proc.poll() is not None:
                raise RuntimeError('Windows lease lost')
        finally:
            proc.stdin.close()
            try:
                if proc.wait(timeout=4) != 0:
                    raise RuntimeError('host gate stopped')
            except subprocess.TimeoutExpired:
                proc.kill()
                raise


def dispatch(clearance, root, cmd, data, oracle, preflight, restrict):
    start = time.monotonic()
    preflight()
    clearance()
    if time.monotonic() - start > 3:
        raise RuntimeError('stale guest clearance')
    return capture(root, cmd, data, oracle, restrict)


def control_arms(arms, baseline):
    selected = dict(zip(('runelle', 'node', 'python'), arms[3:6], strict=True))
    return [selected[key[-1]] for key in plan('fresh', baseline)]


def correctness(root, mode, preflight, restrict, clearance):
    node = Path(shutil.which('node')).resolve()
    python = Path(sys.executable).resolve()
    workflows = root / 'workflows'
    payload, expected = runpy.run_path(str(workflows / 'cases.py'))['vectors']()
    greeting = b'Hello, Runelle!\n'
    arms = [
        ([node, root / 'cli.js', 'run', root / 'example.runelle'], b'', greeting),
        ([node, workflows / 'greet.js'], b'', greeting),
        ([python, '-I', workflows / 'greet.py'], b'', greeting),
        ([node, workflows / 'intersect.js', 'runtime'], payload, expected),
        ([node, workflows / 'intersect.js', 'script'], payload, expected),
        ([python, '-I', workflows / 'intersect.py'], payload, expected),
        ([node, root / 'replay.js'], b'', b'PASS\n')]
    hashes = {
        node: '8142d37c6f2f372ef040419e7a111a6baf17df89f8078d02447d6c639ae20c1d',
        python: '52e0a13e60a981d8c4b6478be2ba5176f69da07948a056bf49cf6f077e30cb41'}
    if mode in ('control-python', 'control-node'):
        baseline = mode.split('-')[1]
        arms = control_arms(arms, baseline)
    elif mode == 'private':
        binary = root / 'greet'
        shutil.copyfile(Path(__file__).resolve().parent / 'greet', binary)
        binary.chmod(0o500)
        hashes[binary] = '56ee892c025f9dbf88e45353e639c53547663dad8a6dd36a909ca6c7f0f15b95'
        arms.append(([binary], b'', greeting))
    for cmd, data, oracle in arms:
        verify(root)
        with cmd[0].open('rb') as exe:
            if hashlib.file_digest(exe, 'sha256').hexdigest() != hashes[cmd[0]]:
                raise RuntimeError('tool mismatch')
        rss = dispatch(clearance, root, cmd, data, oracle, preflight, restrict)
        print('PASS', cmd, 'launcher-inclusive peak RSS KiB', rss, flush=True)
