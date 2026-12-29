"""Median phase and end-to-end costs in milliseconds."""
import json
import statistics
import sys

data = json.load(sys.stdin)
print('Shape lane parse lower verify object driver host link full [min, max] (ms)')
for name in ('sum','small','medium','wide','dense'):
    for lane in ('cold','warm','c','rust'):
        rows = [r[name][lane] for r in data['rounds']]
        print(name,lane,end=' ')
        for key in ['parseScalar','lower','verify','object','driver','host','link','full']:
            if key in rows[0]:
                values = [r[key]/1e6 for r in rows]
                print(f'{statistics.median(values):.2f}',end=' ')
            else:
                print('-',end=' ')
        print(f'[{min(values):.2f}, {max(values):.2f}]')
