"""Build an independent, pinned provider alongside the frozen scalar profile."""
from hashlib import sha256
from pathlib import Path
import shutil
import subprocess
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
PROFILE = 'checked-task-socket-v2'


def digest(p):
    return sha256(p.read_bytes()).hexdigest()


def pin(p, expected):
    if digest(p) != expected:
        raise ValueError(p)


def build(work, kit, env):
    out = kit/'profiles'/PROFILE
    out.mkdir()
    src = HERE.parent/'async-v1'
    fixture = ROOT/'tests/checked-task/socket-v2'
    base = ROOT/'bootstrap/linux/x64/stage6/runtime-stage6-vheap.c'

    def run(*args):
        subprocess.run(args, cwd=work, env=env, check=True, timeout=120)

    run(sys.executable, '-I', HERE/'compiler.py', kit/'bin/rc6_3', work/'compiler2', '--socket')
    compiler = work/'compiler2/rc2'
    pin(work/'compiler2/compiler.runelle', '4b455ba6dbf350afee3dce6a6dad4a43885b3ebb508f9d6fde6fb8ce1856c7a2')
    pin(compiler, '245ca9b2cdceb6ea22e74a83a3e0ef819dda37bb5ddfee74dad78705ed38d2a8')
    for i in range(3):
        pin(work/f'compiler2/{i}.o', 'd04e4ca53e64a1096cae887da022e3dcf60bff1fed1b7c3f2d5df12fb97e3f43')
    shutil.copy(compiler, out/'rc6-task')
    for suffix in ('o','rmi','runelle'):
        name = 'reactor.'+suffix
        shutil.copyfile(kit/'profiles/checked-task-v1'/name, out/name)
    run('/usr/bin/patch','--fuzz=0','-o',out/'owned.runelle',src/'async.runelle',fixture/'module.patch')
    pin(out/'owned.runelle','7836741de78190d1725eb0518be692890cc99344a1d4daee6fa3e3bdf6a66477')
    run(compiler,out/'owned.runelle','--lib','--import-rmi',out/'reactor.rmi',
        '--emit-rmi',out/'owned.rmi','-o',out/'owned.o')
    pin(out/'owned.rmi','62fdd5a05a708c84f8b8513ec2cbd580039de5796e7235426d63554a5c11ff23')
    pin(out/'owned.o','226097f67687d87a59543b7d3a5696c70b3b05d82fba0da47cfd1970d04f1762')
    inputs = [base,src/'wait.inc',fixture/'owned.inc']
    (work/'runtime.c').write_bytes(b'\n'.join(p.read_bytes() for p in inputs))
    for name,source in [('runtime.o','runtime.c'),('consume.o',HERE/'consume.c')]:
        run('/usr/bin/cc','-std=c11','-O2','-c',source,'-o',out/name)
    pin(out/'runtime.o','ded370949f5a1593761c26d87dea5c1751b6ec544d9ee024c6ff87cfc2444fd3')
    pin(out/'consume.o','e5d07e56de84593fb4d1cdce7f7ead5381755d4e3aa8244778d4aeb723e5a12e')
    source = (out/'owned.runelle').read_bytes()
    declarations = {str(source.index(line)):line.decode().split(' {')[0]
                    for line in source.splitlines() if line.startswith(b'export fn ')}
    return dict(schema='runelle.task.review.2', profile=PROFILE, target='x64-elf',
                abi='sysv-x64', module='s6_owned_socket_v2', declarations=declarations,
                roles=['task_step','task_cleanup'], context='scalar-snapshot-v1',
                ownership='single-fresh-loopback-udp', wait='synchronous-disarm-v1',
                forwarding='local-linear-handle-return-v1', maxForwarders=8,
                admission='negative caller drop, nonnegative frame drop',
                linker='--wrap=loop_add_socket_v2',
                inputs={p.name:digest(p) for p in [*inputs,HERE/'consume.c',work/'compiler2/compiler.runelle']},
                files={p.name:digest(p) for p in out.iterdir()})
