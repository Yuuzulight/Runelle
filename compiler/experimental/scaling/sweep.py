"""Run fixed Linux x64 compiler scaling fixtures with no external inputs."""
import hashlib
import json
import platform
import random
import select
import subprocess
import sys
import tempfile
from contextlib import chdir, contextmanager
from pathlib import Path
from time import perf_counter_ns as clock

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
PRIOR = HERE.parent/'build-study'
sys.path.insert(0, str(PRIOR))
from study import FLAGS, RUST, linked_check, run
from cases import SHAPES, generate


def receive(child):
    if not select.select([child.stdout], [], [], 15)[0]:
        raise TimeoutError('No compiler response')
    return json.loads(child.stdout.readline())


@contextmanager
def session(report, observer=HERE/'observe.js'):
    start = clock()
    p = subprocess.Popen(['node', observer, 'session'],
                         stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    try:
        assert receive(p) == 'ready'
        report['setup'] = clock()-start
        yield p
        p.stdin.close()
        assert p.wait(timeout=10) == 0
    finally:
        if p.poll() is None:
            p.kill()
            p.wait()
        p.stdin.close()
        p.stdout.close()


def prepare(name, fault):
    src, c, rs, want = generate(name, fault)
    for ext, text in [('runelle',src),('c',c),('rs',rs)]:
        Path('fold.'+ext).write_text(text)
    Path('host.c').write_bytes((PRIOR/'host.c').read_bytes())
    info = json.loads(run('node',HERE/'reference.js').stdout)
    assert info['result'] == want
    run('as','--64','-o','ref.o','ref.s')
    run('objcopy','-O','binary','-j','.text','ref.o','ref.bin')
    obj = Path('expected.o').read_bytes()
    assert obj[480:] == Path('ref.bin').read_bytes()
    info.update(sourceBytes=len(src), cBytes=len(c), rustBytes=len(rs),
                objectSHA256=hashlib.sha256(obj).hexdigest())
    return info


def build(lane, child, info, observer=HERE/'observe.js'):
    direct = lane in ('warm','cold')
    start = clock()
    row = {}
    if direct:
        if lane == 'warm':
            child.stdin.write(b'\x01')
            child.stdin.flush()
            row = receive(child)
        else:
            row = json.loads(run('node',observer).stdout)
        row['driver'] = clock()-start
        assert Path('expected.o').read_bytes() == Path('fold.o').read_bytes()
        t = clock()
        run('cc','-c','host.c','-o','host.o')
        row['host'] = clock()-t
        t = clock()
        run('cc','host.o','fold.o',*FLAGS,'-o','app')
        row['link'] = clock()-t
    elif lane == 'c':
        run('cc','fold.c','host.c',*FLAGS,'-o','app')
    else:
        run(*RUST,'fold.rs','-o','app')
    row['full'] = clock()-start
    if direct:
        linked_check()
        digest = hashlib.sha256(Path('app').read_bytes()).hexdigest()
        assert info.setdefault('linkedSHA256',digest) == digest
        Path('fold.o').unlink()
        Path('host.o').unlink()
    want = info['result']
    fault = want in ('Overflow','Limit')
    p = run('./app',status=int(fault))
    data = (want+'\n').encode()
    assert (p.stdout,p.stderr) == ((b'',data) if fault else (data,b''))
    Path('app').unlink()
    return row


def main():
    if not __debug__ or sys.argv[1:]:
        raise SystemExit('Use python3 sweep.py')
    assert (platform.system(),platform.machine()) == ('Linux','x86_64')
    run('node',HERE/'reference.js','bounds')
    rng = random.Random(190)
    lanes = ['cold','warm','c','rust']
    shapes = list(SHAPES)
    report = {'kernel':platform.release(), 'python':platform.python_version(),
              'versions':{cmd:run(cmd,'--version').stdout.decode().splitlines()[0]
                          for cmd in ['node','cc','ld','rustc']},
              'cases':{}, 'rounds':[]}
    with tempfile.TemporaryDirectory() as tmp, chdir(tmp), session(report) as child:
        for name in shapes:
            for fault in ['Overflow','Limit',None]:
                key = name+(fault or '')
                info = prepare(name,fault)
                report['cases'][key] = info
                for lane in lanes:
                    build(lane,child,info)
        for _ in range(5):
            rng.shuffle(shapes)
            rows = {}
            for name in shapes:
                info = report['cases'][name]
                new = prepare(name,None)
                assert new == {k:v for k,v in info.items() if k!='linkedSHA256'}
                rng.shuffle(lanes)
                rows[name] = {lane:build(lane,child,info) for lane in lanes}
            report['rounds'].append(rows)
    print(json.dumps(report,indent=2))


if __name__ == '__main__':
    main()
