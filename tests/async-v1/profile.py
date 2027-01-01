"""Six balanced rounds, same installed runtime, helper dial vs owned numeric dial."""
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
    (root/'helper.runelle').write_text(source)
    subprocess.run(['git', 'apply', '--whitespace=error-all', HERE/'owned.patch'],
                   cwd=root, check=True, timeout=10)
    # Both clients use the same opt-in runtime, task limit, deadline,
    # helper cap, server, cancellation probe, protocol and checksum.
    imports, links = args(sdk)
    cli = sdk/'bin/runelle2'
    images = []
    files = [root/'task.runelle', root/'run.py', HERE/'owned.patch', cli, sdk/'bin/rc6_3',
             *sorted((sdk/'async-v1').iterdir())]
    for name in ('helper', 'owned'):
        exe = root/name
        src = root/(name+'.runelle')
        if name == 'owned':
            (root/'task.runelle').rename(src)
            files.remove(root/'task.runelle')
        for command in (['check', src, *imports], ['build', src, *imports, *links,
                                                '-o', name+'.o', '--emit-exe', exe]):
            subprocess.run([cli, *command], cwd=root, check=True, timeout=30,
                           env=dict(PATH='/usr/bin:/bin', LC_ALL='C', TMPDIR=tmp, HOME=tmp))
        files.extend([src, exe])
        images.append(exe)
    report = dict(base=BASE, files={f.name: digest(f) for f in files},
                  kernel=platform.release(), affinity=sorted(os.sched_getaffinity(0)))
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
