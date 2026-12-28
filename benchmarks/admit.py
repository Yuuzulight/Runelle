"""Single-child correctness capture with Linux wait4 peak working set."""
from contextlib import contextmanager
import base64
import time
import hashlib
import os
import resource
from pathlib import Path
from types import SimpleNamespace
import runpy
import select
import signal
import shutil
import subprocess
import sys
import tempfile

from manifest import verify, checked, FIXTURES
from paired import plan


class Stop(RuntimeError):
    """Only constant, redacted diagnostics belong here."""


@contextmanager
def defer_interrupts():
    # Single-threaded Linux driver. Leave synchronous faults and SIGCHLD
    # alone. Keep the caller's dispositions, including ignored signals.
    signals = {signal.SIGINT, signal.SIGTERM, signal.SIGHUP, signal.SIGQUIT,
               signal.SIGALRM, signal.SIGUSR1, signal.SIGUSR2}
    signals.update(sig for sig in signal.valid_signals()
                   if sig != signal.SIGCHLD and callable(signal.getsignal(sig)))
    previous = signal.pthread_sigmask(signal.SIG_BLOCK, signals)
    try:
        yield previous, signals - previous
    finally:
        # Deliver pending interrupts only after cleanup and any verified ack.
        signal.pthread_sigmask(signal.SIG_SETMASK, previous)


def reap(proc, deadline):
    while True:
        pid, status, usage = os.wait4(proc.pid, os.WNOHANG)
        if pid == proc.pid:
            proc.returncode = os.waitstatus_to_exitcode(status)
            return usage.ru_maxrss
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise Stop('child reap deadline')
        time.sleep(min(.01, remaining))


