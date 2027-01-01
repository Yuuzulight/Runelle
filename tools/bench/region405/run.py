"""Linux x64 only. Use trusted, locally bootstrapped Stage-6 compilers."""
import argparse
import csv
import hashlib
import json
import os
from pathlib import Path
import platform
import random
import statistics
import subprocess
import tempfile
import time

HERE = Path(__file__).resolve().parent
SOURCE = HERE.parent / 'stage6-bench.mjs'
RT = HERE.parents[2] / 'bootstrap/linux/x64/stage6/runtime-stage6-vheap.c'
C = ['gcc', '-std=c11', '-O3', '-Wall', '-Wextra', '-Werror']
RUST = ['rustc', '--crate-type', 'lib', '--emit', 'obj', '-C', 'opt-level=3', '-C', 'panic=abort']
LINK = ['gcc', '-no-pie', '-Wl,-z,noexecstack']
PIN = {'runelleSrc': '511b89f9bbabf4b4d75879caeef4880d74d5dfede35f7f5fb4ebd1a75a3b30ed',
       'cSrc': '570fbe67b31e08fb36a4fab3a6ad5a496adb215533661249fe2dd8d99159b228'}


def extract(tmp):
    script = SOURCE.read_text()
    arg = script.split('const PARSE_ARG_RUNELLE = `')[1].split('`')[0]
    section = script.split("name: 'region_scratch_loop'")[1]
    for key, name in [('runelleSrc', 'scratch.runelle'), ('cSrc', 'original.c')]:
        source = section.split(key + ': `')[1].split('`')[0]
        body = source.replace('${PARSE_ARG_RUNELLE}', arg).replace('\\\\', '\\')
        if hashlib.sha256(body.encode()).hexdigest() != PIN[key]:
            raise ValueError('Review changed original fixture before benchmarking')
        (tmp / name).write_text(body)


