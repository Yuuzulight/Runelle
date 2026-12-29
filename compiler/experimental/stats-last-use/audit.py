"""Check archived trace invariants and object identities across campaigns."""
import csv
import json
from pathlib import Path

root = Path(__file__).parent


def totals(filename):
    with (root / (filename + '-trace.csv')).open() as stream:
        rows = list(csv.DictReader(stream))
    out = {}
    for key in ('empty', 'binary', 'digits'):
        selected = [r for r in rows if r['fixture'] == key]
        total, = [r for r in selected if r['routine'] == 'total']
        out[key] = {k: int(v) for k, v in total.items() if k not in ('fixture', 'routine')}
        for k, v in out[key].items():
            assert v == sum(int(r[k]) for r in selected if r['routine'] != 'total')
    return out


quick, confirm = (json.loads((root / (key+'.json')).read_text()) for key in ('quick', 'confirm'))
assert quick.pop('rounds') == 7 and confirm.pop('rounds') == 12
assert quick == confirm
assert quick['statistics']['last-use'] == '634484beb2b94ae572428514a3fe94d054aa690bb0d6f4d264eb3e72705454f3'
for name in ('statistics', 'meter', 'scan'):
    prefix = '' if name == 'statistics' else name+'-'
    old = totals(prefix + ('generation' if not prefix else 'forward'))
    new = totals(prefix + 'last-use')
    for fixture in old:
        a, b = old[fixture], new[fixture]
        for field in ('calls', 'fuelChecks', 'bytesRead'):
            assert a[field] == b[field]
        saved = sum(a[k]-b[k] for k in ('stackVectorLoads', 'stackVectorStores'))
        if fixture != 'empty':
            assert saved == (3316 if prefix else 34)
        print(name, fixture, 'net stack vector transfers removed', saved)
