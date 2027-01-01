"""Replay the entire frozen schedule once, retaining isolated failures."""
import asyncio
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time

from run import HERE, batch, check, digest, summarize
from taskpair import pair


async def replay(peers, data, path):
    plan = HERE/'results.json'
    check(digest(plan) == '9e5d5e59118729e3f3d25ad91ca6b02f7101388fca2c7d476a087931af9cabb3', 'schedule')
    frozen = json.loads(plan.read_bytes())
    data.update(seed=frozen['seed'], rounds=6, cancellation=[], rows=[], failures=[], startup_ns={})
    data['files']['diagnostic.py'] = digest(HERE/'diagnostic.py')
    for peer in peers:
        starts = data['startup_ns'][peer.name] = []
        for _ in range(6):
            start = time.monotonic_ns()
            subprocess.run([peer], timeout=3, check=True)
            starts.append(time.monotonic_ns()-start)
        data['cancellation'].append(await batch(peer, 1, 0, True))
        await batch(peer, 4, 0)
    for old in frozen['rows']:
        peer = peers[0 if old['peer'] == 'runelle-thread' else 1]
        trial, n, delay = old['trial'], old['clients'], old['delay_ms']
        try:
            result = await batch(peer, n, delay)
        except (ValueError, TimeoutError, ConnectionError, asyncio.IncompleteReadError) as exc:
            failure = dict(peer=peer.name, trial=trial, clients=n, delay_ms=delay, error=repr(exc))
            data['failures'].append(failure)
            print(failure, flush=True)
        else:
            data['rows'].append(dict(trial=trial, **result))
    data['summary'] = summarize(data['rows'])
    path.write_text(json.dumps(data, separators=(',', ':'))+'\n')
    check(not data['failures'], 'incomplete diagnostic, see failures')


if __name__ == '__main__':
    path = Path(sys.argv[2])
    check(not path.exists(), 'choose a fresh output')
    with tempfile.TemporaryDirectory(prefix='bounded-diagnostic-') as tmp:
        peers, data = pair(Path(tmp), Path(sys.argv[1]).resolve())
        asyncio.run(replay(peers, data, path))
