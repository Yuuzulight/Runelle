import json
import statistics
import sys

rows = json.load(sys.stdin)['rounds']
for key in sorted(rows[0]):
    for field in ('object','full'):
        pairs = [(r[key]['baseline'][field]/1e6, r[key]['candidate'][field]/1e6) for r in rows]
        a,b = zip(*pairs)
        delta = [x-y for x,y in pairs]
        print(key,field,*(round(statistics.median(v),2) for v in (a,b,delta)),
              'wins',sum(d>0 for d in delta))
