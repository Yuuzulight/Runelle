"""Summarize per-round costs in ms. The first build includes batch startup."""
import json
import statistics as stats
import sys

rows = json.load(sys.stdin)['rounds']


def show(name, values):
    print(f'{name:35} {stats.median(values):9.3f} [{min(values):.3f}, {max(values):.3f}]')


def costs(row, n):
    builds = row['builds']
    return (sum(builds[:n])+row.get('setup', 0)
            + (row.get('shutdown', 0) if n == len(builds) else 0))/1e6/n


for lane in rows[0]:
    samples = [r[lane] for r in rows]
    show(lane+' warm', [stats.median(r['builds'][1:])/1e6 for r in samples])
    for n in [1, 2, 3, 6]:
        show(f'{lane} average through {n}', [costs(r,n) for r in samples])
for key in ['setup','shutdown','readyKiB','nodePeakKiB']:
    show(key, [r['batch'][key]/(1 if key.endswith('KiB') else 1e6) for r in rows])
show('paired six-build savings, %',
     [100*(1-costs(r['batch'],6)/costs(r['fresh'],6)) for r in rows])
