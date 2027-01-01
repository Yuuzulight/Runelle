"""Isolated Linux x64 trusted fixture, no checked selector."""
from hashlib import sha256
from pathlib import Path
import json
import subprocess
import sys
import tempfile

here = Path(__file__).resolve().parent
root = here.parents[2]
src = root/'tools/stage6/async-v1'
sdk = Path(sys.argv[1]).resolve()
pins = json.loads((root/'tests/async-v1/linux-x64-r12-provider.json').read_bytes())['files']


def verify(path, digest):
    if sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(path)


for rel in ['async-v1/reactor.rmi','async-v1/reactor.o']:
    verify(sdk/rel, pins[rel])
verify(src/'async.runelle', pins['async-v1/async.runelle'])
verify(sdk/'bin/runelle2', '955ce25e73a1de6897dce7ddb1ad239915421ba9ea83dbd10c090c8884c69d60')
verify(sdk/'bin/rc6_3', '9304b11362b785a1e3a5c4e5e5a228b466ae061177323fc02db8761478b93048')
verify(sdk/'bin/rc6', '9304b11362b785a1e3a5c4e5e5a228b466ae061177323fc02db8761478b93048')
base = root/'bootstrap/linux/x64/stage6/runtime-stage6-vheap.c'
verify(base,'66a74faa6b7970e94a49df81836e45caf3cc41fc26ae0a497d1d9f5b668ad0da')
with tempfile.TemporaryDirectory() as folder:
    work = Path(folder)

    def run(*cmd):
        subprocess.run(cmd, cwd=work, check=True, timeout=15,
                       env=dict(PATH='/usr/bin:/bin', HOME=folder, TMPDIR=folder, LC_ALL='C'))

    run('patch', '--fuzz=0', '-o', 'owned.runelle', src/'async.runelle', here/'module.patch')
    verify(work/'owned.runelle','7836741de78190d1725eb0518be692890cc99344a1d4daee6fa3e3bdf6a66477')
    run(sdk/'bin/runelle2', 'build', 'owned.runelle', '--lib', '--import-rmi',
        sdk/'async-v1/reactor.rmi', '--emit-rmi', 'owned.rmi', '-o', 'owned.o')
    (work/'runtime.c').write_bytes(b'\n'.join(p.read_bytes() for p in
        (base, src/'wait.inc', here/'owned.inc')))
    run('cc','-std=c11','-O2','-c','runtime.c','-o','runtime.o')
    verify(work/'owned.rmi','62fdd5a05a708c84f8b8513ec2cbd580039de5796e7235426d63554a5c11ff23')
    verify(work/'owned.o','226097f67687d87a59543b7d3a5696c70b3b05d82fba0da47cfd1970d04f1762')
    for name in ('owned.runelle','owned.o','owned.rmi','runtime.o'):
        print(name,sha256((work/name).read_bytes()).hexdigest(),flush=True)
    run('cc','-std=c11','-O2','-Wall','-Wextra','-Werror',here/'observe.c',
        'runtime.o','owned.o',sdk/'async-v1/reactor.o','-Wl,--wrap=poll,--wrap=close,-z,noexecstack',
        '-o','fixture')
    run(work/'fixture')
