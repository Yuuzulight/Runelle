"""Linux x64. Exercise installed async-v1 modules with the installed CLI."""
from pathlib import Path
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


def check(sdk, root):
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
    for source in (HERE/'dial.runelle', HERE/'transfer.runelle', HERE.parent/'stage6-taskloop-client.runelle',
                   HERE.parent/'stage6-wait-v1/client.runelle', HERE.parent/'stage6-wait-v1/dial.runelle'):
        src = root/'client.runelle'
        src.write_bytes(source.read_bytes().replace(b'import s6_taskloop', b'import s6_async_v1'))
        run(cli, 'check', src, *imports)
        run(cli, 'run', src, *imports, *links)
        run(cli, 'build', src, *imports, *links, '-o', 'client.o', '--emit-exe', 'client')
        if not extra <= symbols(root/'client', '-g', '--defined-only'):
            raise SystemExit('missing v1 entry points')
        for _ in range(5):
            data = subprocess.check_output([root/'client'], cwd=root, timeout=20)
            if source.name == 'transfer.runelle' and data != b'0\n0\n99\n0\n-1\n-1\n-2\n-2\n-3\n-3\n':
                raise SystemExit(f'unexpected transfer trace {data!r}')
        print('PASS', source.relative_to(HERE.parent), 'check/run/build + five replays')
    for target in ('x64-elf', 'arm64-elf', 'arm64-macho', 'win64-coff'):
        run(cli, 'build', sdk/'async-v1/async.runelle', '--lib', *imports[:-2], '--target', target,
            '-o', target+'.o')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='installed async ') as tmp:
        check(Path(sys.argv[1]).resolve(strict=True), Path(tmp))
