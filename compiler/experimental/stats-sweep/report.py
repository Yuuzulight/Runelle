"""Audit balanced orders and compute within-round statistics on the recorded sweep."""
import csv
import json
import sys
from pathlib import Path
from statistics import median

root = Path(__file__).parent
prefix = 'empty' if '--empty' in sys.argv else 'sweep'
meta = json.loads((root/(prefix+'.json')).read_text())
sizes = meta['sizes']
rounds = meta['rounds']
with (root/(prefix+'.csv')).open() as stream:
    data = list(csv.DictReader(stream))
with (root/'checks.csv').open() as stream:
    checks = list(csv.DictReader(stream))
timed = [0] if prefix == 'empty' else sizes
assert len(data) == rounds*len(timed)*2*2*4
assert len(checks) == len(sizes)*12*2
print('program bytes mode #199_ns #201_ns paired_delta_ns savings_pct wins/rounds')
for src in ['meter', 'scan']:
    assert meta[src]['native'] == 2*meta[src]['oracle'] == len(sizes)*12*16*2
    assert sum(int(r['limit_count']) for r in checks if r['source']==src) == meta[src]['limits']
    for n in timed:
        records = [r for r in checks if r['source']==src and int(r['bytes'])==n]
        assert sorted(int(r['row']) for r in records) == list(range(12))
        for mode in ['prepared','full']:
            sums = sum(int(r['spent']) + len(r['output']) +
                       (sum(r['output'].encode()) if mode=='full' else ord(r['output'][0]))
                       for r in records)
            pairs = []
            for i in range(1,rounds+1):
                sample = [r for r in data if r['source']==src and r['mode']==mode
                          and int(r['bytes'])==n and int(r['round'])==i]
                assert [int(r['order']) for r in sample] == list(range(4))
                labels = [r['variant'] for r in sample]
                assert labels == labels[::-1] and set(labels)=={'forward','last-use'}
                assert {int(r['checksum']) for r in sample} == {sums}
                assert len({r['calls'] for r in sample}) == 1
                pairs.append(tuple(sum(int(r['elapsed_ns']) for r in sample if r['variant']==v)
                                   / (2*int(sample[0]['calls'])) for v in ['forward','last-use']))
            gain = [100*(1-b/a) for a,b in pairs]
            print(src,n,mode,*(round(median(x),1) for x in zip(*pairs)),
                  round(median(b-a for a,b in pairs),1),round(median(gain),2),
                  str(sum(g>0 for g in gain))+'/'+str(rounds))
