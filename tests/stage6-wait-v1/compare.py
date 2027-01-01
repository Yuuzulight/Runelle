"""Linux x64. Use a trusted #433 SDK and frozen benchmark Git objects."""
from hashlib import sha256
from pathlib import Path
import shutil
from subprocess import check_output, run
import sys
import tempfile

here = Path(__file__).resolve().parent
async_dir = here.parents[1]/'tools/stage6/async-v1'
sdk = Path(sys.argv[1]).resolve(strict=True)
out = Path(sys.argv[2]).absolute()
if out.exists() or out.with_suffix('.md').exists() or out.suffix != '.json':
    raise SystemExit('choose fresh .json and companion .md output paths')
bench = '35c34ddc4ed7896758b8959108d274a97df5cb3e'
base = here.parents[1]/'bootstrap/linux/x64/stage6/runtime-stage6-vheap.c'
old = 'd4f0c53df253b9c1fd6d4db2ba7ea479eff5d0a10fdaad702714037a6fc1c9d0'
new = '53e8094aa0a3c7ea158d713b660799a876351d3c458004275063919c5815baca'


def pin(path, expected):
    if sha256(path.read_bytes()).hexdigest() != expected:
        raise SystemExit(f'unexpected bytes at {path}')


pin(base, '66a74faa6b7970e94a49df81836e45caf3cc41fc26ae0a497d1d9f5b668ad0da')
pin(sdk/'bin/rc6_3', '9304b11362b785a1e3a5c4e5e5a228b466ae061177323fc02db8761478b93048')
pin(sdk/'stdlib/stage6/taskloop.runelle', old)
with tempfile.TemporaryDirectory(prefix='numeric-control-') as tmp:
    root = Path(tmp)
    env = dict(PATH='/usr/bin:/bin', LC_ALL='C', HOME=tmp, TMPDIR=tmp)

    def cmd(*args, cwd=root):
        run(args, cwd=cwd, env=env, timeout=45, check=True)

    # Both peers use one identical temporary runtime object and CLI.
    kit = root/'kit'
    shutil.copytree(sdk/'bin', kit/'bin')
    lib = kit/'stdlib/stage6'
    shutil.copytree(sdk/'stdlib/stage6', lib)
    cmd('git', 'apply', '--whitespace=error-all', here/'taskloop.patch', cwd=lib)
    pin(lib/'taskloop.runelle', new)
    shutil.copyfile(base, root/base.name)
    cmd('git', 'apply', '--whitespace=error-all', here/'numeric.patch')
    pin(root/base.name, '9d7f07efeba14c68d18117dddf34b14b6804b2506281b7bbc1813849aeb21f19')
    wait = (async_dir/'wait.inc').read_text()
    (root/'runtime.c').write_text('#include "runtime-stage6-vheap.c"\n' + wait)
    (root/'numeric-runtime.c').write_text('#include "runtime.c"\n' + (async_dir/'dial.inc').read_text())
    flags = ['cc', '-std=c11', '-O2', '-Wall', '-Wextra', '-Wpedantic', '-Werror']
    cmd(*flags, '-DNUMERIC_REVIEW', '-I.', here/'saturation.c',
        '-pthread', '-Wl,--wrap=getaddrinfo', '-o', 'gate')
    cmd(root/'gate')
    # The independent async connect experiment is excluded from the comparison.
    cmd(*flags, '-c', 'runtime.c', '-o', kit/'bin/runtime-stage6-vheap.o')
    cmd(sys.executable, '-B', here.parent/'stage6-installed-taskloop.py', kit)
    for name in ('client.runelle', 'task.runelle', 'run.py', 'report.py',
                 'results.json', 'taskpair.py', 'taskreport.py'):
        data = check_output(['git', 'show', bench+':tools/bench/local-concurrency/'+name],
                            cwd=here, timeout=20)
        (root/name).write_bytes(data)
    pair = root/'taskpair.py'
    src = pair.read_text()
    baseline = 'f202449619752f04938f724a7bdb8deec9827b70'
    if src.count(old) != 1 or src.count(baseline) != 1:
        raise SystemExit('unexpected scheduler pins')
    pair.write_text(src.replace(old, new).replace(baseline, baseline+'+wait-v1+numeric'))
    run([sys.executable, '-B', pair, kit, out], cwd=root, env=env, check=True, timeout=300)
    report = check_output([sys.executable, '-B', root/'taskreport.py', out],
                          cwd=root, env=env, timeout=30)
    with out.with_suffix('.md').open('xb') as stream:
        stream.write(report)
    print(report.decode().split('## Matched successful batches only')[-1].splitlines()[-11:])
