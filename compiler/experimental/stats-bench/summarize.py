import csv, statistics, sys
from collections import defaultdict

for file in sys.argv[1:]:
    data=defaultdict(dict)
    with open(file) as f:
        for r in csv.DictReader(f):
            key=(r['group'],r['mode'],r['implementation'])
            data[key][int(r['round'])]=float(r['ns_per_call'])
    print(file,'median ns/input, median paired Runelle/peer and Runelle faster rounds')
    for group in ['small','middle','large']:
        for mode in ['call','full']:
            base=data[group,mode,'runelle']
            for impl in ['runelle','c','rust','interpreter']:
                peer=data[group,mode,impl]
                assert base.keys()==peer.keys() and len(base) in [7,12]
                ratios=[base[r]/peer[r] for r in base]
                print(group,mode,impl,round(statistics.median(peer.values()),1),
                      round(statistics.median(ratios),5),sum(q<1 for q in ratios))
                if impl=='interpreter':
                    print('  paired interpreter/native',round(statistics.median(1/q for q in ratios),1))
helpers=defaultdict(list)
with open('boundary.csv') as f:
    for row in csv.DictReader(f):
        helpers[row['group'],row['helper']].append(float(row['ns_per_call']))
for label,values in helpers.items():
    print(label,statistics.median(values))
