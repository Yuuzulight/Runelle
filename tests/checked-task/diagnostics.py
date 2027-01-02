"""Verify installed Linux diagnostics and separation from checked admission."""
from pathlib import Path
from subprocess import run
import sys
from tempfile import TemporaryDirectory

kit = Path(sys.argv[1]).resolve(strict=True)
cli = kit/'bin/runelle2'
here = Path(__file__).resolve().parent
run(['/usr/bin/sha256sum','--quiet','--strict','-c','SHA256SUMS'],cwd=kit,check=True)

with TemporaryDirectory(prefix='diagnostics ') as folder:
    root = Path(folder)

    def check(status, *args):
        p = run(args, cwd=root, capture_output=True, timeout=20,
                env=dict(PATH='/usr/bin:/bin', LC_ALL='C', HOME=folder, TMPDIR=folder))
        if p.returncode != status or p.stdout or folder.encode() in p.stderr:
            raise AssertionError((args, p.returncode, p.stderr))
        return p.stderr

    a = root/'first.runelle'
    b = root/'second.runelle'
    a.write_bytes(b'fn main()->i64 {\n let x 1;\n return (x;\n}\n')
    b.write_bytes(b'fn main()->i64 {\n return bad\n}\n')
    first = b"first.runelle:2:8: error: expected '='\n let x 1;\n       ^\n"
    if check(2,cli,'check',a) != first + b'error: check failed\n':
        raise AssertionError('legacy diagnostic')
    expected = (first + b"first.runelle:3:11: error: expected ')'\n return (x;\n          ^\n"
                b'error: check failed for input 1\n'
                b'second.runelle:2:9: error: unknown name\n return bad\n        ^\n'
                b'error: check failed for input 2\n')
    if check(2,cli,'check','--keep-going',a,b) != expected:
        raise AssertionError('batch diagnostics')
    b.write_bytes(b'fn main()->i64 { return 0 }\n')
    check(0,cli,'check','--keep-going',b)
    for name, flag, source in [('checked-task-v1','--tv1',here/'positive.runelle'),
                               ('checked-task-socket-v2','--tv2',here/'socket-v2/forwarding.runelle')]:
        check(0,cli,'check',source,'--task-profile',name)
        check(1,cli,'check','--keep-going',source,'--task-profile',name)
        # A valid ordinary program must never pass a mixed private invocation.
        # Match launcher staging. The sealed profile itself stays read-only.
        staged = root/name
        staged.write_bytes((kit/'profiles'/name/'rc6-task').read_bytes())
        staged.chmod(0o500)
        check(2,staged,'--diagnose',flag,b)
print('PASS installed legacy, batch, valid and two checked profile boundaries')
