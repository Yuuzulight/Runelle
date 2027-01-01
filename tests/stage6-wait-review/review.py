"""Linux x64 only. Use a trusted, unmodified #433 checkout install."""
from hashlib import sha256
from pathlib import Path
from shutil import copytree
from subprocess import run
import sys
from tempfile import TemporaryDirectory

here = Path(__file__).resolve().parent
proto = here.parent / 'stage6-wait-v1'
runtime = here.parents[1] / 'bootstrap/linux/x64/stage6/runtime-stage6-vheap.c'
if len(sys.argv) not in (2,3) or sys.argv[2:] not in ([], ['--require-enforcement']):
    raise SystemExit('review.py PREFIX [--require-enforcement]')
prefix = Path(sys.argv[1]).resolve(strict=True)
lib = Path('stdlib/stage6')
pins = {
    runtime: '66a74faa6b7970e94a49df81836e45caf3cc41fc26ae0a497d1d9f5b668ad0da',
    proto/'runtime.c': '8cae8028dbbf0bb373beb244e3a83b61d5dd08933bbe2ce8f9880c540c8a0864',
    proto/'taskloop.patch': 'f448d9b62ebd4edf50bd7afe98f5dd09783c55e444afe564ba2d39e83fbb4bca',
    prefix/lib/'pool.runelle': 'a4b80306bbd62ff43ef7cf0750e474269c72075b2c5794afe5b2c54515cb99ad',
    prefix/lib/'reactor.runelle': '01669443df0b1b04c6aef047dbb7a06bf29192fd31b78b0fec802000c67eb10d',
    prefix/lib/'taskloop.runelle': 'd4f0c53df253b9c1fd6d4db2ba7ea479eff5d0a10fdaad702714037a6fc1c9d0',
}
for path, digest in pins.items():
    if sha256(path.read_bytes()).hexdigest() != digest:
        raise SystemExit(f'unreviewed input {path}')

with TemporaryDirectory(prefix='review wait ') as tmp:
    root = Path(tmp)
    kit = copytree(prefix, root/'kit')
    cli = kit/'bin/runelle2'

    def invoke(*args, cwd=root, check=True):
        return run(args, cwd=cwd, check=check, timeout=30, stdout=-1,
                   env=dict(PATH='/usr/bin:/bin', LC_ALL='C', HOME=tmp, TMPDIR=tmp))

    obj = Path('bin/runtime-stage6-vheap.o')
    invoke('cc', '-std=c11', '-O2', '-Wall', '-Werror', '-c', proto/'runtime.c',
           '-o', kit/obj)
    invoke('git', 'apply', '--whitespace=error-all', proto/'taskloop.patch', cwd=kit/lib)
    imports, links = [], []
    for name in ['pool', 'reactor', 'taskloop']:
        deps = imports if name == 'taskloop' else []
        invoke(cli, 'build', kit/lib/(name+'.runelle'), '--lib', *deps,
               '--emit-rmi', name+'.rmi', '-o', name+'.o')
        imports.extend(['--import-rmi', name+'.rmi'])
        links.extend(['--link-obj', name+'.o'])

    def symbols(path):
        return {line.split()[-1] for line in invoke('nm','-g','--defined-only',path).stdout.splitlines()}

    old = symbols(prefix/obj)
    wait = b'r6_net_wait_v1'
    if wait in old or symbols(kit/obj) != old | {wait} or wait not in invoke('nm','-u','taskloop.o').stdout.split():
        raise SystemExit('unmatched runtime/module pair')
    for client, output in [(here/'transfer.runelle', b'0\n0\n99\n0\n-1\n-1\n-2\n-2\n-3\n-3\n'),
                           (proto/'client.runelle', None)]:
        invoke(cli, 'check', client, *imports)
        invoke(cli, 'build', client, *imports, *links, '-o', 'app.o', '--emit-exe', 'app')
        if wait not in symbols('app'):
            raise SystemExit('missing linked wait implementation')
        for result in [invoke(cli,'run',client,*imports,*links), invoke(root/'app')]:
            if output is not None and result.stdout != output:
                raise SystemExit(f'unexpected cleanup/result trace {result.stdout!r}')
        print('PASS installed pair without overrides', client.name)

    # Diagnostic check only. Never build, link or run the following snippets.
    base = """program
import s6_taskloop
extern fn r6_free(h:Handle)->i64
fn step(f:Handle)->i64 { return 0 }
fn done(f:Handle)->i64 { return 0 }
fn add(s:Handle)->i64 { return loop_add(s,step,done,0,5000) }
fn main()->i64 { return 0 }
"""
    cases = {
        'control': base,
        'arity': base.replace('step(f:Handle)', 'step()'),
        'wrong parameter': base.replace('step(f:Handle)', 'step(f:u64)'),
        'wrong cleanup': base.replace('done(f:Handle)', 'done()'),
        'frame escape': base.replace('return 0', 'return i64(u64(f))', 1),
        'frame release': base.replace('return 0', 'return r6_free(f)', 1),
        'bare transition': base.replace('return 0', 'return 1', 1),
        'double transition': base.replace('return 0', 'task_yield(f,1) return task_yield(f,2)', 1),
        'cleanup transition': base.replace('done(f:Handle)->i64 { return 0', 'done(f:Handle)->i64 { return task_yield(f,1)'),
        'wrong helper': base.replace('return 0', 'return task_block(f,1,done,0)', 1),
        'frame to helper': base.replace('fn step', 'fn job(x:i64,t:Handle,d:i64)->i64 { return 0 }\nfn step')
                               .replace('step(f:Handle)->i64 { return 0', 'step(f:Handle)->i64 { return task_block(f,1,job,i64(u64(f)))'),
        'after admission': base.replace('fn add(s:Handle)->i64 { return loop_add(s,step,done,0,5000) }',
                                       'fn add(s:Handle,h:Handle)->i64 { let n = loop_add(s,step,done,i64(u64(h)),5000) if n >= 0 { r6_free(h) } return n }')
                               .replace('done(f:Handle)->i64 { return 0', 'done(f:Handle)->i64 { return r6_free(Handle(u64(task_context(f))))'),
        'missing callback': base.replace('s,step,done','s,absent,done'),
        'missing budget': base.replace(',0,5000)',',0)'),
    }
    gaps = []
    for name, source in cases.items():
        (root/'probe.runelle').write_text(source)
        rc = invoke(cli, 'check', 'probe.runelle', *imports, check=False).returncode
        print('check only', name, rc)
        if name != 'control' and not rc:
            gaps.append(name)
        if rc not in (0,2) or (name == 'control' and rc) or (name.startswith('missing') and not rc):
            raise SystemExit('unexpected diagnostic')
    print('Compiler enforcement gaps', len(gaps), gaps)
    if gaps and '--require-enforcement' in sys.argv:
        raise SystemExit('checked task admission is unavailable')
