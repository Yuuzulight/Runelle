"""Fixed diagnostic plan, no performance timing, no retries. Linux x64 only."""
import asyncio
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

from run import HERE, batch, build, check, digest


def link(tmp, rt, hold):
    exe = tmp / ('hold' if hold else 'trace')
    symbols = ['calloc', 'free', 'pthread_attr_init', 'connect', 'r6_tcp_connect', 'getaddrinfo']
    subprocess.run(['cc', '-O2', '-std=c11', '-Werror', '-Wall', '-Wextra', '-no-pie',
                    '-Wl,-z,noexecstack', *(['-DHOLD'] if hold else []),
                    HERE/'admission.c', 'client.o', 'thread.o', rt, '-pthread', '-ldl',
                    *['-Wl,--wrap='+name for name in symbols], '-o', exe],
                   cwd=tmp, check=True, timeout=20)
    return exe


async def observe(exe, n, delay):
    row = dict(client=exe.name, clients=n, delay_ms=delay)
    # run.batch inherits fd 2. Capture only this local child in a serial runner.
    with tempfile.TemporaryFile() as log:
        saved = os.dup(2)
        try:
            os.dup2(log.fileno(), 2)
            result = await batch(exe, n, delay)
            row.update(exit=0, verified=result['requests'])
        except ValueError as exc:
            detail = exc.args[0]
            if not isinstance(detail, tuple) or detail[:4] != (exe.name, n, delay, False):
                raise
            row.update(exit=detail[4])
        finally:
            os.dup2(saved, 2)
            os.close(saved)
        log.seek(0)
        events = log.read().decode().splitlines()
        for event in events:
            check(event.startswith('null ') and len(event.split()) == 5, 'unexpected diagnostic')
        row['null_events'] = [list(map(int, line.split()[1:])) for line in events]
    return row


async def replay(tmp, prefix, out):
    original = HERE/'task-results.json'
    check(digest(original) == '199ea51595ca63a8a2d73b62e31388af6e8d52acccc68f001e9dd9b247d20ece',
          'frozen diagnostic')
    evidence = json.loads(original.read_bytes())
    peers, meta = build(tmp, prefix, None)
    for filename, h in meta['files'].items():
        check(evidence['files'][filename] == h, filename)
    rt = prefix/'bin/runtime-stage6-vheap.o'
    trace, hold = [link(tmp, rt, mode) for mode in (False, True)]
    files = meta['files']
    for path in [tmp/'client.o', tmp/'thread.o', HERE/'admission.c', HERE/'admission.py', trace, hold]:
        files[path.name] = digest(path)
    plan = [(r['clients'], r['delay_ms']) for r in evidence['failures']]
    check(plan == [(32,50),(32,0),(32,50),(64,10),(64,50)], 'failure plan')
    rows = []
    # Exactly two matched blocks, reversing which executable goes first.
    for order in [(peers[0], trace), (trace, peers[0])]:
        for n, delay in plan:
            for exe in order:
                rows.append(await observe(exe, n, delay))
    # Independent bounded controls at and above the reservation cap.
    for n in (8, 16):
        rows.append(await observe(hold, n, 0))
    out.write_text(json.dumps(dict(files=files, records=rows), indent=2)+'\n')
    for row in rows:
        print(*row.values())
    check(rows[-2]['exit'] == 0 and rows[-1]['exit'] == 2 and
          [1,1,0,0] in rows[-1]['null_events'], 'controls did not demonstrate saturation')


if __name__ == '__main__':
    out = Path(sys.argv[2])
    check(not out.exists(), 'choose a new output file')
    with tempfile.TemporaryDirectory(prefix='admission-') as tmp:
        asyncio.run(replay(Path(tmp), Path(sys.argv[1]).resolve(), out))
