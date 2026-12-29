"""Run from the trusted, pinned checkout with Python 3.11+ on Linux x64."""
import hashlib
import json
from contextlib import chdir
from pathlib import Path
import platform
import random
import re
import subprocess
import tempfile
import time

HERE = Path(__file__).resolve().parent
CLI = HERE.parents[2] / 'cli.js'
RUST = ['rustc', '--edition=2021', '--target', 'x86_64-unknown-linux-gnu']
FLAGS = ['-Wl,-z,noexecstack,--fatal-warnings']
CASES = [
    (1200, 0, '179700', '1a4f829f5b16900ce86e99b25a98219172dcbb1dd4f6a10d257780b775952778'),
    (1200, 2147483647, 'Overflow', '96cff4a93cc627610cde35ea03dc02b0d1d6ba552166da74814552efcb65ef13'),
    (1429, 0, 'Limit', 'a2649db205cdd94c8fed24664cc25f019d504598b15a1c81afedb602c4a53865'),
]


def run(*args, status=0):
    p = subprocess.run(args, capture_output=True, timeout=20)
    if p.returncode != status:
        raise RuntimeError(args, p.returncode, p.stderr)
    return p


def measure(*args):
    start = time.perf_counter_ns()
    p = run(*args)
    return time.perf_counter_ns() - start, p


def sources(count, seed):
    for ext in ['runelle', 'c', 'rs']:
        file = 'fold.' + ext
        src = (HERE / file).read_text().replace('1200', str(count))
        src = src.replace(',0,step', f',{seed},step').replace('x = 0;', f'x = {seed};')
        Path(file).write_text(src.replace('x: i32 = 0;', f'x: i32 = {seed};'))
    Path('host.c').write_bytes((HERE / 'host.c').read_bytes())


def check_app(want):
    p = run('./app', status=int(want != '179700'))
    expected = (want+'\n').encode()
    assert (p.stdout, p.stderr) == ((expected, b'') if not p.returncode else (b'', expected))


def direct_check(digest):
    obj = Path('fold.o').read_bytes()
    assert hashlib.sha256(obj).hexdigest() == digest
    assert obj[480:] == Path('ref.bin').read_bytes()


def linked_check():
    nm = run('nm', '-S', 'app').stdout.decode()
    addr, size = re.search(r'^([0-9a-f]+) ([0-9a-f]+) T execute$', nm, re.M).groups()
    section = run('objdump', '-h', 'app').stdout.decode()
    n, base, offset = re.search(r'^\s*\d+ \.text\s+(\w+)\s+(\w+)\s+\w+\s+(\w+)', section, re.M).groups()
    delta = int(addr, 16) - int(base, 16)
    code = Path('ref.bin').read_bytes()
    assert len(code) == int(size, 16) and 0 <= delta <= int(n, 16)-len(code)
    at = int(offset, 16) + delta
    assert Path('app').read_bytes()[at:at+len(code)] == code


def trial(lane, case, probe, measured):
    count, seed, want, digest = case
    sources(count, seed)
    row = {}
    cli = [CLI, 'build', 'fold.runelle', 'app']
    if lane == 'direct':
        assert run('node', HERE/'phases.js', 'reference').stdout.decode().strip() == want
        run('as', '--64', '-o', 'ref.o', 'ref.s')
        run('objcopy', '-O', 'binary', '-j', '.text', 'ref.o', 'ref.bin')
        # Qualify the fixed object separately before timing a fresh full build.
        run('node', HERE/'emit.js')
        direct_check(digest)
        Path('fold.o').unlink()
        start = time.perf_counter_ns()
        run('node', HERE/'emit.js')
        run('cc', 'host.c', 'fold.o', *FLAGS, '-o', 'app')
        row['clean'] = time.perf_counter_ns() - start
        direct_check(digest)
        linked_check()
    elif lane == 'c':
        row['clean'], _ = measure('cc', 'fold.c', 'host.c', *FLAGS, '-o', 'app')
    elif lane == 'rust':
        row['clean'], _ = measure(*RUST, 'fold.rs', '-o', 'app')
    else:
        row['clean'], _ = measure('node', *cli)
    if not measured:
        check_app(want)
        return
    row['cold'] = []
    for _ in range(9):
        elapsed, p = measure('./app')
        assert (p.stdout, p.stderr) == (b'179700\n', b'')
        row['cold'].append(elapsed)
    run('strace', '-f', '-e', 'trace=process', '-o', 'trace', './app')
    trace = Path('trace').read_text()
    assert trace.count('execve(') == 1 and not re.search(r'(clone3?|v?fork)\(', trace)
    p = run(probe)
    assert p.stdout == b'179700\n'
    row['leafKiB'] = int(p.stderr)
    if lane == 'direct':
        row['nodeBase'], _ = measure('node', '-e', '')
        Path('fold.o').unlink()
        row['nodeObject'], _ = measure('node', HERE/'emit.js')
        direct_check(digest)
        row['hostObject'], _ = measure('cc', '-c', 'host.c')
        row['link'], _ = measure('cc', 'host.o', 'fold.o', *FLAGS, '-o', 'split')
        assert Path('app').read_bytes() == Path('split').read_bytes()
        row.update(json.loads(run('node', HERE/'phases.js', 'direct').stdout))
    if lane == 'c':
        for key, flags in [('syntax',['-fsyntax-only']), ('assembly',['-S']), ('objects',['-c'])]:
            row[key], _ = measure('cc', *flags, 'fold.c', 'host.c')
        row['link'], _ = measure('cc','fold.o','host.o',*FLAGS,'-o','split')
    if lane in ('rust','cli'):
        if lane == 'cli':
            Path('app').unlink()
            run('node', '-r', HERE/'capture.js', *cli)
            row.update(json.loads(run('node', HERE/'phases.js', 'rust').stdout))
            row['version'], _ = measure('rustc', '-vV')
            row['cliCheck'], _ = measure('node', CLI, 'check', 'fold.runelle')
        src = 'main.rs' if lane == 'cli' else 'fold.rs'
        for output in ['metadata','mir','obj']:
            row[output], _ = measure(*RUST, src, '--emit='+output)
        row['rustc'], _ = measure(*RUST, src, '-C', 'linker='+str(probe), '-o','split')
        row['link'] = int(Path('link.ns').read_text())
    return row


def main():
    if not __debug__:
        raise RuntimeError('Python assertions required')
    assert platform.system() == 'Linux' and platform.machine() == 'x86_64'
    rng = random.Random(155)
    lanes = ['direct','cli','rust','c']
    report = {'python': platform.python_version(), 'kernel': platform.release(), 'cpu': next(s.split(':')[-1].strip()
              for s in Path('/proc/cpuinfo').read_text().splitlines() if s.startswith('model name')),
              'versions': {cmd:run(cmd,'--version').stdout.decode().splitlines()[0]
                           for cmd in ['node','cc','ld','rustc','strace']}, 'rounds':[]}
    with tempfile.TemporaryDirectory() as tmp:
        probe = Path(tmp)/'cc'
        run('/usr/bin/cc','-O2',HERE/'probe.c','-o',probe)
        for i, case in enumerate(CASES + [CASES[0]]*7):
            rng.shuffle(lanes)
            result = {}
            for lane in lanes:
                with tempfile.TemporaryDirectory(dir=tmp) as d:
                    with chdir(d):
                        result[lane] = trial(lane, case, probe, i >= len(CASES))
            if i >= len(CASES):
                report['rounds'].append(result)
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
