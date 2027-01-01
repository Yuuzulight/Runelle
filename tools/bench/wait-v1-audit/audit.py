"""Offline check of two complete wait-v1 captures. Never run a client."""
import collections
import hashlib
import json
from pathlib import Path
from statistics import median
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
BASE = '35c34ddc4ed7896758b8959108d274a97df5cb3e'
OLD = 'f202449619752f04938f724a7bdb8deec9827b70'
PIN = OLD + '+wait-v1+numeric'
THREAD, LOOP = 'runelle-thread', 'runelle-taskloop'
PEERS = (THREAD, LOOP)
OLD_MODULE = 'd4f0c53df253b9c1fd6d4db2ba7ea479eff5d0a10fdaad702714037a6fc1c9d0'
NEW_MODULE = '53e8094aa0a3c7ea158d713b660799a876351d3c458004275063919c5815baca'


def require(ok, message):
    if not ok:
        raise ValueError(message)


def p99(ns):
    return sorted(ns)[(99 * len(ns) - 1) // 100]


def original(name):
    return subprocess.check_output(['git','show',BASE+':tools/bench/local-concurrency/'+name],
                                   cwd=ROOT, timeout=10)


def audit(path):
    data = json.loads(path.read_bytes())
    require(data['scheduler'] == PIN and data['helpers'] == 2, 'configuration')
    require(data['files']['taskloop.runelle'] == NEW_MODULE, 'module')
    require(data['rounds'] == 6 and not data.get('failures'), 'incomplete')
    # Reproduce the archived text with the exact frozen report code.
    with tempfile.TemporaryDirectory() as tmp:
        for name in ['client.runelle','task.runelle','run.py','report.py','taskpair.py',
                     'taskreport.py','results.json']:
            src = original(name)
            if name == 'taskpair.py':
                src = src.replace(OLD.encode(), PIN.encode()).replace(OLD_MODULE.encode(), NEW_MODULE.encode())
            if name in ('client.runelle','task.runelle','run.py','taskpair.py'):
                require(hashlib.sha256(src).hexdigest() == data['files'][name], name)
            (Path(tmp)/name).write_bytes(src)
        report = subprocess.check_output([sys.executable,'-B','taskreport.py',path], cwd=tmp, timeout=10)
        require(report == path.with_suffix('.md').read_bytes(), 'report bytes')
    plan = json.loads(original('results.json'))['rows']
    rows = data['rows']
    require(len(plan) == len(rows) == 252, 'record count')
    for orig, r in zip(plan,rows):
        require(r['peer'] == (THREAD if orig['peer']==THREAD else LOOP), 'order')
        require(all(orig[k] == r[k] for k in ('trial','clients','delay_ms','requests')), 'workload')
        n = r['clients']
        require(r['ready']==r['closed']==n and len(r['latency_ns'])==r['requests']==3*n, 'events')
        require(min(r['latency_ns'])>0 and all(sum(r['latency_ns'][i:i+3]) <= r['batch_ns']
                                             for i in range(0,3*n,3)), 'latency')
        require(0<r['release_to_send_ns']<=r['batch_ns']<=r['wall_ns'], 'clock')
        require(0<r['VmRSS']<=r['VmHWM'] and r['Threads']>0, 'resources')
    indexed = {(r['clients'],r['delay_ms'],r['peer'],r['trial']):r for r in rows}
    require(len(indexed)==252, 'duplicate')
    print('\n## '+path.stem+'\n')
    print('|Clients|Delay ms|Batch req/s T/L|Loop batch wins|Batch minus phase ms T/L|P99 ms T/L|P99 difference range ms|Largest loop tail cluster|')
    print('|---:|---:|---:|---:|---:|---:|---:|---:|')
    for n in (1,2,4,8,16,32,64):
        for delay in (0,10,50):
            groups = [[indexed[n,delay,p,t] for t in range(6)] for p in PEERS]
            wins = sum(b['batch_ns']<a['batch_ns'] for a,b in zip(*groups))
            rates, gaps, latency, omitted = [],[],[],[]
            for group in groups:
                rates.append(median(3*n*1e9/r['batch_ns'] for r in group))
                gaps.append(median(r['batch_ns']-r['release_to_send_ns'] for r in group)/1e6)
                points = [(v,r['trial'],i%3) for r in group for i,v in enumerate(r['latency_ns'])]
                latency.append(p99([v for v,t,i in points])/1e6)
                omitted.append([p99([v for v,t,i in points if t!=skip])/1e6 for skip in range(6)])
            diffs = [b-a for a,b in zip(*omitted)]
            tail = sorted(points)[(99*len(points)-1)//100:]
            cluster = max(collections.Counter((t,i) for v,t,i in tail).values())
            def pair(xs):
                return '/'.join(f'{x:.3f}' for x in xs)
            print(f'|{n}|{delay}|{pair(rates)}|{wins}/6|{pair(gaps)}|{pair(latency)}|'
                  f'{min(diffs):.3f} … {max(diffs):.3f}|{cluster}/{len(tail)}|')
    return data


if __name__ == '__main__':
    strict = ROOT/'tests/stage6-wait-v1/strict.json'
    require(hashlib.sha256(strict.read_bytes()).hexdigest() ==
            'f1429293262f0b229f05e1c8ac55ee611ae2cf20f8f6b42bc2094d198385ffab','strict hash')
    print('# Wait-v1 paired audit\n')
    print('T/L = threads / loop. Batch wins compare the six same-round durations. '
          'The p99 difference range omits each matched round in turn and recomputes pooled '
          'loop minus thread p99. The cluster counts how many of the top 1% of loop latencies '
          'belong to the same round and request ordinal. This is sensitivity analysis only.')
    a = audit(strict)
    b = audit(Path(sys.argv[1]).resolve() if len(sys.argv)>1 else HERE/'replay.json')
    for name in a['files']:
        if name != 'runelle2':
            require(a['files'][name] == b['files'][name], name)
