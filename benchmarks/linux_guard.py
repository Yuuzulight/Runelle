"""Linux preflight and bounded correctness only. No timing entry point."""
from contextlib import contextmanager, chdir
import os
from pathlib import Path
import resource
import signal
import subprocess
import sys
import time
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch, call
import admit
import tempfile
import socket
from manifest import stage
from admit import correctness
from host_gate import BUILDERS

HERE = Path(__file__).resolve().parent
LIMITS = {resource.RLIMIT_CPU: 4, resource.RLIMIT_NOFILE: 128,
          resource.RLIMIT_CORE: 0, resource.RLIMIT_FSIZE: 1048576}


def validate(before, after, available):
    # Ignore guest counters already included in user/nice. Count iowait as busy.
    delta = [b - a for a, b in zip(before, after, strict=True)]
    if len(delta) != 8 or min(delta) < 0 or not sum(delta):
        raise RuntimeError('invalid CPU sample')
    if 4 * delta[3] <= 3 * sum(delta):
        raise RuntimeError('guest CPU >= 25%')
    if available < 2 * 1024**3:
        raise RuntimeError('less than 2 GiB available')


def counters():
    fields = Path('/proc/stat').read_text().splitlines()[0].split()
    if fields[0] != 'cpu':
        raise RuntimeError('missing aggregate CPU')
    return list(map(int, fields[1:9]))


def preflight():
    started = time.monotonic()
    before = counters()
    time.sleep(1)
    mem = next(line.split() for line in Path('/proc/meminfo').read_text().splitlines()
               if line.startswith('MemAvailable:'))
    if mem[2] != 'kB':
        raise RuntimeError('unknown memory units')
    available = int(mem[1]) * 1024
    root = Path('/sys/fs/cgroup')
    group = next(x[3:] for x in Path('/proc/self/cgroup').read_text().splitlines()
                 if x.startswith('0::'))
    directory = (root / group.lstrip('/')).resolve()
    if not directory.is_relative_to(root):
        raise RuntimeError('unsupported cgroup mount')
    mount = [line.split() for line in Path('/proc/self/mountinfo').read_text().splitlines()
             if ' - cgroup2 ' in line and line.split()[4] == str(root)]
    if len(mount) != 1 or mount[0][3] != '/':
        raise RuntimeError('unknown cgroup hierarchy')
    validate(before, counters(), headroom(directory, root, available))
    for path in Path('/proc').glob('[0-9]*/comm'):
        try:
            name = path.read_text().strip().lower()
        except FileNotFoundError:
            continue  # Process exited during enumeration.
        if name in BUILDERS or name.startswith(('clang-', 'gcc-', 'g++-')):
            raise RuntimeError('guest build contention')
    if not .9 <= time.monotonic() - started <= 1.5:
        raise RuntimeError('stale guest sample')


def headroom(directory, root, available):
    while True:
        entries = {p.name for p in directory.iterdir()}
        if directory == root and not entries.intersection({'cpu.max', 'memory.max'}):
            # The real cgroup2 hierarchy root lacks both per-group controls.
            if 'cgroup.type' in entries or not {'cpu','memory'} <= set(
                    (root / 'cgroup.controllers').read_text().split()):
                raise RuntimeError('ambiguous cgroup root')
            return available
        quota, period = (directory / 'cpu.max').read_text().split()
        if quota != 'max' or int(period) <= 0:
            raise RuntimeError('CPU quota requires separate protocol')
        cap = (directory / 'memory.max').read_text().strip()
        if cap != 'max':
            usage = int((directory / 'memory.current').read_text())
            if usage < 0:
                raise RuntimeError('invalid cgroup usage')
            available = min(available, int(cap) - usage)
        if directory == root:
            return available
        directory = directory.parent


@contextmanager
def exclusive():
    with socket.socket(socket.AF_UNIX) as lock:
        try:
            lock.bind(bytes([0]) + b'runelle-benchmark-v1')
        except OSError as err:
            raise BlockingIOError('guest lock unavailable') from err
        yield


def restrict():
    for kind, cap in LIMITS.items():
        soft, hard = resource.getrlimit(kind)
        bound = min(x for x in (soft, hard, cap) if x != resource.RLIM_INFINITY)
        resource.setrlimit(kind, (bound, bound))


