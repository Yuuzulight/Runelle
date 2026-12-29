"""Fixed, opt-in repeated-build study. Run with the same tools as study.py."""
import sys
sys.dont_write_bytecode = True
import hashlib
import json
import platform
import random
import select
import subprocess
import tempfile
from contextlib import chdir, contextmanager
from pathlib import Path
from time import perf_counter_ns as clock

from study import (CASES, FLAGS, HERE, RUST, check_app, direct_check,
                   linked_check, run, sources)

# Valid -> invalid -> overflow -> limit -> original -> overflow -> original.
# Every valid build changes the source relative to the last successful one.
ORDER = [0, None, 1, 2, 0, 1, 0]


def receive(proc, expected):
    if not select.select([proc.stdout], [], [], 10)[0]:
        raise TimeoutError('batch child did not respond')
    status, rss = proc.stdout.readline().split()
    assert status == expected
    return int(rss)


@contextmanager
def compiler(row):
    start = clock()
    proc = subprocess.Popen(['node', HERE/'batch.js'], stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE)
    try:
        row['readyKiB'] = receive(proc, b'ready')
        row['setup'] = clock()-start
        yield proc
        start = clock()
        proc.stdin.close()
        assert proc.wait(timeout=10) == 0
        row['shutdown'] = clock()-start
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()
        proc.stdout.close()
        proc.stdin.close()


def issue(proc, status):
    proc.stdin.write(b'\x01')
    proc.stdin.flush()
    return receive(proc, status)


def qualify():
    refs = []
    for count, seed, want, digest in CASES:
        sources(count, seed)
        assert run('node', HERE/'phases.js', 'reference').stdout.decode().strip() == want
        run('as', '--64', '-o', 'ref.o', 'ref.s')
        run('objcopy', '-O', 'binary', '-j', '.text', 'ref.o', 'ref.bin')
        refs.append(Path('ref.bin').read_bytes())
    return refs


def series(lane, row, refs, hashes, proc=None):
    direct = lane in ('fresh', 'batch')
    row['builds'] = []
    for index in ORDER:
        if index is None:
            if direct:
                Path('fold.runelle').write_text('system return add(true,1)')
                if proc:
                    issue(proc, b'Type')
                else:
                    error = run('node', HERE/'emit.js', status=1).stderr
                    assert b"code: 'Type'" in error
                assert not Path('fold.o').exists() and not Path('app').exists()
            continue
        count, seed, want, digest = CASES[index]
        sources(count, seed)
        Path('ref.bin').write_bytes(refs[index])
        start = clock()
        if direct:
            if proc:
                row['nodePeakKiB'] = issue(proc, b'ok')
            else:
                run('node', HERE/'emit.js')
            direct_check(digest)
            run('cc', 'host.c', 'fold.o', *FLAGS, '-o', 'app')
        elif lane == 'c':
            run('cc', 'fold.c', 'host.c', *FLAGS, '-o', 'app')
        else:
            extra = ['-C', 'incremental=cache'] if lane == 'rustIncremental' else []
            run(*RUST, 'fold.rs', *extra, '-o', 'app')
        row['builds'].append(clock()-start)
        if direct:
            linked_check()
            sha = hashlib.sha256(Path('app').read_bytes()).hexdigest()
            assert hashes.setdefault(str(index), sha) == sha
            Path('fold.o').unlink()
        check_app(want)
        Path('app').unlink()


def main():
    if not __debug__ or sys.argv[1:] not in ([], ['--confirm']):
        raise SystemExit('Use python3 repeated.py [--confirm]')
    assert platform.system() == 'Linux' and platform.machine() == 'x86_64'
    seed = 2027 if sys.argv[1:] else 2026
    rng = random.Random(seed)
    lanes = ['batch', 'fresh', 'c', 'rust', 'rustIncremental']
    data = {'order': ORDER, 'seed': seed, 'kernel': platform.release(),
            'python': platform.python_version(),
            'versions': {cmd:run(cmd,'--version').stdout.decode().splitlines()[0]
                         for cmd in ['node','cc','ld','rustc']},
            'linkedSHA256': {}, 'rounds': []}
    with tempfile.TemporaryDirectory() as tmp, chdir(tmp):
        refs = qualify()
        for _ in range(7):
            rng.shuffle(lanes)
            result = {}
            for lane in lanes:
                with tempfile.TemporaryDirectory() as work, chdir(work):
                    row = {}
                    if lane == 'batch':
                        with compiler(row) as proc:
                            series(lane, row, refs, data['linkedSHA256'], proc)
                    else:
                        series(lane, row, refs, data['linkedSHA256'])
                    result[lane] = row
            data['rounds'].append(result)
    print(json.dumps(data, indent=2))


if __name__ == '__main__':
    main()
