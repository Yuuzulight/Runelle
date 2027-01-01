"""Additional Linux x64 parity checks for the native pilot, using only reviewed clients."""
from hashlib import sha256
from pathlib import Path
from subprocess import run
import sys
import tempfile

kit = Path(sys.argv[1]).resolve(strict=True)
cli = kit/'bin/runelle2'
fixture = Path(__file__).resolve().parent/'positive.runelle'
selector = ['--task-profile', 'checked-task-v1']
if cli.read_bytes()[:4] != b'\x7fELF':
    raise SystemExit('expected native launcher')
run(['/usr/bin/sha256sum','--quiet','--strict','-c','SHA256SUMS'],cwd=kit,check=True)
with tempfile.TemporaryDirectory(prefix='installed native profile ') as work:
    root = Path(work)
    source = root/'input with spaces.runelle'
    source.write_bytes(fixture.read_bytes())
    def invoke(*args, status=0):
        result = run([cli,*args], cwd=root, capture_output=True, timeout=25,
                     env=dict(PATH='/nonexistent', LC_ALL='C', HOME=work, TMPDIR=work))
        if result.returncode != status:
            raise AssertionError((args,result.returncode,result.stderr))
    invoke('check',*selector,source)
    invoke('run',source,*selector)
    invoke('build',source,*selector,'--emit-exe','first')
    invoke('build',*selector,source,'--emit-exe','second')
    image = (root/'first').read_bytes()
    if image != (root/'second').read_bytes():
        raise AssertionError('linked bytes changed')
    run([root/'first'],cwd=root,check=True,timeout=10)
    invoke('build',source,*selector,'--emit-exe','first',status=1)
    (root/'redirect').symlink_to(root/'first')
    invoke('build',source,*selector,'--emit-exe','redirect',status=1)
    for cmd in ('check','run','build'):
        for opts in (['--task-profile=checked-task-v1'],['--task-profile'],
                     [*selector,'--runtime','bad'],[*selector,'--import-rmi','bad'],
                     [*selector,'--target','x64-elf'],selector*2):
            invoke(cmd,source,*opts,status=1)
    if (root/'first').read_bytes()!=image or source.read_bytes()!=fixture.read_bytes():
        raise AssertionError('unexpected mutation')
    print('PASS two identical native builds, check/run, 20 option/output controls',sha256(image).hexdigest())
