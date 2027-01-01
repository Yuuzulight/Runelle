"""Linux x64 runtime evidence for the checked-task-v1 compiler contract.

Provisioning alone never grants permission to compile checked callbacks.
"""
from hashlib import sha256
import json
from pathlib import Path
import runpy
import shutil

HERE = Path(__file__).resolve().parent
PROFILE = 'checked-task-v1'
MODULES = ('pool', 'reactor', 'taskloop')
BIN = ('bin/rc6', 'bin/rc6_3', 'bin/runelle2', 'bin/runelle2.target')
FILES = ('wait.o',) + tuple(f'{m}.{ext}' for m in MODULES for ext in ('runelle', 'rmi', 'o'))
SOURCE = {
    'pool': 'a4b80306bbd62ff43ef7cf0750e474269c72075b2c5794afe5b2c54515cb99ad',
    'reactor': '01669443df0b1b04c6aef047dbb7a06bf29192fd31b78b0fec802000c67eb10d',
    'taskloop': '53e8094aa0a3c7ea158d713b660799a876351d3c458004275063919c5815baca',
}
# Pin the complete reviewed declarations and interfaces. In particular RMI1
# alone cannot distinguish either callback role from an ordinary integer.
INTERFACES = {
    'pool': '5db20de8357486d9e2191cba709d1062b4feade993fcc928f89b09253f776293',
    'reactor': '3ba357d9f8eba1a350cfd1e2b990da55b1f14574a6c5428080009107f19d9ce6',
    'taskloop': '63520314097db5ddebfd68c6211f5af9be1cf77d37700c355463a54a0af2409c',
}


def descriptor(hashes):
    if set(hashes) != set(BIN + FILES):
        raise ValueError('incomplete checked task provider')
    for name in MODULES:
        if hashes[name+'.runelle'] != SOURCE[name] or hashes[name+'.rmi'] != INTERFACES[name]:
            raise ValueError('unreviewed provider declaration or RMI: '+name)
    contract = dict(
        schema='runelle.task/1', profile=PROFILE, target='x64-elf', abi='sysv-x64',
        provider='s6_taskloop', context='copy-i64', wait='sync-v1', frameBytes=112,
        capacity=64, ownerCount=1,
        admission=dict(symbol='loop_add', args=['Handle', 'step', 'cleanup', 'i64', 'i64'],
                       result='i64', commit='nonnegative'),
        roles=dict(step=dict(type='fn(Handle)->i64', reads=['task_pc', 'task_context', 'task_value'],
                             tail=['task_yield', 'task_sleep']),
                   cleanup=dict(type='fn(Handle)->i64', reads=['task_status', 'task_context'], tail=[])),
        directOwnerCalls=dict(s6_taskloop=['loop_new', 'loop_add', 'loop_run'],
                              s6_reactor=['cancel_new', 'cancel', 'cancel_free']),
        sha256=hashes)
    return (json.dumps(contract, sort_keys=True, separators=(',', ':'))+'\n').encode('ascii')


def build(work, image, compiler, target, run):
    if target != 'x64-elf' or (image/BIN[3]).read_bytes() != b'x64-elf':
        raise ValueError('checked-task-v1 requires Linux x64')
    out = image/'profiles'/PROFILE
    out.mkdir(parents=True)
    shared = HERE.parent/'async-v1'
    base = runpy.run_path(str(shared/'build.py'))['numeric_source'](work)
    # Same translation unit as the reviewed da853523 wait-only candidate.
    # Never link the separate trusted dial or wake extensions into this object.
    scratch = work/PROFILE
    scratch.mkdir()
    (scratch/'runtime-stage6-vheap.c').write_bytes(base)
    (scratch/'runtime.c').write_bytes(b'#include "runtime-stage6-vheap.c"\n'+(shared/'wait.inc').read_bytes())
    run('cc', '-std=c11', '-O2', '-Wall', '-Wextra', '-Wpedantic', '-Werror',
        '-c', scratch/'runtime.c', '-o', out/'wait.o')
    imports = []
    for name in MODULES:
        src = (HERE if name == 'taskloop' else image/'stdlib/stage6')/(name+'.runelle')
        if sha256(src.read_bytes()).hexdigest() != SOURCE[name]:
            raise ValueError('unreviewed provider: '+name)
        source = out/src.name
        shutil.copyfile(src, source)
        interface = out/(name+'.rmi')
        run(compiler, source, '--lib', '--target', target, *(imports if name == 'taskloop' else []),
            '--emit-rmi', interface, '-o', out/(name+'.o'))
        imports.extend(['--import-rmi', interface])
    hashes = {name: sha256((image/name).read_bytes()).hexdigest() for name in BIN}
    hashes.update({name: sha256((out/name).read_bytes()).hexdigest() for name in FILES})
    if hashes[BIN[0]] != hashes[BIN[1]]:
        raise ValueError('compiler aliases differ')
    data = descriptor(hashes)
    (out/'contract.json').write_bytes(data)
    # Included in the authenticated installation inventory, outside profiles/.
    # The release owner must authenticate this pin independently of the profile.
    (image/'bin/checked-task-v1.sha256').write_bytes((sha256(data).hexdigest()+'\n').encode('ascii'))