def supervise(proc, monitor, acknowledge, deferred=frozenset()):
    fd = None
    try:
        deadline = time.monotonic() + 5
        fd = os.pidfd_open(proc.pid)
        while True:
            if deferred and signal.sigpending() & deferred:
                raise Stop('capture interrupted')
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise Stop('child timeout')
            ready = select.select([fd, monitor], [], [], min(.05, remaining) if deferred else remaining)[0]
            if monitor in ready:
                raise Stop('lease lost during capture')
            if fd in ready and time.monotonic() <= deadline:
                break
            if not deferred:
                raise Stop('child timeout')
        return reap(proc, deadline)
    finally:
        try:
            if proc.returncode is None:
                deadline = time.monotonic() + 1
                try:
                    if fd is not None:
                        signal.pidfd_send_signal(fd, signal.SIGKILL)
                    else:
                        os.kill(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                reap(proc, deadline)
            acknowledge()
        finally:
            if fd is not None:
                os.close(fd)


def check_result(actual, expected, rss):
    if actual != (0, expected, b'') or rss <= 0:
        raise Stop('child oracle or RSS rejected')
    return rss


def capture(root, cmd, payload, expected, restrict, monitor, acknowledge):
    with tempfile.TemporaryFile() as src, tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as err:
        src.write(payload)
        src.seek(0)
        # The driver is single threaded. Supervise setup as well as exec:
        # Popen(preexec_fn=...) can block waiting for the exec handshake.
        proc = SimpleNamespace(pid=None, returncode=None)
        with defer_interrupts() as (previous, deferred):
            proc.pid = os.fork()
            if proc.pid == 0:
                try:
                    signal.pthread_sigmask(signal.SIG_SETMASK, previous)
                    for number, stream in enumerate((src, out, err)):
                        os.dup2(stream.fileno(), number)
                    os.closerange(3, resource.getrlimit(resource.RLIMIT_NOFILE)[0])
                    os.chdir(root)
                    restrict()
                    os.execve(cmd[0], cmd, {'PATH': '/usr/bin:/bin', 'HOME': str(root), 'LANG': 'C.UTF-8'})
                finally:
                    os._exit(127)
            rss = supervise(proc, monitor, acknowledge, deferred)
        out.seek(0)
        err.seek(0)
        actual = (proc.returncode, out.read(), err.read())
        return check_result(actual, expected, rss)


def stop_helper(proc):
    try:
        proc.stdin.close()
        code = proc.wait(timeout=4)
    except BaseException:
        try:
            proc.kill()
            proc.wait(timeout=1)
        except BaseException:
            raise Stop('helper cleanup unconfirmed') from None
        raise Stop('helper shutdown failed') from None
    finally:
        proc.stdout.close()
    if code != 0:
        raise Stop('host gate stopped')


@contextmanager
def lease(root, *, parity=False):
    source = checked(root, 'host_gate.py', FIXTURES['host_gate.py'])
    code = "import base64;exec(base64.b64decode('" + base64.b64encode(source).decode() + "'))"
    try:
        service = 'serve-parity' if parity else 'serve'
        proc = subprocess.Popen(['/mnt/c/Python314/python.exe', '-I', '-S', '-c', code, service],
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0)
    except BaseException:
        raise Stop('helper launch failed') from None
    try:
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

        def acknowledge():
            if proc.stdin.write(b'reaped\n') != 7:
                raise Stop('acknowledgement failed')
            receive(b'idle', 2)

        def clearance():
            start = time.monotonic()
            if proc.stdin.write(b'check\n') != 6:
                raise Stop('host request failed')
            receive(b'clear', 2)
            if not .9 <= time.monotonic() - start <= 1.75:
                raise RuntimeError('stale host clearance')
            return proc.stdout, acknowledge

        try:
            receive(b'locked', 5)
            yield clearance
            if proc.poll() is not None:
                raise RuntimeError('Windows lease lost')
        finally:
            stop_helper(proc)
    except Stop as error:
        raise Stop(str(error)) from None
    except BaseException:
        raise Stop('lease or guarded operation failed') from None


def dispatch(clearance, root, cmd, data, oracle, preflight, restrict):
    start = time.monotonic()
    preflight()
    monitor, acknowledge = clearance()
    if time.monotonic() - start > 3:
        raise RuntimeError('stale guest clearance')
    return capture(root, cmd, data, oracle, restrict, monitor, acknowledge)


def control_arms(arms, baseline):
    selected = dict(zip(('runelle', 'node', 'python'), arms[3:6], strict=True))
    return [selected[key[-1]] for key in plan('fresh', baseline)]


PARITY_NAMES = ('runelle', 'node', 'python')


def parity_arms(node, python, workflows, payload, expected):
    if expected.count(b'\n') != 30 or not expected.endswith(b'\n'):
        raise Stop('unexpected intersect/v1 oracle size')
    return [
        ([node, workflows / 'intersect.js', 'runtime'], payload, expected),
        ([node, workflows / 'intersect.js', 'script'], payload, expected),
        ([python, '-I', workflows / 'intersect.py'], payload, expected),
    ]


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
    if mode == 'parity':
        arms = parity_arms(node, python, workflows, payload, expected)
    elif mode in ('control-python', 'control-node'):
        baseline = mode.split('-')[1]
        arms = control_arms(arms, baseline)
    elif mode == 'private':
        binary = root / 'greet'
        shutil.copyfile(Path(__file__).resolve().parent / 'greet', binary)
        binary.chmod(0o500)
        hashes[binary] = '56ee892c025f9dbf88e45353e639c53547663dad8a6dd36a909ca6c7f0f15b95'
        arms.append(([binary], b'', greeting))
    for slot, (cmd, data, oracle) in enumerate(arms, 1):
        verify(root)
        with cmd[0].open('rb') as exe:
            if hashlib.file_digest(exe, 'sha256').hexdigest() != hashes[cmd[0]]:
                raise RuntimeError('tool mismatch')
        rss = dispatch(clearance, root, cmd, data, oracle, preflight, restrict)
        if mode == 'parity':
            print('PASS intersect/v1', PARITY_NAMES[slot-1], '30 exact rows and traces', flush=True)
        else:
            print('PASS', slot, 'launcher-inclusive peak RSS KiB', rss, flush=True)
