"""Six balanced rounds. Optional third argument selects a helper wake comparison."""
import asyncio
from hashlib import sha256
import json
import os
from pathlib import Path
import platform
import subprocess
import sys
import tempfile

from installed import args, HERE

BASE = '35c34ddc4ed7896758b8959108d274a97df5cb3e'
sdk = Path(sys.argv[1]).resolve(strict=True)
output = Path(sys.argv[2]).absolute()
before = Path(sys.argv[3]).resolve(strict=True) if len(sys.argv) == 4 else None
if output.suffix != '.json' or output.exists() or output.with_suffix('.md').exists():
    raise SystemExit('choose fresh .json and .md paths')


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


with tempfile.TemporaryDirectory(prefix='async-profile-') as tmp:
    root = Path(tmp)
    for name in ('run.py', 'task.runelle', 'report.py'):
        data = subprocess.check_output(['git', 'show', BASE+':tools/bench/local-concurrency/'+name],
                                       cwd=HERE, timeout=10)
        (root/name).write_bytes(data)
    sys.path.insert(0, tmp)
    from run import measure
    from report import audit
    source = (root/'task.runelle').read_text().replace('import s6_taskloop','import s6_async_v1')
    cli = sdk/'bin/runelle2'
    images = []
    files = [root/'run.py', cli, sdk/'bin/rc6_3', *sorted((sdk/'async-v1').iterdir())]
    if before:
        for fixed in ('bin/runelle2', 'bin/rc6_3', 'async-v1/pool.o', 'async-v1/reactor.o',
                      'async-v1/async.rmi', 'async-v1/pool.rmi', 'async-v1/reactor.rmi'):
            if digest(before/fixed) != digest(sdk/fixed):
                raise SystemExit('incompatible installs: '+fixed)
        peers = [('sleep', before), ('notify', sdk)]
    else:
        subprocess.run(['git', 'apply', '--whitespace=error-all', HERE/'owned.patch'],
                       cwd=root, check=True, timeout=10)
        files.append(HERE/'owned.patch')
        peers = [('helper', sdk), ('owned', sdk)]
    for name, prefix in peers:
        imports, links = args(prefix)
        exe = root/name
        src = root/(name+'.runelle')
        if name == 'owned':
            (root/'task.runelle').rename(src)
        else:
            src.write_text(source)
        for command in (['check', src, *imports], ['build', src, *imports, *links,
                                                '-o', name+'.o', '--emit-exe', exe]):
            subprocess.run([cli, *command], cwd=root, check=True, timeout=30,
                           env=dict(PATH='/usr/bin:/bin', LC_ALL='C', TMPDIR=tmp, HOME=tmp))
        files.extend([src, exe])
        images.append(exe)
    report = dict(base=BASE, files={f.name: digest(f) for f in files},
                  kernel=platform.release(), affinity=sorted(os.sched_getaffinity(0)))
    if before:
        report['before'] = {f.name: digest(f) for f in (before/'async-v1').iterdir()}
    try:
        asyncio.run(measure(images, report, output, False))
    except Exception as exc:
        report['failure'] = repr(exc)
        with output.open('x') as f:
            json.dump(report, f)
        raise
    from contextlib import redirect_stdout
    with output.with_suffix('.md').open('x') as f, redirect_stdout(f):
        audit(output)
    print(output, digest(output))
