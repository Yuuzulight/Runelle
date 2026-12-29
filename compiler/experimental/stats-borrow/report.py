"""Audit matched rounds and report median ns, paired time savings and wins."""
import csv
from pathlib import Path
from statistics import median

for path in sorted(Path(__file__).parent.glob('borrow-*.csv')):
    print(path.name)
    n = 7 if 'quick' in path.name else 12
    with path.open() as stream:
        rows = list(csv.DictReader(stream))
    assert len(rows) == n * 24
    for group in ['small', 'middle', 'large']:
        for mode in ['call', 'full']:
            times = {key: [] for key in ('direct', 'borrow', 'c', 'rust')}
            gains = []
            for i in range(1, n+1):
                pair = [r for r in rows if r['group'] == group and
                        r['mode'] == mode and int(r['round']) == i]
                assert sorted(int(r['order']) for r in pair) == list(range(4))
                assert len({r['checksum'] for r in pair}) == 1
                by_name = {r['implementation']: r for r in pair}
                assert by_name.keys() == times.keys()
                assert by_name['direct']['calls'] == by_name['borrow']['calls']
                for key, r in by_name.items():
                    value = int(r['elapsed_ns']) / int(r['calls'])
                    assert abs(value - float(r['ns_per_call'])) < .00051
                    times[key].append(value)
                gains.append(100 * (1 - times['borrow'][-1]/times['direct'][-1]))
            print(group, mode, *(round(median(v), 1) for v in times.values()),
                  round(median(gains), 2), sum(g > 0 for g in gains), '/', n)
