"""Linux x64. Exercise installed async-v1 modules with the installed CLI."""
from pathlib import Path
from hashlib import sha256
import json
import shutil
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent


def args(sdk):
    lib = sdk/'async-v1'
    imports = []
    links = ['--runtime', lib/'runtime.o']
    for name in ['pool', 'reactor', 'async']:
        imports += ['--import-rmi', lib/(name+'.rmi')]
        links += ['--link-obj', lib/(name+'.o')]
    return imports, links


def inventory(sdk):
    # A local consistency check only. The input kit must be authenticated.
    profile = sdk/'async-v1'
    manifest = json.loads((profile/'provider.json').read_bytes())
    rows = manifest.pop('files')
    if manifest != dict(schema='runelle.async-v1.provider.1', module='s6_async_v1',
                        target='x64-elf', admission='trusted-callbacks-only',
                        wait='synchronous-disarm-v1'):
        raise ValueError('provider identity mismatch')
    required = {'bin/rc6', 'bin/rc6_3', 'bin/runelle2.target',
                'stdlib/stage6/pool.runelle', 'stdlib/stage6/reactor.runelle',
                'async-v1/contract.json', 'async-v1/async.runelle', 'async-v1/runtime.o'}
    required.update(f'async-v1/{m}.{e}' for m in ('pool','reactor','async') for e in ('o','rmi'))
    if set(rows) != required or rows['async-v1/contract.json'] != (
            'c8a4193f59234446c701c5982c487373ece3ecf3c1604a4b62b2d8b7e31679fb'):
        raise ValueError('provider inventory mismatch')
    for name in required:
        if sha256((sdk/name).read_bytes()).hexdigest() != rows[name]:
            raise ValueError('unexpected provider component ' + name)
    if (sdk/'bin/runelle2.target').read_bytes() != b'x64-elf':
        raise ValueError('wrong target')


def check(sdk, root):
    inventory(sdk)
    # Check stale-object substitution in a temporary inventory only.
    # The compiler does not enforce this consistency check.
    copy = root/'copy'
    provider = sdk/'async-v1/provider.json'
    for rel in [*json.loads(provider.read_bytes())['files'], 'async-v1/provider.json']:
        (copy/rel).parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(sdk/rel, copy/rel)
    inventory(copy)
    for rel, other in [('async-v1/runtime.o', sdk/'bin/runtime-stage6-vheap.o'),
                       ('async-v1/async.o', sdk/'async-v1/pool.o'),
                       ('async-v1/contract.json', provider)]:
        shutil.copyfile(other, copy/rel)
        try:
            inventory(copy)
        except ValueError:
            pass
        else:
            raise SystemExit('accepted substituted ' + rel)
        shutil.copyfile(sdk/rel, copy/rel)
    cli = sdk/'bin/runelle2'
    imports, links = args(sdk)

    def run(*cmd):
        subprocess.run(cmd, cwd=root, check=True, timeout=20,
                       env=dict(PATH='/usr/bin:/bin', LC_ALL='C', HOME=str(root), TMPDIR=str(root)))

    def symbols(path, *flags):
        return {line.split()[-1] for line in subprocess.check_output(
            ['nm', *flags, path], timeout=10).splitlines()}

    extra = {b'r6_net_wait_v1', b'r6_tcp_start_numeric_v1', b'r6_tcp_finish_v1',
             b'r6_wake_new_v1', b'r6_wake_signal_v1', b'r6_wake_drain_v1'}
    old = symbols(sdk/'bin/runtime-stage6-vheap.o', '-g', '--defined-only')
    exports = symbols(sdk/'async-v1/runtime.o', '-g', '--defined-only')
    if exports != old | extra or old & extra or not extra <= symbols(sdk/'async-v1/async.o', '-u'):
        raise SystemExit('mismatched v1 objects')
    for source in (HERE/'dial.runelle', HERE/'transfer.runelle', HERE/'snapshot.runelle',
                   HERE.parent/'stage6-taskloop-client.runelle',
                   HERE.parent/'stage6-wait-v1/client.runelle', HERE.parent/'stage6-wait-v1/dial.runelle'):
        src = root/'client.runelle'
        src.write_bytes(source.read_bytes().replace(b'import s6_taskloop', b'import s6_async_v1'))
        run(cli, 'check', src, *imports)
        trace = subprocess.check_output([cli, 'run', src, *imports, *links], cwd=root, timeout=20,
                                        env=dict(PATH='/usr/bin:/bin', LC_ALL='C', HOME=str(root), TMPDIR=str(root)))
        run(cli, 'build', src, *imports, *links, '-o', 'client.o', '--emit-exe', 'client')
        if not extra <= symbols(root/'client', '-g', '--defined-only'):
            raise SystemExit('missing v1 entry points')
        for _ in range(5):
            data = subprocess.check_output([root/'client'], cwd=root, timeout=20)
            if data != trace:
                raise SystemExit('run/build trace mismatch')
            if source.name == 'snapshot.runelle' and data != b'0\n0\n0\n-1\n-1\n-2\n-2\n23\n23\n':
                raise SystemExit(f'unexpected snapshot trace {data!r}')
            if source.name == 'transfer.runelle' and data != b'0\n0\n99\n0\n-1\n-1\n-2\n-2\n-3\n-3\n':
                raise SystemExit(f'unexpected transfer trace {data!r}')
        print('PASS', source.relative_to(HERE.parent), 'check/run/build + five replays')
    for target in ('x64-elf', 'arm64-elf', 'arm64-macho', 'win64-coff'):
        run(cli, 'build', sdk/'async-v1/async.runelle', '--lib', *imports[:-2], '--target', target,
            '-o', target+'.o')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='installed async ') as tmp:
        check(Path(sys.argv[1]).resolve(strict=True), Path(tmp))
