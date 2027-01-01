"""Independent event-only stress diagnostic. Primary harness stays untouched."""
import hashlib
import json
from pathlib import Path
import random
import shutil
import statistics
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import run


def driver():
    text = (run.HERE / 'driver.c').read_text()
    edits = [
        ('static uint64_t prepare(int kind, uint32_t seed)',
         'static uint64_t prepare(int kind, uint32_t seed, int mode)'),
        ('if (argc != 3) return 1;', 'if (argc != 4) return 1;'),
        ('prepare(kind, seed)', 'prepare(kind, seed, atoi(argv[3]))'),
        ('s->h = r6_alloc', '''s->required = 1;
        s->forbidden = 0;
        s->h = r6_alloc'''),
        ('uint8_t x = next(&seed) >> 24;', '''uint8_t x = next(&seed) >> 24;
            if (mode == 0) x &= 254;
            if (mode == 1) x |= 1;'''),
    ]
    for before, after in edits:
        if text.count(before) != 1:
            raise RuntimeError('Unexpected driver revision')
        text = text.replace(before, after)
    return text


def main():
    if len(sys.argv) not in (3, 4) or (len(sys.argv) == 4 and sys.argv[3] not in ('6', '12')):
        sys.exit('Usage: python3 selectivity.py BASE_RC6 NEW_RC6 [6|12]')
    trials = int(sys.argv[3]) if len(sys.argv) == 4 else 6
    compilers = {'base': Path(sys.argv[1]), 'candidate': Path(sys.argv[2]),
                 'GCC': None, 'Rust': None}
    primary = json.loads(Path(__file__).with_name('confirm.json').read_text())
    rng = random.Random(386 if trials == 6 else 398)
    modes = ['none', 'all', 'random_bit']
    rows = []
    with tempfile.TemporaryDirectory(prefix='events-') as folder:
        tmp = Path(folder)
        for name in ['kernels.runelle', 'control.c', 'control.rs']:
            shutil.copy(run.HERE / name, tmp)
        source = driver()
        (tmp / 'driver.c').write_text(source)
        run.HERE = tmp
        _, builds = run.build(tmp, compilers)
        for name, build in builds.items():
            if build['objects'] != primary['builds'][name]['objects']:
                raise RuntimeError(f'Different kernel object(s) for {name}')
        for trial in range(trials):
            seed = str(rng.randrange(1, 2**32))
            for mode in rng.sample(modes, len(modes)):
                expected = None
                for name in rng.sample(list(compilers), len(compilers)):
                    _, out = run.run(tmp / name, '1', seed, str(modes.index(mode)))
                    count, digest, _, _, ns = map(int, out.split())
                    if expected is not None and expected != (count, digest):
                        raise RuntimeError('Peer disagreement')
                    expected = count, digest
                    rows.append(dict(trial=trial, seed=seed, mode=mode, name=name,
                                     units=count, checksum=str(digest), compute_ns=ns))
    summary = {}
    for mode in modes:
        values = {n: [r['compute_ns'] / r['units'] for r in rows
                      if r['mode'] == mode and r['name'] == n] for n in compilers}
        ratios = [x / y for x, y in zip(values['candidate'], values['base'])]
        summary[mode] = dict(medians={k: statistics.median(v) for k, v in values.items()},
                             wins=sum(x < 1 for x in ratios), ratio=statistics.median(ratios))
    print(json.dumps(dict(driver_sha256=hashlib.sha256(source.encode()).hexdigest(),
                          builds=builds, rows=rows, summary=summary), indent=2))


if __name__ == '__main__':
    main()
