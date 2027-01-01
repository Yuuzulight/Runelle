"""Audit full attempts. Report failures explicitly, pairing only complete batches."""
from collections import Counter
import json
from pathlib import Path
from statistics import median
import sys

from report import audit
from run import CLIENTS, DELAYS, HERE, check, digest, summarize
from taskpair import MODULES, PIN


def main(path):
    data = json.loads(path.read_bytes())
    check(data['scheduler'] == PIN and data['helpers'] == 2, 'scheduler contract')
    for name, pin in MODULES.items():
        check(data['files'][name+'.runelle'] == pin, name)
    for name in ('task.runelle', 'taskpair.py', 'diagnostic.py'):
        if name != 'diagnostic.py' or 'failures' in data:
            check(digest(HERE/name) == data['files'][name], name)
    old = json.loads((HERE/'results.json').read_bytes())
    peers = ('runelle-thread', 'runelle-taskloop')
    check(tuple(data['startup_ns']) == peers and data['rounds'] == 6, 'peers and rounds')
    failures = data.get('failures', [])
    for name in ('run.py', 'client.runelle'):
        check(data['files'][name] == digest(HERE/name) == old['files'][name], name)
    check(Counter(c['peer'] for c in data['cancellation']) == Counter(peers), 'cancel peers')
    for c in data['cancellation']:
        check(c['ready'] == c['closed'] == 1 and c['requests'] == 0, 'cancel events')
    def key(r):
        return (r['trial'], r['clients'], r['delay_ms'], r['peer'])
    planned = [(x['trial'],x['clients'],x['delay_ms'],peers[int(x['peer']!='runelle-thread')])
               for x in old['rows']]
    missed = {key(r) for r in failures}
    check(Counter(planned) == Counter(map(key, data['rows']+failures)), 'attempts')
    check([k for k in planned if k not in missed] == list(map(key, data['rows'])), 'order')
    check([k for k in planned if k in missed] == list(map(key, failures)), 'failure order')
    check(data['summary'] == summarize(data['rows']), 'metrics')
    for r in data['rows']:
        check(r['ready'] == r['closed'] == r['clients'], 'missing EOF')
        check(r['requests'] == len(r['latency_ns']) == r['clients']*3, 'count')
        check(0 < r['release_to_send_ns'] <= r['batch_ns'] <= r['wall_ns'], 'clock')
        check(0 < r['VmRSS'] <= r['VmHWM'] and r['Threads'] > 0, 'resources')
    if not failures:
        audit(path)
    else:
        print('# Incomplete comparison — diagnostic only\n')
        for r in failures:
            print(f"- Round {r['trial']+1}, {r['clients']} clients, {r['delay_ms']} ms — {r['error']}")
    print('\n## Matched successful batches only\n')
    print('T = thread, L = loop. Rates in requests/s, nearest-rank pooled latency in µs, '
          'RSS in KiB at readiness. Missing batches can bias both timing and resource comparisons.\n')
    print('|Clients|Delay ms|Pairs|Peer|Batch|Phase|p50|p95|p99|RSS|Threads|To release ms|')
    print('|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|')
    rows = {key(r):r for r in data['rows']}
    for n in CLIENTS:
        for delay in DELAYS:
            trials = [t for t in range(6) if all((t,n,delay,p) in rows for p in peers)]
            if not trials:
                print(f'|{n}|{delay}|0|—|—|—|—|—|—|—|—|—|')
                continue
            for label,p in zip('TL',peers):
                group = [rows[t,n,delay,p] for t in trials]
                r, = summarize(group)
                fields = [r['median_rps'],r['phase_rps'],*r['latency_us'],r['median_rss_kib']]
                setup = median(v['spawn_to_release_ns'] for v in group)/1e6
                print(f'|{n}|{delay}|{len(group)}|{label}|' + '|'.join(f'{v:.1f}' for v in fields)
                      + '|' + ','.join(map(str,r['threads'])) + f'|{setup:.3f}|')
    print('\n## All successful records\n')
    for p in peers:
        records = [r for r in data['rows'] if r['peer']==p]
        print(f"- {p} — {len(records)}/126 batches, {sum(r['closed'] for r in records)} tasks, "
              f"{sum(r['requests'] for r in records)} requests.")
    if failures:
        print('\nThe strict gate failed. No failed batch was retried or assigned a rate.')


if __name__ == '__main__':
    main(Path(sys.argv[1]))
