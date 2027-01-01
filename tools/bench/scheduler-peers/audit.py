"""Regenerate the table and require complete balanced groups before reporting."""
from collections import Counter, defaultdict
from itertools import permutations, product
import json
from statistics import median

from peers import PIN
from run import CLIENTS, DELAYS, HERE, check, digest, summarize


def audit():
    data = json.loads((HERE/'samples.json').read_bytes())
    check(data['pin'] == PIN and 'lo' in data['interfaces'], 'pin or missing loopback')
    # sysfs lists host devices on inherited mounts. Verify the run receipt separately.
    check(data['identities'] == (HERE/'versions.txt').read_text(), 'toolchain')
    check(not data['failures'] and 'error' not in data, 'incomplete')
    for name in ('client.go','client.rs','Cargo.lock','Cargo.toml','peers.py',
                 'owned.runelle','run.py','provider.json'):
        check(digest(HERE/name) == data['files'][name], name)
    expected = []
    for i in range(64):
        x = i
        for offset in (0,64,128):
            for j in range(64):
                x = (31*x+((offset+i)^165)+j)%1000003
        expected.append(x)
    check(expected == data['checksums'], 'checksum control')
    names = ('owned','goroutine','tokio')
    for key in ('cancellation','warmup'):
        check([r['peer'] for r in data[key]] == list(names), key)
        for r in data[key]:
            n, req = (1,0) if key == 'cancellation' else (4,12)
            check(r['ready'] == r['closed'] == n and r['requests'] == req, key)
    orders = defaultdict(list)
    cells = defaultdict(dict)
    for r in data['rows']:
        p,n,d,t = r['peer'],r['clients'],r['delay_ms'],r['trial']
        check(p in names and n in CLIENTS and d in DELAYS and t in range(6), 'shape')
        check(r['ready'] == n == r['closed'] and r['requests'] == 3*n == len(r['latency_ns']), 'count')
        check(0 < r['release_to_send_ns'] <= r['batch_ns'] <= r['wall_ns'], 'window')
        check(min(r['Threads'],r['VmRSS'],*r['latency_ns']) > 0, 'metrics')
        check(len(orders[n,d,t]) == r['slot'], 'order')
        orders[n,d,t].append(p)
        cells[p,n,d][t] = r
    for n,d in product(CLIENTS,DELAYS):
        check(Counter(tuple(orders[n,d,t]) for t in range(6)) == Counter(permutations(names)), 'balance')
    stats = summarize(data['rows'])
    check(stats == data['summary'], 'summary')
    print('# Installed async-v1 and peers on Linux\n')
    print('Six trials per cell. Median rates in requests/s, pooled latency in µs, barrier RSS in KiB.')
    print('Wall includes process launch through output collection. Wins count lower batch times than owned.\n')
    print('|Clients|Delay ms|Peer|Batch|Phase|Wall ms|p50|p95|p99|RSS|Threads|Wins / 6|')
    print('|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|')
    for s in sorted(stats,key=lambda s:(s['clients'],s['delay_ms'],names.index(s['peer']))):
        p,n,d = s['peer'],s['clients'],s['delay_ms']
        rows = cells[p,n,d]
        wins = sum(rows[t]['batch_ns'] < cells['owned',n,d][t]['batch_ns'] for t in rows)
        wall = median(r['wall_ns'] for r in rows.values())/1e6
        print('',n,d,p,round(s['median_rps'],1),round(s['phase_rps'],1),round(wall,3),
              *(round(v,1) for v in s['latency_us']),s['median_rss_kib'],
              ','.join(map(str,s['threads'])),wins if p != 'owned' else '—','',sep='|')
    print('\nMedian no-argument process time over six launches, µs\n')
    for p in names:
        check(len(data['startup_ns'][p]) == 6, 'startup')
        print('-',p,round(median(data['startup_ns'][p])/1000,1))


if __name__ == '__main__':
    audit()
