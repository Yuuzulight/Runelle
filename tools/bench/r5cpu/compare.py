"""Run only locally bootstrapped trusted R5 compilers on fixed modules."""
import argparse
import itertools
import json
import os
from pathlib import Path
import platform
import random
import re
from statistics import median
import sys
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
STD = ROOT / 'stdlib/stage6'
sys.path.insert(0, str(HERE.parent/'opt381'))
from run import run, digest, CFLAGS, RFLAGS, RUNTIME

PEERS = ['Runelle', 'GCC', 'Rust']
# module, symbols, scenarios, exit-2 cases
GROUPS = {
    'matrix': ('linalg', ['linalg_matvec', 'linalg_matmul'],
               ['matvec_odd', 'matvec_even', 'matmul_odd', 'matmul_even'], ['trap', 'wrap', 'shortmv']),
    'radix': ('sort', ['radix_sort_u64'], ['wide', 'narrow'], ['trap', 'negative', 'wrap']),
    'csv': ('csv', ['csv_count_rows'], ['plain', 'quoted'], []),
}


def profile(exe, fn):
    table = run('nm', '-S', '--defined-only', exe)[1]
    row = next(x.split() for x in table.splitlines() if x.endswith(' ' + fn))
    lo, size = [int(x, 16) for x in row[:2]]
    asm = run('objdump', '-d', '--no-show-raw-insn', f'--start-address={lo}',
              f'--stop-address={lo+size}', exe)[1]
    lines = re.findall(r'^\s*[0-9a-f]+:\s+(.+)$', asm, re.M)
    ops = [x.split()[0] for x in lines]
    if not lines or '<' + fn + '>:' not in asm:
        raise ValueError(fn)
    return dict(bytes=size, instructions=len(lines), calls=ops.count('call'),
                branches=sum(op.startswith('j') for op in ops),
                stack_mem=sum(bool(re.search(r'\(%r(?:bp|sp)[,)]', x)) for x in lines))


def build(group, rc6, tmp, rng, report):
    module, symbols, _, traps = GROUPS[group]
    src = STD/(module+'.runelle')
    c, rs, driver = [HERE/(group+s) for s in ['.c', '.rs', '_driver.c']]
    for path in [driver, c, rs, src]:
        report['sources'][str(path.relative_to(ROOT))] = digest(path)
    obj = tmp/(group + '_driver.o')
    report['common_ns'][group] = run('gcc', *CFLAGS, '-c', driver, '-o', obj)[0]
    record = report['builds'][group] = {p: [] for p in PEERS}
    for _ in range(3):
        for peer in rng.sample(PEERS, 3):
            exe = tmp/(group + peer)
            out = exe.with_suffix('.o')
            if peer == 'Runelle':
                duration = run(rc6, src, '--lib', '-o', out)[0]
            elif peer == 'Rust':
                duration = run('rustc', *RFLAGS, rs, '-o', out)[0]
            else:
                duration = run('gcc', *CFLAGS, '-c', c, '-o', out)[0]
            link = run('gcc', '-no-pie', '-Wl,-z,noexecstack', obj, tmp/'runtime.o',
                       out, '-lm', '-o', exe)[0]
            if record[peer] and record[peer][0]['sha'] != digest(out):
                raise ValueError('Unstable object for ' + group + peer)
            record[peer].append(dict(compile_ns=duration, link_ns=link, sha=digest(out)))
    report['profiles'][group] = {}
    for peer in PEERS:
        exe = tmp/(group + peer)
        report['profiles'][group][peer] = {s: profile(exe, s) for s in symbols}
        run(exe, 'check')
        for arg in traps:
            run(exe, arg, expected=2)


def measure(tmp, cases, trials, rng):
    # Balance every relative launch order within each scenario.
    orders = {case: list(itertools.permutations(PEERS)) * (trials // 6) for case in cases}
    for order in orders.values():
        rng.shuffle(order)
    for trial in range(trials):
        for group, index, name in rng.sample(cases, len(cases)):
            seed = str(rng.randrange(1, 2**32))
            reference = None
            for peer in orders[group, index, name][trial]:
                exe = tmp/(group + peer)
                startup, _ = run(exe)
                wall, output = run(exe, str(index), seed)
                corpus, checksum, units, setup, warm, compute = output.split()
                identity = (corpus, checksum, units)
                if reference is not None and identity != reference:
                    raise ValueError((name, seed, reference, identity))
                reference = identity
                if int(units) <= 0 or int(compute) <= 0:
                    raise ValueError('Empty measurement')
                yield dict(trial=trial, case=name, peer=peer, seed=seed, corpus=corpus,
                           checksum=checksum, units=int(units), setup_ns=int(setup),
                           warm_ns=int(warm), compute_ns=int(compute), wall_ns=wall,
                           startup_ns=startup)


def summarize(rows, cases):
    result = {}
    for _, _, name in cases:
        values = {p: [r['compute_ns']/r['units'] for r in rows
                      if r['case'] == name and r['peer'] == p] for p in PEERS}
        result[name] = {}
        for peer, ns in values.items():
            ratios = [a/b for a, b in zip(values['Runelle'], ns)]
            result[name][peer] = dict(ns=median(ns), low=min(ns), high=max(ns),
                                      ratio=median(ratios), runelle_wins=sum(x < 1 for x in ratios))
    return result


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('compiler', type=Path)
    p.add_argument('out', type=Path)
    p.add_argument('--trials', type=int, choices=[6, 12], default=6)
    args = p.parse_args()
    rc6 = args.compiler.resolve()
    rng = random.Random(417000 + args.trials)
    sources = [Path(__file__).resolve(), RUNTIME, HERE.parent/'opt381/run.py']
    report = dict(cpu=next(x.split(':', 1)[1].strip() for x in Path('/proc/cpuinfo').read_text()
                           .splitlines() if x.startswith('model name')),
                  kernel=platform.release(), affinity=sorted(os.sched_getaffinity(0)),
                  gcc=run('gcc', '--version')[1].splitlines()[0], rust=run('rustc', '-V')[1],
                  cflags=CFLAGS, rustflags=RFLAGS, compiler=digest(rc6),
                  sources={str(x.relative_to(ROOT)): digest(x) for x in sources},
                  builds={}, profiles={}, common_ns={})
    with tempfile.TemporaryDirectory(prefix='r5-cpu-') as folder:
        tmp = Path(folder)
        report['common_ns']['runtime'] = run('gcc', '-std=c11', '-O2', '-DR6_NO_MAIN',
                                             '-c', RUNTIME, '-o', tmp/'runtime.o')[0]
        for group in GROUPS:
            build(group, rc6, tmp, rng, report)
        cases = [(k, i, n) for k, (_, _, names, _) in GROUPS.items() for i, n in enumerate(names)]
        report['rows'] = list(measure(tmp, cases, args.trials, rng))
        report['summary'] = summarize(report['rows'], cases)
    args.out.write_text(json.dumps(report, indent=2) + '\n')


if __name__ == '__main__':
    main()
