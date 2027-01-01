"""Hosted acceptance only. Consume this run's verified seed and frozen sources."""
from contextlib import chdir
from pathlib import Path
import platform
import runpy
import shutil
import subprocess
import sys
import tempfile

root = Path(sys.argv[1]).resolve()
target, checksum = sys.argv[2:]
candidate = '08f72d86e055485290f8ac0e19e7275bdb1539ad'
archive = Path('kits', target + '.tar.gz').resolve()
cmake = Path(__file__).resolve().parent
consumer = runpy.run_path(str(root / 'tools/ci/stage6-consumer.py'))
check, digest = consumer['check'], consumer['digest']
system, machine, flag = consumer['TARGETS'][target]
check((platform.system(), platform.machine().lower()) == (system, machine), 'wrong host')
check(consumer['run']('git', '-C', root, 'rev-parse', 'HEAD') == candidate, 'wrong revision')
print(candidate, platform.platform(), target, checksum, flush=True)


def run(*args):
    subprocess.run(args, check=True, timeout=420)


def replay(exe, *options):
    print(exe.name, digest(exe), flush=True)
    run(sys.executable, 'app/check.py', exe, *options)


with tempfile.TemporaryDirectory(prefix='meter ') as tmp, chdir(tmp):
    work = Path.cwd()
    cross = target != 'linux-x64'
    kit, obj = consumer['unpack'](archive, checksum, work / 'seed', candidate, target,
                                  'object' if cross else 'executable')
    if cross:
        consumer['runtime'](kit)
        rc = consumer['link'](obj, 'linked')
        info = consumer['package'](target, work / 'native', candidate, '--prebuilt-rc6', rc)
        checksum = info['tarball']['sha256']
        kit, obj = consumer['unpack'](work / 'native.tar.gz', checksum, work / 'linked kit',
                                      candidate, target, 'executable')
        check(digest(obj) == digest(rc), 'linked compiler mismatch')
    print('install archive', checksum, flush=True)
    run(sys.executable, kit / 'tools/stage6/install-native.py', work / 'prefix')
    prefix = work / 'installed SDK'
    (work / 'prefix').rename(prefix)
    shutil.copytree(root / 'examples/stage6/meter', 'app')
    run(sys.executable, 'app/build.py', 'software', prefix, 'offline')
    replay(work / 'offline' / ('meter' + consumer['EXE']))
    print('PASS software', target, flush=True)

    # Link the exact same entry and canvas against a matching SDL module.
    session = root / 'examples/stage6/session'
    ext = consumer['OBJ']
    compiler = prefix / 'bin' / ('rc6' + consumer['EXE'])
    check(digest(compiler) == digest(obj), 'installed compiler mismatch')
    for name, src, imports in [
        ('session', session / 'session.runelle', []),
        ('backend', 'app/dummy.runelle', ['--import-rmi', 'session.rmi']),
    ]:
        run(compiler, src, '--target', flag, '--lib', *imports,
            '--emit-rmi', name + '.rmi', '-o', name + ext)
    check(Path('backend.rmi').read_bytes() == Path('offline/backend.rmi').read_bytes(),
          'incompatible backend interface')
    shutil.copyfile(prefix / 'bin/runtime-stage6-vheap.o', 'runtime' + ext)
    run('cmake', '-S', cmake, '-B', 'build', '-DCMAKE_BUILD_TYPE=Release',
        '-DCMAKE_POLICY_VERSION_MINIMUM=3.5', '-DSESSION=' + str(session),
        '-DOBJECTS=' + str(work), '-DSDL_SOURCE=' + str(root.parent / 'SDL2-2.32.4'))
    run('cmake', '--build', 'build', '--config', 'Release', '--parallel', '3')
    for name, args in [('dummy', []), ('fault', ['--reject-second'])]:
        replay(work / 'build/bin' / (name + consumer['EXE']), *args)
    print('PASS SDL dummy and second-block failure', target, flush=True)
