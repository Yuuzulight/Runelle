"""Frozen Linux R12 preconditions only. No transfer implementation."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile

here = Path(__file__).resolve().parent
compiler, sdk = [Path(p).resolve(strict=True) for p in sys.argv[1:]]
pins = json.loads((here.parent/'async-v1/linux-x64-r12-provider.json').read_text())['files']


def verify(path, digest):
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(path)


verify(compiler, '7f5ddce91b05bc8934841d0ff48dcf42fbd5eb017e5d3660cd3fcac1df20d5e7')
modules = ['pool','reactor','async']
objects = [sdk/(n+'.o') for n in ['runtime', *modules]]
interfaces = [sdk/(n+'.rmi') for n in modules]
for path in objects + interfaces:
    verify(path, pins['async-v1/'+path.name])

with tempfile.TemporaryDirectory() as work:
    root = Path(work)
    source = root/'client.runelle'
    imports = [a for path in interfaces for a in ('--import-rmi',path)]
    cmd = [compiler,'--tv1',source,*imports,'-o']
    good = (here/'positive.runelle').read_text()
    source.write_text(good)
    subprocess.run([*cmd,root/'client.o'],check=True,capture_output=True,timeout=10)
    for name, inputs in [('scalar',[root/'client.o',*objects]),
                         ('disarm',[here/'socket-disarm.c',objects[0],'-Wl,--wrap=poll'])]:
        subprocess.run(['/usr/bin/cc',*inputs,'-Wl,-z,noexecstack','-o',root/name],
                       check=True,timeout=10)
        subprocess.run([root/name],check=True,timeout=10)
    cases = [
        ('task_yield(f,1)','task_poll(f,1,f,1)'),
        ('task_yield(f,1)','task_dial_v1(f,1,f,1)'),
        ('task_yield(f,1)','i64(u64(task_socket_v1(f)))'),
        ('return 23','return r6_net_close(f)'),
        ('task_status(f) == 0 { return 0','task_status(f) == 0 { return r6_net_close(f)'),
        ('finish,65,5000','finish,i64(u64(scope)),5000'),
        ('if idx < 0','if idx <= 0'),
        ('let status = loop_run(scope)','r6_net_close(scope) let status = loop_run(scope)'),
    ]
    for old,new in cases:
        if good.count(old) != 1:
            raise ValueError(old)
        source.write_text(good.replace(old,new))
        out = root/'refused.o'
        p = subprocess.run([*cmd,out],capture_output=True,timeout=10)
        if p.returncode != 2 or out.exists() or b'checked-task-v1:' not in p.stderr+p.stdout:
            raise AssertionError((new,p.returncode,p.stderr,p.stdout))
    print('PASS scalar, 4 disarm paths, 3 slot reuses,',len(cases),'compiler refusals')
