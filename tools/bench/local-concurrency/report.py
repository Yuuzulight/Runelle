"""Audit all cells and reproduce the Markdown report offline."""
from collections import Counter, defaultdict
import json
from pathlib import Path
import statistics
import sys

from run import CLIENTS, DELAYS, HERE, check, digest, summarize


def audit(path):
    data = json.loads(path.read_bytes())
    for name in ('client.runelle', 'run.py', 'threads.rs'):
        if name in data['files']:
            check(data['files'][name] == digest(HERE/name), name)
    peers = list(data['startup_ns'])
    check(data['rounds'] == 6, 'need full schedule')
    check(Counter(c['peer'] for c in data['cancellation']) == Counter(peers), 'cancellation coverage')
    for c in data['cancellation']:
        check(c['ready'] == c['closed'] == 1 and c['requests'] == 0, 'cancellation')
    order = defaultdict(list)
    for r in data['rows']:
        n = r['clients']
        check(r['ready'] == r['closed'] == n and r['requests'] == len(r['latency_ns']) == n*3, 'events')
        check(0 < r['release_to_send_ns'] <= r['batch_ns'] <= r['wall_ns'], 'clock ordering')
        check(0 < r['VmRSS'] <= r['VmHWM'] and r['Threads'] > 0, 'metrics')
        order[r['trial'], n, r['delay_ms']].append(r['peer'])
    check(len(order) == len(CLIENTS)*len(DELAYS)*6, 'cases')
    for n in CLIENTS:
        for ms in DELAYS:
            runs = [order[t, n, ms] for t in range(6)]
            check(all(Counter(row) == Counter(peers) for row in runs), 'peer set')
            if len(peers) == 2:
                check(Counter(row[0] for row in runs) == {peer: 3 for peer in peers}, 'unbalanced')
    rows = summarize(data['rows'])
    check(rows == data['summary'], 'summary mismatch')
    print('# Linux loopback baseline\n')
    print('Six trials per cell. Batch and phase rates are medians in requests/s. '
          'Latency columns show pooled microseconds. RSS is median KiB at the barrier.\n')
    print('|Peer|Clients|Delay ms|Batch|Phase|p50|p95|p99|RSS|Threads|')
    print('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|')
    for r in rows:
        nums = [r['median_rps'], r['phase_rps'], *r['latency_us'], r['median_rss_kib']]
        print('|{}|{}|{}|{}|{}|'.format(r['peer'], r['clients'], r['delay_ms'],
              '|'.join(f'{v:.1f}' for v in nums), ','.join(map(str,r['threads']))))
    print('\n## Accounting\n')
    for peer in peers:
        records = [r for r in data['rows'] if r['peer'] == peer]
        print('- {} completed {} tasks and {} requests. Median wall time to release at '
              '64 clients with no delay was {:.3f} ms.'.format(
                  peer, sum(r['closed'] for r in records), sum(r['requests'] for r in records),
                  statistics.median(r['spawn_to_release_ns'] for r in records
                                    if r['clients']==64 and r['delay_ms']==0)/1e6))


if __name__ == '__main__':
    audit(Path(sys.argv[1]))
