"""Linux preflight and bounded correctness only. No timing entry point."""
from contextlib import contextmanager
import fcntl
import os
from pathlib import Path
import resource
import subprocess
import sys
import time
import unittest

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
    while directory != root:
        if (directory / 'cpu.max').read_text().split()[0] != 'max':
            raise RuntimeError('CPU quota requires separate protocol')
        cap = (directory / 'memory.max').read_text().strip()
        if cap != 'max':
            available = min(available, int(cap) - int((directory / 'memory.current').read_text()))
        directory = directory.parent
    validate(before, counters(), available)


@contextmanager
def exclusive(directory):
    lock = os.open(directory, os.O_DIRECTORY | os.O_RDONLY)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        os.close(lock)


def restrict():
    for kind, cap in LIMITS.items():
        soft, hard = resource.getrlimit(kind)
        bound = min(x for x in (soft, hard, cap) if x != resource.RLIM_INFINITY)
        resource.setrlimit(kind, (bound, bound))


class Tests(unittest.TestCase):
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
        with exclusive(Path.cwd()):
            with self.assertRaises(BlockingIOError), exclusive(Path.cwd()):
                self.fail('duplicate admission')
        with exclusive(Path.cwd()):
            pass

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
    elif sys.argv[1:] == ['correctness']:
        import runpy
        with exclusive(Path.cwd()):
            runpy.run_path(str(HERE / 'workflows' / 'cases.py'))['check'](preflight, restrict)
    elif sys.argv[1:]:
        raise SystemExit('only correctness or no arguments supported')
    else:
        unittest.main()
