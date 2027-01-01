"""Trusted #433 install only. Never link or run a negative probe."""
from hashlib import sha256
from pathlib import Path
from subprocess import run
from tempfile import TemporaryDirectory
import sys

here = Path(__file__).resolve().parent
prefix = Path(sys.argv[1]).resolve(strict=True)
cli = prefix / 'bin/runelle2'
pins = {
    'pool': 'a4b80306bbd62ff43ef7cf0750e474269c72075b2c5794afe5b2c54515cb99ad',
    'reactor': '01669443df0b1b04c6aef047dbb7a06bf29192fd31b78b0fec802000c67eb10d',
    'taskloop': 'd4f0c53df253b9c1fd6d4db2ba7ea479eff5d0a10fdaad702714037a6fc1c9d0',
}
with TemporaryDirectory(prefix='task contract ') as tmp:
    root = Path(tmp)

    def invoke(*args, expected=0):
        p = run([cli, *args], cwd=root, timeout=30, capture_output=True,
                env=dict(PATH='/usr/bin:/bin', LC_ALL='C', HOME=tmp, TMPDIR=tmp))
        if p.returncode != expected:
            raise RuntimeError((args, p.returncode, p.stderr))
        if expected == 2 and b'negative.runelle:' not in p.stderr:
            raise RuntimeError(p.stderr)
        return p.stdout

    imports, links = [], []
    for name, digest in pins.items():
        lib = prefix/'stdlib/stage6'/(name+'.runelle')
        if sha256(lib.read_bytes()).hexdigest() != digest:
            raise SystemExit('unreviewed installed module ' + name)
        deps = imports if name == 'taskloop' else []
        invoke('build', lib, '--lib', *deps, '--emit-rmi', name+'.rmi', '-o', name+'.o')
        imports.extend(['--import-rmi', name+'.rmi'])
        links.extend(['--link-obj', name+'.o'])

    client = here/'snapshot.runelle'
    invoke('check', client, *imports)
    invoke('build', client, *imports, *links, '-o', 'app.o', '--emit-exe', 'app')
    for output in [invoke('run', client, *imports, *links),
                   run([root/'app'], cwd=root, timeout=10, check=True, capture_output=True).stdout]:
        if output != b'0\n0\n0\n-1\n-1\n-2\n-2\n23\n23\n':
            raise RuntimeError(output)
    print('PASS snapshot check/run/build/replay')

    text = client.read_text()
    for label, old, new in [
        ('wrong step arity', 'advance(f:Handle)', 'advance(f:Handle,extra:i64)'),
        ('wrong step type', 'advance(f:Handle)', 'advance(f:u64)'),
        ('wrong cleanup', 'finish(f:Handle)', 'finish(f:Handle,extra:i64)'),
        ('moved access', 'let byte = view[0]', 'let byte = source[0]'),
        ('loan mutation', 'let byte = view[0]', 'sink[0] = 9 let byte = view[0]'),
        ('loan escape', 'let byte = view[0]', 'let byte = i64(u64(view))'),
        ('release loan', 'let byte = view[0]', 'r6_free(view) let byte = view[0]'),
    ]:
        if text.count(old) != 1:
            raise RuntimeError(old)
        (root/'negative.runelle').write_text(text.replace(old, new))
        invoke('check', 'negative.runelle', *imports, expected=2)
        print('REFUSED', label)

    # Characterize local signature bypasses with check only.
    for label, old, new in [
        ('raw word', 'admit(scope,advance,finish,byte,ms)', 'admit(scope,0u64,finish,byte,ms)'),
        ('role swap', 'admit(scope,advance,finish,byte,ms)', 'admit(scope,finish,advance,byte,ms)'),
        ('frame escape', 'return 23', 'return i64(u64(f))'),
    ]:
        if text.count(old) != 1:
            raise RuntimeError(old)
        (root/'gap.runelle').write_text(text.replace(old, new))
        invoke('check', 'gap.runelle', *imports)
        print('UNCHECKED', label)

    # Benign declarations with unused parameters. Never link their objects.
    interfaces = []
    for i, kind in enumerate(['fn(Handle)->i64', 'fn(u64)->i64', 'u64']):
        source = f'module probe\nexport fn receive(cb:{kind})->i64 {{ return 0 }}\n'
        (root/'probe.runelle').write_text(source)
        invoke('build', 'probe.runelle', '--lib', '--emit-rmi', f'{i}.rmi', '-o', f'{i}.o')
        interfaces.append((root/f'{i}.rmi').read_bytes())
    if len(set(interfaces)) != 1 or b'FN receive 1 u64 -> i64' not in interfaces[0]:
        raise SystemExit('interface changed, re-evaluate RMI1 boundary')
    print('RMI1 erasure reproduced', sha256(interfaces[0]).hexdigest())
