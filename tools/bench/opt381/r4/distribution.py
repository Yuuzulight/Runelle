"""Run trusted Stage-6 builds on a held-out grid of event distributions."""
import argparse
import csv
import json
import os
from pathlib import Path
import platform
import random
import shutil
import sys
import tempfile

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import run

SIZES = ['short', 'medium', 'long']
RATES = [0, 1, 10, 50, 90, 99, 100, 101, 102]


def main():
    p = argparse.ArgumentParser(description=__doc__)
    for name in ['base', 'candidate', 'out']:
        p.add_argument(name, type=Path)
    p.add_argument('--trials', type=int, choices=[6, 12], default=6)
    args = p.parse_args()
    compilers = {k: getattr(args, k).resolve() for k in ['base', 'candidate']}
    compilers.update(GCC=None, Rust=None)
    args.out.mkdir(exist_ok=False)
    rng = random.Random(414000 + args.trials)
    with tempfile.TemporaryDirectory(prefix='rc6-event-grid-') as folder:
        tmp = Path(folder)
        for f in ['control.c', 'control.rs', 'kernels.runelle']:
            shutil.copy(HERE.parent / f, tmp)
        shutil.copy(HERE.parent / 'driver.c', tmp / 'original.c')
        shutil.copy(HERE.parent / 'dist394/events.c', tmp / 'driver.c')
        run.HERE = tmp
        common, builds = run.build(tmp, compilers)
        paths = [HERE.parent / 'dist394/events.c', Path(__file__), run.RUNTIME, run.AUDIO,
                 *(HERE.parent / f for f in ['control.c', 'control.rs', 'kernels.runelle',
                                             'driver.c', 'run.py'])]
        cpu = next(x.split(':', 1)[1].strip() for x in Path('/proc/cpuinfo').read_text().splitlines()
                   if x.startswith('model name'))
        meta = dict(cpu=cpu, kernel=platform.release(), affinity=sorted(os.sched_getaffinity(0)),
                    trials=args.trials, python=platform.python_version(), cflags=run.CFLAGS,
                    rustflags=run.RFLAGS, gcc=run.run('gcc', '--version')[1].splitlines()[0],
                    rustc=run.run('rustc', '-V')[1], common_compile_ns=common, builds=builds,
                    sources={str(f.relative_to(run.ROOT)): run.digest(f) for f in paths})
        (args.out / 'build.json').write_text(json.dumps(meta, indent=2) + '\n')
        cells = [(s, r) for s in SIZES for r in RATES]
        with (args.out / 'raw.csv').open('w') as f:
            w = csv.writer(f, lineterminator='\n')
            w.writerow('trial seed size rate compiler bytes matches digest calls setup_ns warmup_ns compute_ns wall_ns'.split())
            for trial in range(args.trials):
                seed = str(rng.randrange(1, 2**32))
                for size, rate in rng.sample(cells, len(cells)):
                    ref_case = None
                    for name in rng.sample(list(compilers), len(compilers)):
                        wall, out = run.run(tmp / name, seed, str(SIZES.index(size)), str(rate))
                        values = list(map(int, out.split()))
                        if len(values) != 7 or (ref_case and values[:4] != ref_case):
                            raise RuntimeError('Different outputs, lengths or selectivity')
                        ref_case = values[:4]
                        w.writerow([trial, seed, size, rate, name, *values, wall])
                f.flush()
                print('round', trial + 1, flush=True)


if __name__ == '__main__':
    main()
