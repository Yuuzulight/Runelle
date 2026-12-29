"""Audit matched rounds and report median ns, paired time savings and wins."""
import csv
import json
from pathlib import Path
from statistics import median

root = Path(__file__).parent
traces = []
for version in ('borrow', 'generation'):
    with (root / (version+'-trace.csv')).open() as stream:
        traces.append({r['fixture']: r for r in csv.DictReader(stream) if r['routine'] == 'total'})
for fixture in ('empty', 'binary', 'digits'):
    a, b = (trace[fixture] for trace in traces)
    assert all(a[field] == b[field] for field in ('calls', 'fuelChecks', 'bytesRead'))
    print(fixture, 'instructions saved', int(a['instructions'])-int(b['instructions']),
          'vector transfers saved', sum(int(a[k])-int(b[k]) for k in ('stackVectorLoads','stackVectorStores')))

previous = None
for campaign in ('quick', 'confirm'):
    path = root / ('generation-'+campaign+'.csv')
    with path.with_suffix('.json').open() as stream:
        meta = json.load(stream)
    assert meta['records'] == 1728 and meta['borrowRecords'] == meta['generationRecords'] == 576
    identity = [meta[k] for k in ('object','borrowObject','generationObject','source','corpus',
                                  'cpu','kernel','affinity','node','cc','rust','tools')]
    assert previous is None or previous == identity
    previous = identity
    print(path.name)
    n = 7 if 'quick' in path.name else 12
    with path.open() as stream:
        rows = list(csv.DictReader(stream))
    assert len(rows) == n * 30
    for group in ['small', 'middle', 'large']:
        for mode in ['call', 'full']:
            times = {key: [] for key in ('direct', 'borrow', 'generation', 'c', 'rust')}
            gains = []
            relative = []
            for i in range(1, n+1):
                pair = [r for r in rows if r['group'] == group and
                        r['mode'] == mode and int(r['round']) == i]
                assert sorted(int(r['order']) for r in pair) == list(range(5))
                assert len({r['checksum'] for r in pair}) == 1
                by_name = {r['implementation']: r for r in pair}
                assert by_name.keys() == times.keys()
                assert by_name['direct']['calls'] == by_name['borrow']['calls'] == by_name['generation']['calls']
                for key, r in by_name.items():
                    value = int(r['elapsed_ns']) / int(r['calls'])
                    assert abs(value - float(r['ns_per_call'])) < .00051
                    times[key].append(value)
                relative.append(100 * (1 - times['generation'][-1]/times['borrow'][-1]))
                gains.append(100 * (1 - times['generation'][-1]/times['direct'][-1]))
            print('generation/control ratios', *(round(median(a/b for a,b in zip(times['generation'],times[k])), 2)
                                                  for k in ('c','rust')))
            print(group, mode, *(round(median(v), 1) for v in times.values()),
                  round(median(gains), 2), sum(g > 0 for g in gains), '/', n, round(median(relative), 2), sum(g > 0 for g in relative))
