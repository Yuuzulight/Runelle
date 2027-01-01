"""Optional Debian Linux x64 rehearsal using a trusted local kit and local Docker.
Never downloads an image or mounts the host. Run only on a trusted build machine.
"""
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def filesystem(tar, kit):
    arch = output('/usr/bin/cc', '-dumpmachine')
    major = output('/usr/bin/cc', '-dumpversion')
    if arch != 'x86_64-linux-gnu' or not major.isdigit():
        raise ValueError('requires Debian x64 GCC')
    lib = Path('/usr/lib') / arch
    gcc = Path('/usr/lib/gcc') / arch / major
    support = Path('/usr/libexec/gcc') / arch / major
    # rc6 emits the actual objects. Only the host link driver and C runtime
    # are needed to link user projects. No compiler frontend or JS installed.
    files = {Path('/bin/sh'), Path('/usr/bin/cc'), Path('/usr/bin/ld'),
             Path('/usr/bin/as'), support / 'collect2', support / 'liblto_plugin.so',
             lib / 'libstdc++.so.6', lib / 'libgcc_s.so.1', lib / 'libm.so.6'}
    for path in sorted(files):
        deps = output('ldd', path)
        files.update(Path(dep) for dep in re.findall(r'(/[^\s]+) \(0x', deps))
    files.update([lib / 'libc.so', lib / 'libc_nonshared.a', lib / 'Scrt1.o',
                  gcc / 'libgcc.a', gcc / 'libgcc_s.so'])
    files.update(lib.glob('crt*.o'))
    files.update(gcc.glob('crt*.o'))
    for path in sorted(files):
        if not path.is_file() or not str(path).startswith(('/bin/', '/usr/bin/', '/lib', '/usr/lib')):
            raise ValueError(path)
        tar.add(path, arcname=str(path)[1:], recursive=False)
    with tarfile.open(kit) as bundle:
        for entry in bundle:
            if not entry.isfile() or '..' in entry.name.split('/') or not (
                    entry.name.startswith(('bin/', 'stdlib/')) or entry.name == 'SHA256SUMS'):
                raise ValueError(entry.name)
            data = bundle.extractfile(entry).read()
            entry.name = 'tools/' + entry.name
            tar.addfile(entry, io.BytesIO(data))


def exercise(image):
    session = ['docker', 'run', '--pull=never', '--rm', '-i', '--read-only', '--network=none',
               '--user=1000:1000', '--cap-drop=ALL', '--security-opt=no-new-privileges',
               '--tmpfs=/tmp:exec,nosuid,nodev,mode=1777', '-e', 'PATH=/tools/bin:/usr/bin:/bin', image]
    subprocess.run([*session, '/bin/sh', '-eu'], input=b"""
cd /tmp
for name in node nodejs npm npx python python3; do
    if command -v "$name"; then exit 1; fi
done
runelle2 pkg init "demo app" hello
src="demo app/src/main.runelle"
runelle2 check "$src"
runelle2 fmt "$src" > clean.runelle
runelle2 fmt --check clean.runelle
test "$(runelle2 run "$src")" = 'Hello from hello!'
runelle2 test "$src"
test "$(runelle2 eval -e '6 * 7')" = 42
runelle2 migrate --dry-run "$src"
math=/tools/stdlib/stage6/math.runelle
runelle2 doc "$math" > math.md
test -s math.md
runelle2 build "$math" --lib --emit-rmi math.rmi -o math.o
runelle2 inspect math.rmi > inspect.txt
test -s inspect.txt
if test -x /tools/bin/runelle2-graph-core; then
    runelle2-graph-core --module math math.rmi math.rmi
    runelle2-migrate-core --check "$src"
fi
printf '%s' '{"entry":"main","out":"build/demo","modules":{"main":{"src":"clean.runelle"}}}' > runelle2.json
runelle2 build-graph --json
test "$(./build/demo)" = 'Hello from hello!'
""", check=True, timeout=90)
    stream = b''
    for index, method in enumerate(('initialize', 'shutdown', 'exit')):
        msg = dict(jsonrpc='2.0', method=method, params={})
        if method != 'exit':
            msg['id'] = index
        data = json.dumps(msg).encode()
        stream += b'Content-Length: %d\r\n\r\n' % len(data) + data
    reply = subprocess.check_output([*session, 'runelle2-lsp', '--stdio'], input=stream, timeout=30)
    if b'"capabilities"' not in reply or b'"error"' in reply:
        raise ValueError('LSP initialization failed')


if __name__ == '__main__':
    kit = Path(sys.argv[1])
    if hashlib.sha256(kit.read_bytes()).hexdigest() != sys.argv[2]:
        raise ValueError('candidate digest mismatch')
    with tempfile.TemporaryFile() as rootfs:
        with tarfile.open(fileobj=rootfs, mode='w', dereference=True) as tar:
            filesystem(tar, kit)
        rootfs.seek(0)
        image = subprocess.check_output(['docker', 'import', '-'], stdin=rootfs, text=True).strip()
    try:
        exercise(image)
        print('PASS offline Linux x64 consumer', sys.argv[2])
    finally:
        subprocess.run(['docker', 'image', 'rm', image], check=True)
