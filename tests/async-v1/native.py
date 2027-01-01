"""Focused trusted-host exercise. Use only kits from this checkout's seed job."""
import json
import os
from pathlib import Path
import platform
import runpy
import subprocess
import sys
import tempfile

from installed import args

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
consumer = runpy.run_path(str(ROOT/'tools/ci/stage6-consumer.py'))
check, digest = consumer['check'], consumer['digest']
EXE = consumer['EXE']


def consume(target, archive, expected, revision):
    system, machine, flag = consumer['TARGETS'][target]
    check((platform.system(), platform.machine().lower()) == (system, machine), 'wrong host')
    print(revision, platform.platform(), machine, target, expected, flush=True)
    unpack = consumer['unpack']
    if target != 'linux-x64':
        kit, obj = unpack(archive, expected, Path('seed'), revision, target, 'object')
        consumer['runtime'](kit.resolve())
        linked = consumer['link'](obj, 'linked-rc6')
        info = consumer['package'](target, Path('native'), revision, '--prebuilt-rc6', linked)
        archive, expected = Path('native.tar.gz'), info['tarball']['sha256']
    root, compiler = unpack(archive, expected, Path('kit'), revision, target, 'executable')
    if target != 'linux-x64':
        check(digest(compiler) == digest(linked), 'compiler changed')
    sdk = Path.cwd()/'installed sdk'
    subprocess.run([sys.executable, '-I', root/'tools/stage6/install-native.py', sdk,
                    '--with-async-v1'], check=True, timeout=180)
    exercise(sdk, flag)


def exercise(sdk, flag):
    lib = sdk/'async-v1'
    provider = lib/'provider.json'
    rows = json.loads(provider.read_bytes())
    files = rows.pop('files')
    check(rows == dict(admission='trusted-callbacks-only', module='s6_async_v1',
                       schema='runelle.async-v1.provider.1', target=flag,
                       wait='synchronous-disarm-v1'), 'provider mismatch')
    required = {'bin/rc6'+EXE, 'bin/rc6_3'+EXE, 'bin/runelle2.target',
                'stdlib/stage6/pool.runelle', 'stdlib/stage6/reactor.runelle',
                'async-v1/async.runelle', 'async-v1/runtime.o', 'async-v1/contract.json'}
    required.update(f'async-v1/{m}.{e}' for m in ('pool','reactor','async') for e in ('o','rmi'))
    check(set(files) == required and files['async-v1/contract.json'] ==
          'c8a4193f59234446c701c5982c487373ece3ecf3c1604a4b62b2d8b7e31679fb', 'wrong files')
    check((sdk/'bin/runelle2.target').read_bytes() == flag.encode(), 'target')
    inventory = (sdk/'SHA256SUMS').read_text().splitlines()
    actual = {p.relative_to(sdk).as_posix(): digest(p) for p in sdk.rglob('*')
              if p.is_file() and p != sdk/'SHA256SUMS'}
    check(sorted(inventory) == sorted(h+'  '+p for p,h in actual.items()), 'installed hashes')
    check(files.items() <= actual.items(), 'provider hashes')
    cli = sdk/'bin'/('runelle2'+EXE)
    print('PASS inventory', len(actual), 'provider', digest(provider), 'cli', digest(cli),
          'runtime', digest(lib/'runtime.o'), flush=True)
    imports, links = args(sdk)
    env = {k:v for k,v in os.environ.items() if not k.upper().startswith('RUNELLE_')}
    tests = [(HERE/'wake.runelle', b''), (HERE/'dial.runelle', b''),
             (HERE/'snapshot.runelle', b'0\n0\n0\n-1\n-1\n-2\n-2\n23\n23\n'),
             (HERE/'transfer.runelle', b'0\n0\n99\n0\n-1\n-1\n-2\n-2\n-3\n-3\n'),
             (HERE.parent/'stage6-taskloop-client.runelle', b''),
             (HERE.parent/'stage6-wait-v1/client.runelle', b''),
             (HERE.parent/'stage6-wait-v1/dial.runelle', b'')]
    for index, (source, trace) in enumerate(tests):
        print('Testing', source.relative_to(ROOT), flush=True)
        work = Path.cwd()/str(index)
        work.mkdir()
        src = work/'client.runelle'
        src.write_bytes(source.read_bytes().replace(b'import s6_taskloop', b'import s6_async_v1'))
        exe = work/('client'+EXE)

        def run(*cmd):
            return subprocess.check_output(cmd, cwd=work, env=env, timeout=30).replace(b'\r\n', b'\n')

        run(cli, 'check', src, *imports)
        check(run(cli, 'run', src, *imports, *links) == trace, 'run output')
        run(cli, 'build', src, *imports, *links, '-o', 'client.o', '--emit-exe', exe)
        for _ in range(5):
            check(run(exe) == trace, 'build output')
        print('PASS check/run/build and five native replays', digest(exe), flush=True)


if __name__ == '__main__':
    target, path, checksum = sys.argv[1:]
    revision = consumer['run']('git', '-C', ROOT, 'rev-parse', 'HEAD')
    here = Path.cwd()
    with tempfile.TemporaryDirectory(prefix='native async ') as folder:
        try:
            os.chdir(folder)
            consume(target, (here/path).resolve(), checksum, revision)
        finally:
            os.chdir(here)
