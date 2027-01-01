"""Linux x86-64 Stage-6 loop diagnostic. Only pass locally built trusted compilers."""
import argparse
import hashlib
import json
import os
import platform
from pathlib import Path
import random
import re
import statistics
import subprocess
import tempfile
import time

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
RUNTIME = ROOT / 'bootstrap/linux/x64/stage6/runtime-stage6-vheap.c'
AUDIO = ROOT / 'stdlib/stage6/audio_dsp.runelle'
KERNELS = ['squared_error', 'count_events', 'dsp_rms_f64']
CFLAGS = ['-std=c11', '-Wall', '-Wextra', '-Werror', '-O3', '-ffp-contract=off']
RFLAGS = ['--crate-type', 'lib', '-C', 'opt-level=3', '-C', 'panic=abort', '--emit', 'obj']


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run(*cmd, expected=0):
    start = time.monotonic_ns()
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
    elapsed = time.monotonic_ns() - start
    if r.returncode != expected:
        raise RuntimeError(f'{cmd}: exit {r.returncode} expected {expected} {r.stderr}')
    return elapsed, r.stdout.strip()


def build(tmp, compilers):
    runtime, driver = tmp / 'runtime.o', tmp / 'driver.o'
    common = {
        'runtime': run('gcc', '-std=c11', '-O2', '-DR6_NO_MAIN', '-c', RUNTIME, '-o', runtime)[0],
        'driver': run('gcc', *CFLAGS, '-c', HERE / 'driver.c', '-o', driver)[0],
    }
    builds = {}
    for name, compiler in compilers.items():
        exe = tmp / name
        obj = tmp / f'{name}.o'
        objects = [obj]
        if name == 'GCC':
            compile_ns, _ = run('gcc', *CFLAGS, '-c', HERE / 'control.c', '-o', obj)
        elif name == 'Rust':
            compile_ns, _ = run('rustc', *RFLAGS, HERE / 'control.rs', '-o', obj)
        else:
            audio = tmp / f'{name}-audio.o'
            objects.append(audio)
            compile_ns, _ = run(compiler, HERE / 'kernels.runelle', '--lib', '-o', obj)
            compile_ns += run(compiler, AUDIO, '--lib', '-o', audio)[0]
        link_ns, _ = run('gcc', '-no-pie', '-Wl,-z,noexecstack', driver, runtime,
                         *objects, '-lm', '-o', exe)
        size = {row[3]:int(row[1], 16) for line in run('nm', '-S', exe)[1].splitlines()
                if len(row := line.split()) == 4 and row[3] in KERNELS}
        profile = {}
        for k in KERNELS:
            listing = run('objdump', '-d', '--no-show-raw-insn', '--disassemble=' + k, exe)[1]
            if f'<{k}>:' not in listing:
                raise RuntimeError(f'Missing kernel {k} in {name}')
            ops = re.findall(r'^\s*[0-9a-f]+:\s+(\w+)', listing, re.MULTILINE)
            profile[k] = dict(symbol_bytes=size[k], instructions=len(ops),
                              calls=ops.count('call'), jumps=sum(x.startswith('j') for x in ops))
        for case, code in enumerate([2, 2, 2, 3, 3, 3]):
            run(exe, str(case), expected=code)
        builds[name] = {
            'compile_ns': compile_ns, 'link_ns': link_ns,
            'compiler_sha256': digest(compiler) if compiler else None,
            'objects': [digest(p) for p in objects], 'exe_bytes': exe.stat().st_size,
            'trap_checks': 6, 'static': profile,
        }
    return common, builds


def compare(tmp, names, trials):
    rng = random.Random(381 + trials)
    results = []
    for trial in range(trials):
        seed = str(rng.randrange(1, 2**32))
        for workload in rng.sample(KERNELS, len(KERNELS)):
            expected = None
            for name in rng.sample(names, len(names)):
                exe = tmp / name
                startup, _ = run(exe)
                wall, output = run(exe, str(KERNELS.index(workload)), seed)
                units, checksum, setup, warmup, compute = map(int, output.split())
                if expected is not None and expected != (units, checksum):
                    raise RuntimeError(f'{name}: {workload} corpus or checksum differs')
                expected = units, checksum
                results.append(dict(trial=trial, seed=seed, workload=workload, name=name,
                                    units=units, checksum=str(checksum), startup_ns=startup,
                                    wall_ns=wall, setup_ns=setup, warmup_check_ns=warmup,
                                    compute_ns=compute, ns_per_element=compute / units))
    return results


def summarize(rows, names):
    out = {}
    for k in KERNELS:
        out[k] = {}
        for name in names:
            subset = [r for r in rows if r['name'] == name and r['workload'] == k]
            ns = [r['ns_per_element'] for r in subset]
            if name == 'base':
                base = ns
            out[k][name] = dict(median=statistics.median(ns), low=min(ns), high=max(ns),
                                startup_ms=statistics.median(r['startup_ns'] for r in subset) / 1e6,
                                wins_vs_base=sum(x < y for x, y in zip(ns, base)),
                                paired_ratio=statistics.median(x / y for x, y in zip(ns, base)))
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('baseline', type=Path)
    parser.add_argument('candidate', type=Path, nargs='?')
    parser.add_argument('--trials', type=int, choices=[6, 12], default=6)
    args = parser.parse_args()
    if platform.system() != 'Linux' or platform.machine() != 'x86_64':
        parser.error('Requires Linux x86-64')
    compilers = {'base': args.baseline.resolve()}
    if args.candidate:
        compilers['candidate'] = args.candidate.resolve()
    compilers.update(GCC=None, Rust=None)
    cpu = next(x.split(':', 1)[1].strip() for x in Path('/proc/cpuinfo').read_text().splitlines()
               if x.startswith('model name'))
    files = [AUDIO, RUNTIME, *(HERE / f for f in ['kernels.runelle', 'control.c', 'control.rs',
                                                  'driver.c', 'run.py'])]
    report = dict(cpu=cpu, kernel=platform.release(), affinity=sorted(os.sched_getaffinity(0)),
                  gcc=run('gcc', '--version')[1].splitlines()[0], rustc=run('rustc', '-V')[1],
                  cflags=CFLAGS, rustflags=RFLAGS,
                  sources={str(p.relative_to(ROOT)): digest(p) for p in files})
    with tempfile.TemporaryDirectory(prefix='rc6-loop-bench-') as directory:
        tmp = Path(directory)
        report['common_compile_ns'], report['builds'] = build(tmp, compilers)
        report['rows'] = compare(tmp, list(compilers), args.trials)
    report['summary'] = summarize(report['rows'], compilers)
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
