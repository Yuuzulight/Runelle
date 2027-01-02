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
    prefix = Path('unsupported')
    installer = root / 'tools/stage6/install-native.py'
    refusal = subprocess.run([sys.executable, '-I', installer, prefix, '--registry', 'curl'],
                             capture_output=True, timeout=30)
    check(refusal.returncode == 2 and b'runtime registry transport' in refusal.stderr and not prefix.exists(),
          'unsupported Windows transport was not refused')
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

    prefix = Path.cwd() / 'installed sdk'
    subprocess.run([sys.executable, '-I', installer, prefix, '--registry', 'runtime'],
                   check=True, timeout=300)
    subprocess.run(['node', ROOT/'tests/stage6-registry-ntfs.cjs', prefix], check=True, timeout=180)
    cli = prefix/'bin/runelle2.exe'
    first = Path('first.runelle')
    second = Path('second.runelle')
    first.write_bytes(b'fn main()->i64 {\n let x 1;\n return (x;\n}\n')
    second.write_bytes(b'fn main()->i64 {\n return bad\n}\n')
    result = subprocess.run([cli, 'check', '--keep-going', first, second],
                            capture_output=True, timeout=30)
    expected = (b"first.runelle:2:8: error: expected '='\n let x 1;\n       ^\n"
                b"first.runelle:3:11: error: expected ')'\n return (x;\n          ^\n"
                b'error: check failed for input 1\n'
                b'second.runelle:2:9: error: unknown name\n return bad\n        ^\n'
                b'error: check failed for input 2\n')
    check(result.returncode == 2 and not result.stdout and
          result.stderr.replace(b'\r\n', b'\n') == expected,
          f'installed batch diagnostics: {result.returncode} {result.stderr[:400]!r}')
    second.write_bytes(b'fn main()->i64 { return 0 }\n')
    run(cli, 'check', '--keep-going', second)
    for profile in ('checked-task-v1', 'checked-task-socket-v2'):
        result = subprocess.run([cli, 'check', second, '--task-profile', profile],
                                capture_output=True, timeout=30)
        check(result.returncode == 1 and b'unexpected argument for check: --task-profile' in result.stderr,
              'unsupported checked selector was not refused')
    print('PASS installed Windows diagnostics and two unsupported selector refusals')
    for row in (prefix/'SHA256SUMS').read_text().splitlines():
        digest, filename = row.split('  ', 1)
        check(consumer['digest'](prefix / filename) == digest, 'installation changed')
    print('PASS installed Windows SHA256SUMS', consumer['digest'](prefix/'SHA256SUMS'))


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
    with tempfile.TemporaryDirectory(prefix='registry test ', dir=os.getenv('RUNNER_TEMP')) as work:
        try:
            os.chdir(work)
            qualify(host, original / filename, expected)
        finally:
            os.chdir(original)
