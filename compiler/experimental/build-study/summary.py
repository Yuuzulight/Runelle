import json
import statistics as stats
import sys

data = json.load(sys.stdin)
print(data['versions'])
for name in sorted(data['rounds'][0]):
    print(name)
    rows = [r[name] for r in data['rounds']]
    for key in rows[0]:
        values = [r[key] for r in rows]
        if key == 'cold':
            values = list(map(stats.median, values))
        if key != 'leafKiB':
            values = [v/1e6 for v in values]
        print(f'{key:14} {stats.median(values):9.3f} [{min(values):.3f}, {max(values):.3f}]')