def sha(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()


def execute(*args, status=0):
    start = time.monotonic_ns()
    r = subprocess.run(args, text=True, capture_output=True, timeout=60)
    wall = time.monotonic_ns() - start
    if r.returncode != status:
        raise RuntimeError(f'{args[0]} returned {r.returncode}, expected {status}: {r.stderr}')
    return wall, r.stdout.strip()


def build(tmp, compilers):
    extract(tmp)
    runtime = tmp / 'runtime.o'
    entry, audit = tmp / 'entry.o', tmp / 'audit.o'
    execute('gcc', '-std=c11', '-O2', '-c', RT, '-o', runtime)
    for name in ['entry', 'audit']:
        execute(*C, '-c', HERE / (name + '.c'), '-o', tmp / (name + '.o'))
    commands = {n: [path, tmp / 'scratch.runelle'] for n, path in compilers.items()}
    commands['malloc'] = [*C, '-c', tmp / 'original.c']
    for mode in ['region', 'stack']:
        commands['GCC_' + mode] = [*C, *(['-DREGION'] if mode == 'region' else []),
                                   '-c', HERE / 'peer.c']
        commands['Rust_' + mode] = [*RUST, *(['--cfg', 'region'] if mode == 'region' else []),
                                    HERE / 'peer.rs']
    report = {}
    for name, command in commands.items():
        obj = tmp / (name + '.o')
        exe = tmp / name
        compile_ns, _ = execute(*command, '-o', obj)
        parts = [] if name == 'malloc' else [audit, runtime, '-Wl,--wrap=runelle_stage6_entry']
        if name not in compilers and name != 'malloc':
            parts.append(entry)
        link_ns, _ = execute(*LINK, obj, *parts, '-o', exe)
        symbols = execute('nm', '-S', exe)[1]
        if name != 'malloc' and ' T __wrap_runelle_stage6_entry' not in symbols:
            raise RuntimeError('missing handle audit')
        fn = 'scratch_step' if name in compilers else 'scratch_step_c' if name == 'malloc' else 'peer_total'
        size = next(int(line.split()[1], 16) for line in symbols.splitlines() if line.endswith(' ' + fn))
        report[name] = dict(object_sha256=sha(obj), exe_bytes=exe.stat().st_size,
                            compile_ns=compile_ns, link_ns=link_ns, symbol=fn, symbol_bytes=size)
    return report


# Only the independent oracle uses periodicity. Each native executable runs
# every iteration with its own original seed, i.e. k = 0 through n - 1.
PREFIX = [0]
for seed in range(1024):
    PREFIX.append(PREFIX[-1] + sum((seed + 7*i) ^ (13*i) for i in range(32)))


def observe(exe, n):
    wall, out = execute(exe, str(n))
    total, inner = map(int, out.split())
    if total != (n // 1024) * PREFIX[-1] + PREFIX[n % 1024] or inner < 0:
        raise ValueError(f'{exe.name}: incorrect output at {n}')
    return total, inner, wall


def measure(tmp, names, trials, output):
    for name in names:
        if name != 'malloc':
            execute(tmp / name, '9223372036854775808', status=3)
        for n in [0, 1, 2, 31, 32, 1023, 1024, 1025, 8192]:
            observe(tmp / name, n)
    rng = random.Random(40500 + trials)
    rows = []
    for trial in range(trials):
        sizes = dict(quick=80000, full=1000000, varying=rng.randrange(50000, 150001))
        for label in rng.sample(list(sizes), len(sizes)):
            n = sizes[label]
            for name in rng.sample(names, len(names)):
                _, _, zero_wall = observe(tmp / name, 0)
                total, inner, wall = observe(tmp / name, n)
                rows.append(dict(trial=trial, case=label, name=name, n=n, total=total,
                                 zero_wall_ns=zero_wall, compute_ns=inner, wall_ns=wall))
    with (output / 'raw.csv').open('w') as f:
        writer = csv.DictWriter(f, rows[0].keys(), lineterminator='\n')
        writer.writeheader()
        writer.writerows(rows)
    for label in ['quick', 'full', 'varying']:
        values = {name: [r['compute_ns']/r['n'] for r in rows if r['name']==name and r['case']==label]
                  for name in names}
        for name, times in values.items():
            ratios = [x/y for x, y in zip(values['candidate'], times)]
            print(label, name, 'ns/step %.3f [%.3f, %.3f]' %
                  (statistics.median(times), min(times), max(times)), 'candidate wins',
                  sum(x < 1 for x in ratios), 'paired ratio %.4f' % statistics.median(ratios))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    for name in ['base', 'candidate', 'output']:
        p.add_argument(name, type=Path)
    p.add_argument('--trials', type=int, choices=[6, 12], default=6)
    p.add_argument('--build-only', action='store_true')
    args = p.parse_args()
    if platform.system() != 'Linux' or platform.machine() != 'x86_64':
        p.error('Linux x86-64 only')
    compilers = {k: getattr(args, k).resolve() for k in ['base', 'candidate']}
    args.output.mkdir(exist_ok=False)
    cpu = next(x.split(':', 1)[1].strip() for x in Path('/proc/cpuinfo').read_text().splitlines()
               if x.startswith('model name'))
    with tempfile.TemporaryDirectory(prefix='scratch405-') as folder:
        tmp = Path(folder)
        builds = build(tmp, compilers)
        files = [RT, SOURCE, Path(__file__), *sorted(HERE.glob('*.c')), HERE / 'peer.rs']
        info = dict(cpu=cpu, kernel=platform.release(), affinity=sorted(os.sched_getaffinity(0)),
                    gcc=execute('gcc','--version')[1].splitlines()[0], rustc=execute('rustc','-V')[1],
                    cflags=C, rustflags=RUST, compiler_sha256={k:sha(v) for k,v in compilers.items()},
                    source_sha256={f.name:sha(f) for f in files}, fixture_sha256=PIN, builds=builds)
        (args.output / 'build.json').write_text(json.dumps(info, indent=2) + '\n')
        if not args.build_only:
            measure(tmp, list(builds), args.trials, args.output)


if __name__ == '__main__':
    main()
