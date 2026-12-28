"""Guarded offline Windows tests. No workload launches."""
import subprocess
import sys
import unittest
import uuid
from pathlib import Path

from host_gate import exclusive, guard, validate


class HostTests(unittest.TestCase):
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
