"""Issue 2, exploratory protocol v1. Python stdlib only."""
import ctypes as c
import hashlib
import json
import os
import platform
import random
import shutil
import statistics
import subprocess as sp
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
REF = '0097205abe5c9b3ebaf341f8273405d248c937cf'
CASES = {
    'fresh-check': (['cli.js', 'check', 'example.runelle'], b'OK\n'),
    'interpreter-cli': (['cli.js', 'run', 'example.runelle'], b'Hello, Runelle!\n'),
}


def guard():
    def snapshot():
        counters = [c.c_ulonglong() for _ in range(3)]
        if not c.windll.kernel32.GetSystemTimes(*(c.byref(x) for x in counters)):
            raise c.WinError()
        return [x.value for x in counters]
    before = snapshot()
    time.sleep(1)
    idle, kernel, user = [a-b for a, b in zip(snapshot(), before)]
    busy = 1 - idle / (kernel + user)
    if busy >= .25:
        raise SystemExit(f'blocked by CPU load {busy:.1%}, discard run')
    return busy


def peak(process):
    class Counters(c.Structure):
        _fields_ = [('size', c.c_uint32), ('faults', c.c_uint32),
                    ('peak', c.c_size_t), ('rest', c.c_size_t * 7)]
    data = Counters()
    data.size = c.sizeof(data)
    if not c.windll.psapi.GetProcessMemoryInfo(
            c.c_void_p(int(process._handle)), c.byref(data), data.size):
        raise c.WinError()
    if not data.peak:
        raise RuntimeError('peak unavailable')
    return data.peak


def verify(status, stdout, stderr, expected):
    if status or stdout != expected or stderr:
        raise ValueError((status, stdout, stderr))


def invoke(root, command, expected, timed=False):
    busy = guard() if timed else None
    start = time.perf_counter_ns()
    with sp.Popen(command, cwd=root, stdout=sp.PIPE, stderr=sp.PIPE) as proc:
        try:
            stdout, stderr = proc.communicate(timeout=5)
        except BaseException:
            proc.kill()
            proc.communicate()
            raise
        elapsed = time.perf_counter_ns() - start
        verify(proc.returncode, stdout, stderr, expected)
        if timed:
            return [elapsed, peak(proc), busy]


def summarize(rows):
    ns, memory, _ = zip(*rows)
    median = statistics.median(ns)
    rng = random.Random(209)
    boot = sorted(statistics.median(rng.choices(ns, k=len(ns))) for _ in range(2000))
    return dict(median_ns=median, p95_ns=sorted(ns)[18],
                median_ci95_ns=[boot[49], boot[1949]],
                jobs_per_active_second=1e9 / statistics.mean(ns),
                max_peak_working_set_bytes=max(memory), samples=rows)


def main(mode):
    timed = mode == 'measure'
    if timed and REF.startswith('0097205'):
        raise SystemExit('preliminary foundation under review, measurement held')
    if mode not in ('test', 'measure'):
        raise SystemExit('use test or measure')
    if timed and (sys.platform != 'win32' or platform.python_version() != '3.14.5'):
        raise SystemExit('unsupported measurement host')
    if os.getenv('NODE_OPTIONS') or os.getenv('NODE_PATH'):
        raise SystemExit('unset Node overrides')
    node = shutil.which('node')
    if not node or sp.check_output([node, '-v']).strip() != b'v22.23.4':
        raise SystemExit('requires Node 22.23.4')
    report = dict(protocol=1, ref=REF, host=platform.platform(), cpu=platform.processor(),
                  node_sha256=hashlib.sha256(Path(node).read_bytes()).hexdigest(),
                  unsupported=['Blood 0.0.19 (adapter unverified)', 'cold build',
                               'incremental check', 'native', 'Wasm', 'compute'],
                  comparison=None)
    with tempfile.TemporaryDirectory(dir=HERE) as directory:
        root = Path(directory)
        (root / 'runelle').mkdir()
        for name in ['example.runelle', 'cli.js', 'runelle/check.js', 'runelle/index.js']:
            (root / name).write_bytes(sp.check_output(['git', 'show', REF + ':' + name], cwd=HERE))
        shutil.copyfile(HERE / 'replay.js', root / 'replay.js')
        invoke(root, [node, 'replay.js'], b'PASS\n')
        for args, expected in CASES.values():
            invoke(root, [node, *args], expected)
        for bad in [(1, b'ok', b''), (0, b'ok', b'x'), (0, b'ok\n', b'')]:
            try:
                verify(*bad, b'ok')
            except ValueError:
                continue
            raise RuntimeError('oracle accepted mismatch')
        report['tests'] = 'pass'
        if timed:
            rows = {key: [] for key in CASES}
            for i in range(20):
                for key in (reversed(CASES) if i % 2 else CASES):
                    args, expected = CASES[key]
                    rows[key].append(invoke(root, [node, *args], expected, True))
            report['exploratory'] = {key: summarize(data) for key, data in rows.items()}
    print(json.dumps(report))


if __name__ == '__main__':
    main(*sys.argv[1:])
