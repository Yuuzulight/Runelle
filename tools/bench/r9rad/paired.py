"""Pair two trusted local compilers and frozen R5 peers on the original datasets."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import random
from statistics import median
import sys
import tempfile

REV = 'efa0cad18184b7f8f891e2ee9ebaf85c07c49106'
FROZEN = {
    6: ('pilot.json', 'a9184772a7b92720f1c4ad2da9d5ce331a96b42d8e07d287e5bd4989b844d9bd'),
    12: ('confirm.json', 'f4403f0c2b71776b3afafdb0e3a94597d16091d86f0b0f09cc6cb2441a1fcc16'),
}
PEERS = ['Runelle', 'candidate', 'GCC', 'Rust']


def load_suite(folder, trials):
    name, expected = FROZEN[trials]
    raw = (folder / name).read_bytes()
    if hashlib.sha256(raw).hexdigest() != expected:
        raise ValueError('Use frozen R5 results from ' + REV)
    ref = json.loads(raw)
    for rel, want in ref['sources'].items():
        if hashlib.sha256((folder.parents[2] / rel).read_bytes()).hexdigest() != want:
            raise ValueError('Changed source: ' + rel)
    sys.path.insert(0, str(folder))
    import compare
    return compare, ref


def build(suite, ref, group, base, candidate, tmp, rng, report):
    # Original three-peer compilation, link, correctness and trap probes.
    suite.build(group, base, tmp, rng, report)
    records = report['builds'][group]
    expected = '4060ae3bc25e39edeb3f0e559cb98484b26adcc9b080ceb548b1f58e76d30b8a' if group == 'matrix' else ref['builds'][group]['Runelle'][0]['sha']
    if records['Runelle'][0]['sha'] != expected:
        raise ValueError('Base object differs from R9 for ' + group)
    module, symbols, _, traps = suite.GROUPS[group]
    src = suite.STD / (module + '.runelle')
    exe = tmp / (group + 'candidate')
    obj = exe.with_suffix('.o')
    driver = tmp / (group + '_driver.o')
    samples = records['candidate'] = []
    for _ in range(3):
        duration = suite.run(candidate, src, '--lib', '-o', obj)[0]
        link = suite.run('gcc', '-no-pie', '-Wl,-z,noexecstack', driver,
                         tmp/'runtime.o', obj, '-lm', '-o', exe)[0]
        samples.append(dict(compile_ns=duration, link_ns=link, sha=suite.digest(obj)))
    if len({r['sha'] for r in samples}) != 1:
        raise ValueError('Unstable candidate object for ' + group)
    report['profiles'][group]['candidate'] = {fn: suite.profile(exe, fn) for fn in symbols}
    suite.run(exe, 'check')
    for arg in traps:
        suite.run(exe, arg, expected=2)
    report['preflight'][group] = {'peers': PEERS, 'check': 0, **dict.fromkeys(traps, 2)}


def schedule(rng, trials):
    # Each cyclic block pairs every order with its reverse. Shuffle peer labels
    # independently per block. The pilot ends with one additional reverse pair.
    orders = []
    for _ in range(trials // 4):
        peers = rng.sample(PEERS, 4)
        for shift in range(4):
            orders.append([peers[(i + shift) % 4] for i in (0, 1, 3, 2)])
    if trials % 4:
        extra = rng.sample(PEERS, 4)
        orders.extend([extra, extra[::-1]])
    rng.shuffle(orders)
    return orders


def collect(suite, ref, tmp, trials, rng):
    cases = [(group, i, name) for group, (_, _, names, _) in suite.GROUPS.items()
             for i, name in enumerate(names)]
    inputs = {(r['trial'], r['case']): r for r in ref['rows'] if r['peer'] == 'Runelle'}
    orders = {name: schedule(rng, trials) for _, _, name in cases}
    rows = []
    for trial in range(trials):
        for group, index, name in rng.sample(cases, len(cases)):
            r = inputs[trial, name]
            for peer in orders[name][trial]:
                exe = tmp / (group + peer)
                startup, _ = suite.run(exe)
                wall, out = suite.run(exe, str(index), r['seed'])
                corpus, checksum, units, setup, warm, compute = out.split()
                if (corpus, checksum, int(units)) != (r['corpus'], r['checksum'], r['units']):
                    raise ValueError((name, trial, peer, 'R5 input/output mismatch'))
                if int(compute) <= 0:
                    raise ValueError('Empty measurement')
                rows.append(dict(trial=trial, case=name, peer=peer, seed=r['seed'],
                                 corpus=corpus, checksum=checksum, units=int(units),
                                 setup_ns=int(setup), warm_ns=int(warm), compute_ns=int(compute),
                                 startup_ns=startup, wall_ns=wall))
    return rows


def summarize(rows):
    result = {}
    for name in sorted({r['case'] for r in rows}):
        groups = {p: [r for r in rows if r['peer'] == p and r['case'] == name] for p in PEERS}
        result[name] = {}
        for peer, group in groups.items():
            ns = [r['compute_ns'] / r['units'] for r in group]
            ratios = [a['compute_ns'] / b['compute_ns']
                      for a, b in zip(groups['candidate'], group)]
            result[name][peer] = dict(ns=median(ns), low=min(ns), high=max(ns),
                                     candidate_ratio=median(ratios),
                                     candidate_wins=sum(x < 1 for x in ratios),
                                     startup_ns=median(r['startup_ns'] for r in group))
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ('suite', 'base', 'candidate', 'out'):
        parser.add_argument(arg, type=Path)
    parser.add_argument('--trials', type=int, choices=[6, 12], default=6)
    args = parser.parse_args()
    suite, ref = load_suite(args.suite.resolve(), args.trials)
    base, candidate = args.base.resolve(), args.candidate.resolve()
    rng = random.Random(51417 + args.trials)
    report = dict(frozen=REV, trials=args.trials, runner=suite.digest(Path(__file__)),
                  cpu=next(line.split(':', 1)[1].strip() for line in
                           Path('/proc/cpuinfo').read_text().splitlines() if line.startswith('model name')),
                  kernel=platform.release(), affinity=sorted(os.sched_getaffinity(0)),
                  gcc=suite.run('gcc', '--version')[1].splitlines()[0],
                  rust=suite.run('rustc', '-V')[1], cflags=suite.CFLAGS, rustflags=suite.RFLAGS,
                  base=suite.digest(base), candidate=suite.digest(candidate),
                  sources=ref['sources'].copy(), builds={}, common_ns={}, profiles={}, preflight={})
    with tempfile.TemporaryDirectory(prefix='r5pair-') as folder:
        tmp = Path(folder)
        report['common_ns']['runtime'] = suite.run('gcc', '-std=c11', '-O2', '-DR6_NO_MAIN',
                                                   '-c', suite.RUNTIME, '-o', tmp/'runtime.o')[0]
        for group in suite.GROUPS:
            build(suite, ref, group, base, candidate, tmp, rng, report)
        report['rows'] = collect(suite, ref, tmp, args.trials, rng)
        report['summary'] = summarize(report['rows'])
    args.out.write_text(json.dumps(report, indent=2) + '\n')


if __name__ == '__main__':
    main()
