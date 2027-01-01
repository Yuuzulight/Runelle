"""Diagnostic only: compare each optimized matrix peer to its checked fallback."""
import json
import random
from statistics import median
import tempfile
from pathlib import Path
import sys
from compare import HERE, GROUPS, CFLAGS, RFLAGS, RUNTIME, digest, run, profile


def main():
    report = dict(builds={}, rows=[], summary={})
    ref = json.loads((HERE/'confirm.json').read_text())
    _, symbols, cases, traps = GROUPS['matrix']
    rng = random.Random(41792)
    with tempfile.TemporaryDirectory() as name:
        tmp = Path(name)
        run('gcc', '-std=c11', '-O2', '-DR6_NO_MAIN', '-c', RUNTIME, '-o', tmp/'rt.o')
        run('gcc', *CFLAGS, '-c', HERE/'matrix_driver.c', '-o', tmp/'driver.o')
        for peer, suffix in [('GCC', 'c'), ('Rust', 'rs')]:
            src = HERE/('matrix.' + suffix)
            text = src.read_text()
            # Only change the two fast calls to use the already tested guarded path.
            old, new = (', k, 0);', ', k, 1);') if peer == 'GCC' else ('::<false>', '::<true>')
            if text.count(old) != 2:
                raise ValueError('Recheck peer dispatch')
            forced = tmp/src.name
            forced.write_text(text.replace(old, new))
            for mode, path in [('fast', src), ('forced', forced)]:
                exe = tmp/(peer + mode)
                obj = exe.with_suffix('.o')
                flags = ['gcc', *CFLAGS, '-c'] if peer == 'GCC' else ['rustc', *RFLAGS]
                run(*flags, path, '-o', obj)
                if mode == 'fast' and digest(obj) != ref['builds']['matrix'][peer][0]['sha']:
                    raise ValueError('Changed baseline')
                run('gcc', '-no-pie', '-Wl,-z,noexecstack', tmp/'driver.o', tmp/'rt.o',
                    obj, '-lm', '-o', exe)
                run(exe, 'check')
                for arg in traps:
                    run(exe, arg, expected=2)
                report['builds'][exe.name] = dict(source=digest(path), obj=digest(obj),
                                                   symbols=[profile(exe, f) for f in symbols])
        for i, case in enumerate(cases):
            orders = [('fast','forced'), ('forced','fast')] * 3
            rng.shuffle(orders)
            for trial, order in enumerate(orders):
                expected = next(r for r in ref['rows'] if r['trial'] == trial and r['case'] == case)
                for peer in rng.sample(['GCC','Rust'], 2):
                    for mode in order:
                        out = run(tmp/(peer + mode), str(i), expected['seed'])[1].split()
                        if out[:3] != [expected['corpus'],expected['checksum'],str(expected['units'])]:
                            raise ValueError('Different data or output')
                        report['rows'].append(dict(case=case, peer=peer, trial=trial, mode=mode,
                                                   seed=expected['seed'], ns=int(out[-1]), units=int(out[2])))
            for peer in ['GCC','Rust']:
                fast, forced = [[r['ns']/r['units'] for r in report['rows']
                                 if (r['case'], r['peer'], r['mode']) == (case, peer, mode)]
                                for mode in ['fast', 'forced']]
                report['summary'][case + peer] = [median(fast), median(forced),
                                                  median(b/a for a,b in zip(fast, forced))]
    Path(sys.argv[1]).write_text(json.dumps(report, indent=2)+'\n')


if __name__ == '__main__':
    main()
