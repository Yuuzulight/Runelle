"""Guarded offline Windows tests. No workload launches."""
import subprocess
import sys
import unittest
import uuid
import io
import tempfile
from unittest.mock import patch
from pathlib import Path

from host_gate import exclusive, guard, validate, serve


class HostTests(unittest.TestCase):
    def test_parity_floor_at_both_endpoints(self):
        gib = 1024**3
        first = (0, [0, 0, 0], 16*gib, 8*gib, 50, {'system'})
        last = (10**9, [76, 90, 10], *first[2:])
        validate(first, last, last[0], parity=True)
        for endpoint in (0, 1):
            samples = [list(first), list(last)]
            samples[endpoint][3] -= 1
            with self.assertRaisesRegex(RuntimeError, 'reason=parity_ram'):
                validate(*samples, last[0], parity=True)
        with self.assertRaisesRegex(RuntimeError, 'reason=cpu_threshold'):
            validate(first, (last[0], [75, 90, 10], *last[2:]), last[0], parity=True)

    def test_rejected_slot(self):
        first = (0, [0, 0, 0], 16 << 30, 4 << 30, 75, {'private-name'})
        good = (10**9, [76, 90, 10], *first[2:])
        for counters, age, reason, cpu in [
            ([75, 90, 10], 42, 'cpu_threshold', '25.000000'),
            ([60, 90, 10], 42, 'cpu_threshold', '40.000000'),
            ([-1, 90, 10], 42, 'invalid_counters', 'na'),
            ([91, 90, 10], 42, 'invalid_counters', 'na'),
            ([0, 0, 0], 42, 'invalid_counters', 'na'),
            ([76, 90, 10], 250000001, 'stale_sample', '24.000000'),
        ]:
            bad = (10**9, counters, *first[2:])
            out, err = io.StringIO(), io.StringIO()
            with self.subTest(reason=reason, counters=counters), \
                 patch('sys.stdin', io.StringIO('check\nreaped\ncheck\ncheck\n')), \
                 tempfile.TemporaryDirectory() as directory, \
                 patch('sys.stdout', out), patch('sys.stderr', err), \
                 patch('host_gate.sample', side_effect=[first, good, first, bad]), \
                 patch('host_gate.time.sleep'), \
                 patch('host_gate.time.monotonic_ns', side_effect=[10**9, 10**9 + age]), \
                 self.assertRaises(SystemExit) as stopped:
                serve(Path(directory) / 'active')
            self.assertEqual(stopped.exception.code, 1)
            self.assertEqual(out.getvalue(), 'locked\nclear\nidle\n')
            line = err.getvalue()
            self.assertLessEqual(len(line), 320)
            self.assertEqual(line, f'host_gate slot=2 exit=1 reason={reason} '
                             f'counters_valid={int(cpu != "na")} idle_delta={counters[0]} '
                             f'kernel_delta={counters[1]} user_delta={counters[2]} '
                             f'span_ns=1000000000 age_ns={age} cpu_pct={cpu} limit_pct=25\n')

    def test_helper_loss_blocks_contender(self):
        # Simulate helper EOF, then a new process with the mutex but no
        # shared guest socket. Use a disposable marker, never the live one.
        with tempfile.TemporaryDirectory() as directory:
            marker = Path(directory) / 'active'
            with patch('sys.stdin', io.StringIO('check\n')), \
                 patch('sys.stdout', io.StringIO()), patch('host_gate.guard'), \
                 self.assertRaisesRegex(RuntimeError, 'missing reap'):
                serve(marker)
            # Model a second namespace with a fresh kernel mutex and the
            # same host-visible marker. Use production acquisition logic.
            name = 'Global\\RunelleTest' + uuid.uuid4().hex
            with patch('host_gate.ACTIVE', marker), patch('host_gate.LOCK', name), \
                 self.assertRaisesRegex(BlockingIOError, 'unresolved benchmark child'), \
                 exclusive(name):
                self.fail('contender admitted')
            self.assertTrue(marker.is_dir())

    def test_admission(self):
        gib = 1024**3
        first = (0, [0, 0, 0], 16*gib, 4*gib, 75, {'system'})
        last = (10**9, [80, 90, 10], *first[2:])
        validate(first, last, last[0])
        for index, value in [(0, 1), (1, [75, 90, 10]), (2, 0), (3, gib),
                             (4, 90), (5, set()), (5, {'rustc'})]:
            data = list(last)
            data[index] = value
            with self.subTest(field=index), self.assertRaises(RuntimeError):
                validate(first, data, last[0])
        with self.assertRaises(RuntimeError):
            validate(first, last, 2*10**9)

    def test_conflict_and_release(self):
        name = 'Global\\RunelleTest' + uuid.uuid4().hex
        with self.assertRaisesRegex(RuntimeError, 'injected'):
            with exclusive(name):
                conflict = subprocess.run([sys.executable, str(Path(__file__).resolve()), name],
                                          timeout=5, capture_output=True)
                self.assertEqual((conflict.returncode, conflict.stdout.strip(), conflict.stderr),
                                 (0, b'blocked', b''))
                raise RuntimeError('injected')
        with exclusive(name):
            pass


if __name__ == '__main__':
    if len(sys.argv) == 2:
        try:
            with exclusive(sys.argv[1]):
                raise RuntimeError('duplicate admission')
        except BlockingIOError:
            print('blocked')
    else:
        with exclusive():
            guard()
            unittest.main(failfast=True)
