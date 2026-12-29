import csv
import sys
import json
from pathlib import Path
from statistics import median

directory = Path(sys.argv[1]) if len(sys.argv)>1 else Path(__file__).parent
for path in sorted(directory.glob('*.csv')):
    if path.stem not in ('quick', 'confirm'):
        continue
    meta = json.loads(path.with_suffix('.json').read_text())
    rounds = meta['rounds']
    rows = list(csv.DictReader(path.open()))
    last_use = 'forwardBase' in meta
    sources = ['statistics', 'meter'] + (['scan'] if last_use else [])
    assert len(rows) == rounds * 4 * len(sources)
    for src in sources:
        base = 'forward' if last_use and src != 'statistics' else 'generation'
        candidate = 'last-use' if last_use else 'forward'
        assert meta[src]['checks'] == 1152
        for idx, mode in enumerate(('call', 'full')):
            pairs = []
            for i in range(1, rounds + 1):
                batch = [r for r in rows if r['source']==src and r['mode']==mode and int(r['round'])==i]
                assert sorted(int(r['order']) for r in batch) == [0,1]
                assert len({r['calls'] for r in batch}) == 1
                assert {int(r['checksum']) for r in batch} == {meta[src]['sums'][idx]}
                data = {r['implementation']: int(r['elapsed_ns']) / int(r['calls']) for r in batch}
                pairs.append((data[base], data[candidate]))
            gains = [100*(1-b/a) for a,b in pairs]
            print(path.stem,src,mode,base,candidate,*(round(median(v),1) for v in zip(*pairs)),
                  round(median(gains),2),sum(v>0 for v in gains),'/',rounds)
