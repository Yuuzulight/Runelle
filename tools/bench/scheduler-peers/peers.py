"""One bounded Linux x64 diagnostic. Retain all attempts, including failures."""
import asyncio
import itertools
import json
import os
from pathlib import Path
import platform
import random
import subprocess
import sys
import time

from run import batch, check, checksum, digest, summarize, HERE, CLIENTS, DELAYS, SEED

sys.path.insert(0, str(HERE.parents[2]/'tests/async-v1'))
from installed import inventory, args

PIN = '85e76c7c8e90ff084c2fcd30844c3a408af514c8'


def build(work):
    sdk = work/'sdk'
    inventory(sdk)
    frozen = json.loads((HERE.parents[2]/'tests/async-v1/dial-pairs.json').read_bytes())['files']
    for name in ('run.py', 'owned.runelle'):
        check(digest(HERE/name) == frozen[name], name)
    imports, links = args(sdk)
    exe = work/'owned'
    src = HERE/'owned.runelle'
    for cmd in (['check', src, *imports], ['build', src, *imports, *links,
                                         '-o', 'owned.o', '--emit-exe', exe]):
        subprocess.run([sdk/'bin/runelle2', *cmd], cwd=work, check=True, timeout=30,
                       env=dict(PATH='/usr/bin:/bin', LC_ALL='C', TMPDIR=str(work), HOME=str(work)))


async def measure(work):
    peers = [work/name for name in ('owned','goroutine','tokio')]
    files = [*peers, work/'sdk/bin/runelle2', work/'sdk/async-v1/provider.json',
             *(HERE/n for n in ('peers.py','run.py','owned.runelle','client.go','client.rs',
                                'Cargo.toml','Cargo.lock'))]
    report = dict(pin=PIN, files={f.name:digest(f) for f in files},
                  identities=(work/'versions.txt').read_text(), kernel=platform.release(),
                  interfaces=sorted(os.listdir('/sys/class/net')),
                  python=platform.python_version(), cpus=len(os.sched_getaffinity(0)),
                  cpu=next(l.split(':',1)[1].strip() for l in Path('/proc/cpuinfo').read_text().splitlines()
                           if l.startswith('model name')),
                  seed=SEED, checksums=[checksum(i) for i in range(64)],
                  cancellation=[], warmup=[], startup_ns={}, rows=[], failures=[])
    rng = random.Random(SEED)
    cells = list(itertools.product(CLIENTS, DELAYS))
    schedule = {cell:rng.sample(list(itertools.permutations(peers)),6) for cell in cells}
    output = work/'samples.json'
    check(not output.exists(), 'choose fresh output')
    try:
        for peer in peers:
            starts = report['startup_ns'][peer.name] = []
            for _ in range(6):
                start = time.monotonic_ns()
                subprocess.run([peer], timeout=3, check=True)
                starts.append(time.monotonic_ns()-start)
            report['cancellation'].append(await batch(peer,1,0,True))
            report['warmup'].append(await batch(peer,4,0))
        for trial in range(6):
            rng.shuffle(cells)
            for cell in cells:
                for slot,peer in enumerate(schedule[cell][trial]):
                    try:
                        row = await batch(peer,*cell)
                        report['rows'].append(dict(trial=trial,slot=slot,**row))
                    except Exception as exc:
                        report['failures'].append(dict(trial=trial,slot=slot,peer=peer.name,
                                                       cell=cell,error=repr(exc)))
            print('completed round',trial+1,flush=True)
        check(len(report['rows']) == 378 and not report['failures'], 'incomplete set')
        report['summary'] = summarize(report['rows'])
    except Exception as exc:
        report['error'] = repr(exc)
        raise
    finally:
        with output.open('x') as f:
            json.dump(report,f,separators=(',',':'))
        print('samples',digest(output))


if __name__ == '__main__':
    work = Path(sys.argv[1]).resolve(strict=True)
    build(work)
    asyncio.run(measure(work))
