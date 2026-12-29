"""Check archived per-routine counter invariants and paired records."""
import csv
import json
from pathlib import Path
from statistics import median

root = Path(__file__).resolve().parent

def rows(name):
    with (root / name).open() as f:
        return list(csv.DictReader(f))

def trace(name):
    data = rows(name)
    values = {(r['fixture'], r['routine']): r for r in data}
    assert len(values) == len(data)
    for fixture in ['empty', 'binary', 'digits']:
        for field in list(data[0])[2:]:
            assert int(values[fixture, 'total'][field]) == sum(
                int(r[field]) for r in data
                if r['fixture'] == fixture and r['routine'] != 'total')
    return values

base = trace('direct-loads-trace.csv')
trial = trace('project-trace.csv')
assert base.keys() == trial.keys()
for k, r in base.items():
    for field in ['calls', 'branches', 'fuelChecks', 'stackVectorStores', 'bytesRead', 'pushLaneTests']:
        assert r[field] == trial[k][field]
for fixture in ['binary', 'digits']:
    def argument_bytes(data):
        r = data[fixture, 'readNext']
        return 16*int(r['argumentVectorLoads']) + 4*int(r['argumentWordLoads'])
    print(fixture, 'argument bytes in readNext', argument_bytes(base), argument_bytes(trial))

meta = json.loads((root / 'project-quick.json').read_text())
prior = json.loads((root.parent / 'stats-bench/direct-confirm.json').read_text())
assert meta['object'] == prior['directObject']
assert meta['source'] == prior['source'] and meta['corpus'] == prior['corpus']
assert meta['records'] == 1728 and meta['projectionRecords'] == 576
data = rows('project-quick.csv')
assert len(data) == 7*3*2*4
arms = ['runelle', 'projection', 'c', 'rust']
print('group mode #185 trial C Rust median_paired_reduction_pct faster_pairs')
for group in ['small', 'middle', 'large']:
    for mode in ['call', 'full']:
        trials = []
        for i in range(1, 8):
            pair = {r['implementation']: r for r in data if
                    (r['group'], r['mode'], int(r['round'])) == (group, mode, i)}
            assert set(pair) == set(arms)
            assert len({r['checksum'] for r in pair.values()}) == 1
            assert pair['runelle']['calls'] == pair['projection']['calls']
            trials.append([int(pair[key]['elapsed_ns']) / int(pair[key]['calls']) for key in arms])
        deltas = [100*(1-p/b) for b,p,_,_ in trials]
        print(group, mode, *(round(median(col), 1) for col in zip(*trials)),
              round(median(deltas), 1), sum(x > 0 for x in deltas))
