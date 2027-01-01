"""Untimed Linux x64 observation of nanosleeps in hash-checked local clients."""
import asyncio
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from audit import HERE, ROOT, OLD_MODULE, NEW_MODULE, OLD, PIN, original, require

WAIT = ROOT/'tests/stage6-wait-v1'


def probe(tmp, prefix):
    expected = json.loads((HERE/'replay.json').read_bytes())['files']
    sdk = tmp/'kit'
    shutil.copytree(prefix/'bin', sdk/'bin')
    lib = sdk/'stdlib/stage6'
    shutil.copytree(prefix/'stdlib/stage6', lib)
    env = dict(PATH='/usr/bin:/bin', LC_ALL='C', HOME=str(tmp), TMPDIR=str(tmp))

    def cmd(*args, cwd=tmp):
        subprocess.run(args, cwd=cwd, env=env, timeout=30, check=True)

    cmd('git','apply',WAIT/'taskloop.patch',cwd=lib)
    shutil.copyfile(ROOT/'bootstrap/linux/x64/stage6/runtime-stage6-vheap.c',tmp/'runtime-stage6-vheap.c')
    cmd('git','apply',WAIT/'numeric.patch')
    (tmp/'runtime.c').write_text('#include "runtime-stage6-vheap.c"\n'+(WAIT/'runtime.c').read_text().split('\n',1)[1])
    cmd('cc','-std=c11','-O2','-Wall','-Wextra','-Wpedantic','-Werror','-c','runtime.c',
        '-o',sdk/'bin/runtime-stage6-vheap.o')
    for name in ('run.py','taskpair.py','client.runelle','task.runelle','results.json'):
        src = original(name)
        if name == 'taskpair.py':
            src = src.replace(OLD.encode(),PIN.encode()).replace(OLD_MODULE.encode(),NEW_MODULE.encode())
        (tmp/name).write_bytes(src)
    sys.path.insert(0,str(tmp))
    from taskpair import pair
    from run import batch
    peers, meta = pair(tmp,sdk)
    for name,h in meta['files'].items():
        if name != 'runelle2':
            require(h == expected[name], name)
    # Keep the original benchmark harness. Exclude all timings and PID-based
    # metrics here because the harness sees strace as the parent process.
    for peer in peers:
        traced = tmp/'trace'
        log = tmp/'calls'
        traced.write_text('#!/bin/sh\ncd "$(dirname "$0")" || exit 1\n'
                          'exec /usr/bin/strace -qq -f -e trace=clock_nanosleep,nanosleep '
                          '-o calls ./'+peer.name+' "$@"\n')
        traced.chmod(0o700)
        result = asyncio.run(batch(traced,1,0))
        require(result['requests']==3, 'wrong count')
        lines = log.read_text().splitlines()
        print(peer.name, 'sleep calls:', len(lines), '1 ms requests:',
              sum(bool(re.search(r'tv_sec=0, tv_nsec=1000000\}', x)) for x in lines))


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='wait-observe-') as tmp:
        probe(Path(tmp),Path(sys.argv[1]).resolve())
