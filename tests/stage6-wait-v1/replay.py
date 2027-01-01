"""Linux x64, trusted #433 install. No writes to checkout or installation."""
from hashlib import sha256
from pathlib import Path
from subprocess import check_output
import sys
import tempfile

here = Path(__file__).resolve().parent
prefix = Path(sys.argv[1]).resolve(strict=True)
cli = prefix / 'bin/runelle2'
lib = prefix / 'stdlib/stage6'
base = here.parents[1] / 'bootstrap/linux/x64/stage6/runtime-stage6-vheap.c'
pins = {
    base: '66a74faa6b7970e94a49df81836e45caf3cc41fc26ae0a497d1d9f5b668ad0da',
    lib/'pool.runelle': 'a4b80306bbd62ff43ef7cf0750e474269c72075b2c5794afe5b2c54515cb99ad',
    lib/'reactor.runelle': '01669443df0b1b04c6aef047dbb7a06bf29192fd31b78b0fec802000c67eb10d',
    lib/'taskloop.runelle': 'd4f0c53df253b9c1fd6d4db2ba7ea479eff5d0a10fdaad702714037a6fc1c9d0',
}
for path, pin in pins.items():
    if sha256(path.read_bytes()).hexdigest() != pin:
        raise SystemExit(f'expected frozen #433 source at {path}')

with tempfile.TemporaryDirectory(prefix='wait v1 ') as tmp:
    root = Path(tmp)

    def run(*args):
        return check_output(args, cwd=root, timeout=30,
                            env=dict(PATH='/usr/bin:/bin', LC_ALL='C', HOME=tmp, TMPDIR=tmp))

    flags = ['cc', '-std=c11', '-O2', '-Wall', '-Wextra', '-Wpedantic', '-Werror']
    run(*flags, here/'wait.c', '-Wl,--wrap=poll', '-pthread', '-o', 'wait')
    print(run(root/'wait').decode().strip())
    run(*flags, '-c', here/'runtime.c', '-o', 'wait.o')
    run(*flags, '-c', base, '-o', 'base.o')

    def symbols(obj):
        return {line.split()[-1] for line in run('nm', '-g', '--defined-only', obj).splitlines()}

    old = symbols('base.o')
    if b'r6_net_wait_v1' in old or symbols('wait.o') != old | {b'r6_net_wait_v1'}:
        raise SystemExit('unexpected runtime symbol delta')

    (root/'taskloop.runelle').write_bytes((lib/'taskloop.runelle').read_bytes())
    run('git', 'apply', '--whitespace=error-all', here/'taskloop.patch')
    imports = []
    links = ['--runtime', 'wait.o']
    for module in ('pool', 'reactor', 'taskloop'):
        source = lib / (module + '.runelle')
        deps = imports if module == 'taskloop' else []
        if module == 'taskloop':
            run(cli, 'build', source, '--lib', *deps, '--emit-rmi', 'old.rmi', '-o', 'old.o')
            source = root/'taskloop.runelle'
        run(cli, 'build', source, '--lib', *deps, '--emit-rmi', module+'.rmi', '-o', module+'.o')
        imports.extend(['--import-rmi', module+'.rmi'])
        links.extend(['--link-obj', module+'.o'])

    if (root/'old.rmi').read_bytes() != (root/'taskloop.rmi').read_bytes():
        raise SystemExit('taskloop RMI changed')
    for target in ('x64-elf', 'arm64-elf', 'arm64-macho', 'win64-coff'):
        run(cli, 'build', 'taskloop.runelle', '--lib', *imports[:-2], '--target', target,
            '-o', target+'.o')
    for client in (here.parent/'stage6-taskloop-client.runelle', here/'client.runelle'):
        run(cli, 'check', client, *imports)
        run(cli, 'run', client, *imports, *links)
        run(cli, 'build', client, *imports, *links, '-o', 'client.o', '--emit-exe', 'client')
        for _ in range(5):
            run(root/'client')
        print('PASS', client.name, 'installed check/run/build and five native replays')

    # Qualify the optional numeric dial pair separately from the wait-only ABI.
    run(*flags, here/'saturation.c', '-Wl,--wrap=getaddrinfo', '-pthread', '-o', 'saturation')
    print(run(root/'saturation').decode().strip())
    run(*flags, '-c', here/'connect.c', '-o', 'connect.o')
    if symbols('connect.o') != symbols('wait.o') | {b'r6_tcp_start_numeric_v1', b'r6_tcp_finish_v1'}:
        raise SystemExit('unexpected connect symbol delta')
    dial = here/'dial.runelle'
    dial_links = ['--runtime', 'connect.o', *links[2:]]
    run(cli, 'check', dial, *imports)
    run(cli, 'run', dial, *imports, *dial_links)
    run(cli, 'build', dial, *imports, *dial_links, '-o', 'dial.o', '--emit-exe', 'dial')
    for _ in range(5):
        run(root/'dial')
    print('PASS numeric dial, 16 connected, 4 cancelled, five native replays')
