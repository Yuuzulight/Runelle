"""Run the unchanged bounded two-peer schedule on the installed #433 SDK."""
import argparse
import asyncio
import json
import os
from pathlib import Path
import platform
import subprocess
import tempfile
import time

from run import HERE, build, check, digest, measure

PIN = 'f202449619752f04938f724a7bdb8deec9827b70'
MODULES = {
    'pool': 'a4b80306bbd62ff43ef7cf0750e474269c72075b2c5794afe5b2c54515cb99ad',
    'reactor': '01669443df0b1b04c6aef047dbb7a06bf29192fd31b78b0fec802000c67eb10d',
    'taskloop': 'd4f0c53df253b9c1fd6d4db2ba7ea479eff5d0a10fdaad702714037a6fc1c9d0',
}


def pair(tmp, sdk):
    frozen = json.loads((HERE/'results.json').read_bytes())['files']
    for name in ('run.py', 'client.runelle'):
        check(digest(HERE/name) == frozen[name], name)
    cli = sdk/'bin/runelle2'
    peers, meta = build(tmp, sdk, None)
    check(meta['files']['thread.runelle'] == frozen['thread.runelle'], 'thread module')
    env = dict(PATH='/usr/bin:/bin', HOME=str(tmp), TMPDIR=str(tmp), LC_ALL='C')

    def cmd(*args):
        subprocess.run([cli, *args], cwd=tmp, env=env, timeout=30, check=True)

    src = HERE/'task.runelle'
    exe = tmp/'runelle-taskloop'
    imports, links = [], []
    start = time.monotonic_ns()
    for name, pin in MODULES.items():
        path = sdk/'stdlib/stage6'/(name+'.runelle')
        check(digest(path) == pin, path.name)
        meta['files'][path.name] = pin
        deps = imports if name == 'taskloop' else []
        cmd('build', path, '--lib', *deps, '--emit-rmi', name+'.rmi', '-o', name+'.o')
        imports.extend(['--import-rmi', name+'.rmi'])
        links.extend(['--link-obj', name+'.o'])
    cmd('check', src, *imports)
    cmd('build', src, *imports, *links, '-o', 'task.o', '--emit-exe', exe)
    meta['task_build_check_ns'] = time.monotonic_ns() - start
    for f in (src, exe, HERE/'taskpair.py'):
        meta['files'][f.name] = digest(f)
    peers.append(exe)
    meta.update(scheduler=PIN, helpers=2, kernel=platform.release(), python=platform.python_version(),
                affinity=sorted(os.sched_getaffinity(0)),
                cpu=next(l.split(':',1)[1].strip() for l in Path('/proc/cpuinfo').read_text().splitlines()
                         if l.startswith('model name')))
    return peers, meta


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('prefix', type=Path)
    parser.add_argument('out', type=Path)
    parser.add_argument('--quick', action='store_true')
    args = parser.parse_args()
    check(not args.out.exists(), 'choose a fresh output')
    with tempfile.TemporaryDirectory(prefix='bounded-loop-') as folder:
        peers, report = pair(Path(folder), args.prefix.resolve())
        asyncio.run(measure(peers, report, args.out, args.quick))


if __name__ == '__main__':
    main()
