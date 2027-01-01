"""Exercise only signed registry functionality on an authenticated native kit."""
import os
from pathlib import Path
import platform
import runpy
import subprocess
import sys
import tempfile

consumer = runpy.run_path(str(Path(__file__).with_name('stage6-consumer.py')))
ROOT = consumer['ROOT']
run = consumer['run']
unpack = consumer['unpack']
check = consumer['check']


def windows(root, compiler):
    # Neither a POSIX compatibility layer nor a copy/delete substitute can
    # provide the production store's directory exchange guarantee on NTFS.
    prefix = Path('unsupported')
    installer = root / 'tools/stage6/install-native.py'
    refusal = subprocess.run([sys.executable, '-I', installer, prefix, '--registry', 'runtime'],
                             capture_output=True, timeout=30)
    check(refusal.returncode == 2 and b'POSIX store' in refusal.stderr and not prefix.exists(),
          'unsupported Windows store was not refused')
    source = root / 'tools/stage6/registry'
    openssl = Path(os.environ['OPENSSL_ROOT_DIR'])
    libs = ('libssl.lib', 'libcrypto.lib')
    folder = next(d for d in (openssl/'lib/VC/x64/MD', openssl/'lib')
                  if all((d/lib).is_file() for lib in libs))
    run(compiler, source/'runelle2-registry.runelle', '--target', 'win64-coff', '-o', 'entry.obj')
    run('cl.exe', '/nologo', '/std:c11', '/O2', '/MD', '/DR6_OPENSSL', '/c',
        '/I'+str(openssl/'include'), root/'runtime/runtime-stage6-vheap.c', '/Fortssl.obj')
    run('cl.exe', '/nologo', '/std:c++17', '/O2', '/MD', '/EHsc', '/DNOMINMAX',
        '/I'+str(openssl/'include'), '/I'+str(source), ROOT/'tests/stage6-registry-memory.cpp',
        'rtssl.obj', 'entry.obj', '/Fe:verify.exe', '/link', '/LIBPATH:'+str(folder), *libs, 'kernel32.lib')
    print(run('node', ROOT/'tests/stage6-registry-memory.cjs', Path.cwd()/'verify.exe'))


def qualify(target, archive, checksum):
    system, machine, _ = consumer['TARGETS'][target]
    check((platform.system(), platform.machine().lower()) == (system, machine), 'wrong host')
    sha = run('git', '-C', ROOT, 'rev-parse', 'HEAD')
    print('registry rehearsal', sha, target, checksum, flush=True)
    kit, obj = unpack(archive, checksum, Path('seed'), sha, target, 'object')
    consumer['runtime'](kit.resolve())
    linked = consumer['link'](obj, 'linked-rc6')
    info = consumer['package'](target, Path('native'), sha, '--prebuilt-rc6', linked)
    root, compiler = unpack(Path('native.tar.gz'), info['tarball']['sha256'], Path('sdk kit'),
                            sha, target, 'executable')
    check(consumer['digest'](compiler) == consumer['digest'](linked), 'compiler changed')
    if target == 'win64-coff':
        windows(root.resolve(), compiler.resolve())
    else:
        subprocess.run(['node', ROOT/'tests/stage6-installed-registry.cjs', root.resolve()],
                       env=dict(os.environ, RUNELLE_TEST_PYTHON=sys.executable), timeout=480, check=True)


if __name__ == '__main__':
    _, host, filename, expected = sys.argv
    original = Path.cwd()
    with tempfile.TemporaryDirectory(prefix='registry test ') as work:
        try:
            os.chdir(work)
            qualify(host, original / filename, expected)
        finally:
            os.chdir(original)