class Tests(unittest.TestCase):
    def test_parity_fixture_and_trace_rejection(self):
        import runpy
        from manifest import FIXTURES, checked
        name = 'workflows/cases.py'
        checked(HERE, name, FIXTURES[name])
        payload, oracle = runpy.run_path(str(HERE / name))['vectors']()
        arms = admit.parity_arms('node', 'python', HERE / 'workflows', payload, oracle)
        self.assertEqual([cmd for cmd, _, _ in arms], [
            ['node', HERE / 'workflows/intersect.js', 'runtime'],
            ['node', HERE / 'workflows/intersect.js', 'script'],
            ['python', '-I', HERE / 'workflows/intersect.py']])
        for _, data, expected in arms:
            self.assertEqual((data, expected), (payload, oracle))
            self.assertEqual(admit.check_result((0, oracle, b''), expected, 1), 1)
        for bad in [(1, oracle, b''), (0, oracle, b'warning'),
                    (0, oracle.replace(b'rscq', b'rsc', 1), b''),
                    (0, oracle.replace(b'Denied', b'Engine', 1), b''),
                    (0, oracle.replace(b'blue,red,blue', b'blue,red', 1), b''),
                    (0, oracle[:-1], b'')]:
            with self.assertRaises(admit.Stop):
                admit.check_result(bad, oracle, 1)
        with self.assertRaises(admit.Stop):
            admit.parity_arms('node', 'python', HERE, payload, oracle + b'\n')

    def test_thresholds(self):
        zero = [0] * 8
        ram = 2 * 1024**3
        valid = [24, 0, 0, 76, 0, 0, 0, 0]
        validate(zero, valid, ram)
        for sample, free in [(zero, ram), ([-1] * 8, ram), (valid, ram - 1),
                             ([25, 0, 0, 75, 0, 0, 0, 0], ram),
                             ([0, 0, 0, 75, 25, 0, 0, 0], ram)]:
            with self.assertRaises(RuntimeError):
                validate(zero, sample, free)

    def test_lock(self):
        with exclusive(), tempfile.TemporaryDirectory() as other, chdir(other):
            with self.assertRaises(BlockingIOError), exclusive():
                self.fail('duplicate admission')
        with exclusive():
            pass

    def test_host_failure_stops_dispatch(self):
        gate = Mock(side_effect=[(9, Mock()), RuntimeError('busy')])
        with patch.object(admit, 'capture', return_value=1) as launch:
            admit.dispatch(gate, HERE, [], b'', b'', lambda: None, restrict)
            with self.assertRaises(RuntimeError):
                admit.dispatch(gate, HERE, [], b'', b'', lambda: None, restrict)
            self.assertEqual((gate.call_count, launch.call_count), (2, 1))

    def test_stale_dispatch(self):
        with patch.object(admit.time, 'monotonic', side_effect=[0, 4]), \
             patch.object(admit, 'capture') as launch:
            with self.assertRaises(RuntimeError):
                admit.dispatch(lambda: (9, Mock()), HERE, [], b'', b'', lambda: None, restrict)
            launch.assert_not_called()

    def test_supervision_faults(self):
        for case in ('pidfd', 'select', 'interrupt', 'timeout', 'helper-loss'):
            child = SimpleNamespace(pid=123, returncode=None)
            events = []
            def collected(pid, flags):
                self.assertEqual((pid, flags), (123, os.WNOHANG))
                events.append('reap')
                return pid, 9, SimpleNamespace(ru_maxrss=12)
            def ready(*args):
                if case == 'select':
                    raise OSError('select')
                if case == 'interrupt':
                    raise KeyboardInterrupt
                return ([7, 8] if case == 'helper-loss' else [], [], [])
            with self.subTest(case=case), \
                 patch('admit.os.pidfd_open', return_value=7,
                       side_effect=OSError() if case == 'pidfd' else None), \
                 patch('admit.os.close'), patch('admit.os.wait4', side_effect=collected), \
                 patch('admit.os.kill', side_effect=lambda *_: events.append('kill')), \
                 patch('admit.signal.pidfd_send_signal', side_effect=lambda *_: events.append('kill')), \
                 patch('admit.select.select', side_effect=ready), \
                 self.assertRaises((KeyboardInterrupt, OSError, admit.Stop)):
                admit.supervise(child, 8, lambda: events.append('ack'))
            self.assertEqual(events, ['kill', 'reap', 'ack'])

    def test_unconfirmed_child_never_acknowledged(self):
        child = SimpleNamespace(pid=123, returncode=None)
        ack = Mock()
        with patch('admit.os.pidfd_open', side_effect=OSError()), \
             patch('admit.os.kill'), patch('admit.os.wait4', return_value=(0, 0, None)), \
             patch('admit.time.monotonic', side_effect=[0, 0, 1]), \
             self.assertRaisesRegex(admit.Stop, 'child reap deadline'):
            admit.supervise(child, 8, ack)
        ack.assert_not_called()

    def test_interrupt_at_fork_and_during_kill(self):
        # Deliver real SIGINT to this thread at both ownership boundaries,
        # with no real PID targeted by the simulated cleanup.
        original = signal.pthread_sigmask(signal.SIG_BLOCK, set())
        handler = signal.getsignal(signal.SIGINT)
        try:
            signal.pthread_sigmask(signal.SIG_UNBLOCK, {signal.SIGINT})
            before = signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGUSR2})
            expected = before | {signal.SIGUSR2}
            for point in ('fork', 'kill'):
                events = []

                def interrupt(*_):
                    events.append('interrupt')
                    raise KeyboardInterrupt

                def fork():
                    events.append('fork')
                    if point == 'fork':
                        signal.raise_signal(signal.SIGINT)
                    return 123

                def kill(fd, sig):
                    self.assertEqual(sig, signal.SIGKILL)
                    events.append('kill')
                    if point == 'kill':
                        signal.raise_signal(signal.SIGINT)

                def collect(pid, flags):
                    self.assertEqual((pid, flags), (123, os.WNOHANG))
                    events.append('reap')
                    return pid, 9, SimpleNamespace(ru_maxrss=12)

                signal.signal(signal.SIGINT, interrupt)
                with self.subTest(point=point), patch('admit.os.fork', side_effect=fork), \
                     patch('admit.os.pidfd_open', side_effect=lambda _: os.dup(0)), \
                     patch('admit.signal.pidfd_send_signal', side_effect=kill), \
                     patch('admit.select.select', return_value=([99], [], [])), \
                     patch('admit.os.wait4', side_effect=collect), \
                     self.assertRaises(KeyboardInterrupt):
                    admit.capture(HERE, [], b'', b'', restrict, 99, lambda: events.append('ack'))
                self.assertEqual(events, ['fork', 'kill', 'reap', 'ack', 'interrupt'])
                self.assertEqual(signal.pthread_sigmask(signal.SIG_BLOCK, set()), expected)
                self.assertIs(signal.getsignal(signal.SIGINT), interrupt)
        finally:
            signal.signal(signal.SIGINT, handler)
            signal.pthread_sigmask(signal.SIG_SETMASK, original)

    def test_child_preserves_original_mask(self):
        original = signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGUSR2})
        try:
            expected = sorted(map(int, original | {signal.SIGUSR2}))
            script = ('import signal; print(sorted(map(int, '
                      'signal.pthread_sigmask(signal.SIG_BLOCK, set()))))')
            ack = Mock()
            reader, writer = socket.socketpair()
            with reader, writer:
                admit.capture(HERE, [sys.executable, '-I', '-c', script], b'',
                              (str(expected) + '\n').encode(), restrict, reader, ack)
            ack.assert_called_once_with()
            self.assertEqual(sorted(map(int, signal.pthread_sigmask(signal.SIG_BLOCK, set()))),
                             expected)
        finally:
            signal.pthread_sigmask(signal.SIG_SETMASK, original)

    def test_helper_timeout_redaction(self):
        for final in (1, subprocess.TimeoutExpired('private command', 1)):
            helper = Mock()
            helper.wait.side_effect = [subprocess.TimeoutExpired('private command', 4), final]
            with self.assertRaises(admit.Stop) as stopped:
                admit.stop_helper(helper)
            self.assertEqual(helper.wait.call_args_list, [call(timeout=4), call(timeout=1)])
            helper.kill.assert_called_once_with()
            self.assertNotIn('private', str(stopped.exception))
            self.assertLess(len(str(stopped.exception)), 80)

    def test_control_mapping(self):
        for name, index in [('node', 4), ('python', 5)]:
            self.assertEqual(admit.control_arms(list(range(7)), name),
                             [3] * 40 + [3, index, index, 3] * 10)

    def test_root(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'cpu.max').write_text('100 100')
            (root / 'memory.max').write_text('100')
            (root / 'memory.current').write_text('80')
            with self.assertRaises(RuntimeError):
                headroom(root, root, 200)
            (root / 'cpu.max').write_text('max 100')
            self.assertEqual(headroom(root, root, 200), 20)
            (root / 'cpu.max').unlink()
            with self.assertRaises(OSError):
                headroom(root, root, 200)

    def test_limits(self):
        # Read back in a disposable child without allocating or exhausting resources.
        subprocess.run([sys.executable, __file__, 'inspect'], preexec_fn=restrict,
                       timeout=5, check=True)


if __name__ == '__main__':
    if sys.argv[1:] == ['inspect']:
        for kind, cap in LIMITS.items():
            soft, hard = resource.getrlimit(kind)
            if not 0 <= soft <= hard <= cap:
                raise RuntimeError('limit mismatch')
    elif sys.argv[1:] in (['correctness'], ['private'], ['control-node'], ['control-python'], ['parity']):
        try:
            with exclusive(), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                stage(HERE, root)
                with admit.lease(root, parity=sys.argv[1] == 'parity') as clearance:
                    correctness(root, sys.argv[1], preflight, restrict, clearance)
            if sys.argv[1] == 'parity':
                print('PASS intersect/v1 parity only: three arms, 30 rows each')
        except (Exception, KeyboardInterrupt):
            raise SystemExit('guarded run failed; verify child and lease state') from None
    elif sys.argv[1:]:
        raise SystemExit('timing disabled')
    else:
        unittest.main()
