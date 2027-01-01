"""Audit paired groups and print a Markdown table of per-cell estimates."""
import csv
import json
from pathlib import Path
from statistics import median
import sys

folder = Path(sys.argv[1])
rounds = json.loads((folder / 'build.json').read_text())['trials']
with (folder / 'raw.csv').open() as f:
    rows = list(csv.DictReader(f))
names = ['base', 'candidate', 'GCC', 'Rust']
if len(rows) != 27 * rounds * len(names):
    raise ValueError('Wrong sample count')
print('| Size | Match | R4 | New | GCC | Rust | vs R4 |')
print('|---|---|---:|---:|---:|---:|---:|')
for size in ['short', 'medium', 'long']:
    wins = dict.fromkeys(names, 0)
    for rate in [0, 1, 10, 50, 90, 99, 100, 101, 102]:
        cells = [r for r in rows if r['size'] == size and int(r['rate']) == rate]
        times = {n: [] for n in names}
        for trial in range(rounds):
            paired = [r for r in cells if int(r['trial']) == trial]
            if sorted(r['compiler'] for r in paired) != sorted(names):
                raise ValueError('Missing or duplicate peer')
            if len({(r['seed'], r['bytes'], r['matches'], r['digest'], r['calls'])
                    for r in paired}) != 1:
                raise ValueError('Mismatch within pair')
            for r in paired:
                times[r['compiler']].append(int(r['compute_ns']) / int(r['bytes']))
        label = {101: 'blocks', 102: 'alternating'}.get(rate, f'{rate}%')
        values = [size, label, *(f'{median(v):.3f}' for v in times.values())]
        for name in names:
            ratios = [x/y for x, y in zip(times['candidate'], times[name])]
            won = sum(x < 1 for x in ratios)
            if name != "candidate":
                wins[name] += won
            if name == 'base':
                values.append(f'{(median(ratios)-1)*100:+.1f}% ({won}/{rounds})')
        print('| ' + ' | '.join(values) + ' |')
    del wins['candidate']
    print(size, 'paired wins', wins, 'of', rounds*9, file=sys.stderr)
