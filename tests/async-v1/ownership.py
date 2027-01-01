"""Strict gate from fa6f7574. Only check the snippets, never execute."""
from pathlib import Path
import subprocess
import sys
import tempfile

from installed import args

sdk = Path(sys.argv[1]).resolve(strict=True)
imports, _ = args(sdk)
cli = sdk/'bin/runelle2'
with tempfile.TemporaryDirectory(prefix='async admission ') as tmp:
    root = Path(tmp)

    def invoke(*cmd, check):
        return subprocess.run(cmd, cwd=root, timeout=20, check=check, stdout=subprocess.PIPE,
                              env=dict(PATH='/usr/bin:/bin', HOME=tmp, TMPDIR=tmp, LC_ALL='C'))

    # Diagnostic check only. Never build, link or run the following snippets.
    base = """program
import s6_async_v1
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
    if gaps:
        raise SystemExit('checked task admission is unavailable')
