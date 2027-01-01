"""python3 -B tests/stage6-task-admission.py /absolute/trusted/prefix"""
from hashlib import sha256
from pathlib import Path
from subprocess import check_output
import sys
import tempfile

from stage6_task_admission import program

step = """fn step(f: Handle) -> i64 {
  if task_pc(f) == 0 { return task_yield(f,1) }
  if task_pc(f) == 1 { return task_sleep(f,2,1) }
  if payload(f) == 5 { return 37 }
  return 0
}"""
simple = 'fn step(f:Handle)->i64 { return 0 }'
bad = [step.replace(a, b) for a, b in [
    ('step', 'loop_add'), ('Handle', 'u64'), ('-> i64', '-> Handle'),
    ('f: Handle', 'f: Handle,x:i64'), ('== 1', '== 0'),
    ('f,1)', 'f,0)'), ('f,1)', 'f,2)'), ('f,2,1', 'f,2,60001'),
    ('payload(f)', 'task_context(f)'), ('payload(f)', 'u64(f)'),
    ('task_yield', 'task_block'), ('task_sleep', 'task_poll'),
    ('37', '9223372036854775808'), ('37', '01'), ('37', '-3'),
    ('step', 'stép'), ('f,1)', 'other,1)')]]
bad += [simple.replace('return 0', body) for body in [
    'return 1', 'return task_yield(f,0)', 'return task_context(f)',
    'let alias = f return 0', 'return i64(u64(f))', 'r6_free(f) return 0',
    'task_yield(f,1) return 0', 'return loop_run(f)', 'defer cleanup(f) return 0',
    'return task_block(f,1,job,0)', 'return helper(f)', 'while true {} return 0',
    'let p = r6_tether_ptr(f) return 0', 'r6_region_enter() return 0',
    'r6_net_begin(1,0u64) return 0', 'return r6_set64(f,0u64,0)']]
bad += [step + simple, step + '\0', step + ' '*8192, step + ' extern fn foreign()->i64']
for case in bad:
    try:
        program(case)
    except ValueError:
        continue
    raise AssertionError(case)
print('PASS pre-emission refusals', len(bad))

pins = {
    'pool': 'a4b80306bbd62ff43ef7cf0750e474269c72075b2c5794afe5b2c54515cb99ad',
    'reactor': '01669443df0b1b04c6aef047dbb7a06bf29192fd31b78b0fec802000c67eb10d',
    'taskloop': 'd4f0c53df253b9c1fd6d4db2ba7ea479eff5d0a10fdaad702714037a6fc1c9d0',
}
prefix = Path(sys.argv[1]).resolve(strict=True)
cli = prefix / 'bin/runelle2'
with tempfile.TemporaryDirectory(prefix='task admission ') as tmp:
    root = Path(tmp)

    def run(*args):
        return check_output(args, timeout=30, cwd=root,
                            env=dict(PATH='/usr/bin:/bin', LC_ALL='C', HOME=tmp, TMPDIR=tmp))

    imports, links = [], []
    for module, digest in pins.items():
        source = root / (module + '.runelle')
        data = (prefix / 'stdlib/stage6' / source.name).read_bytes()
        if sha256(data).hexdigest() != digest:
            raise ValueError('unreviewed module ' + module)
        source.write_bytes(data)
        deps = imports if module == 'taskloop' else []
        run(cli, 'build', source, '--lib', *deps, '--emit-rmi', module+'.rmi',
            '-o', module+'.o')
        imports.extend(['--import-rmi', module+'.rmi'])
        links.extend(['--link-obj', module+'.o'])
    for i, (source, expected) in enumerate([
        (simple, [0,0,-2,-1,0,0]),
        (step, [0,0,-2,-1,37,37]),
        (step.replace('== 5', '== 0'), [37,0,-2,-1,0,0]),
    ]):
        client = root / f'app{i}.runelle'
        exe = root / f'app{i}'
        client.write_text(program(source), encoding='ascii')
        run(cli, 'check', client, *imports)
        run(cli, 'build', client, *imports, *links, '-o', f'app{i}.o', '--emit-exe', exe)
        for actual in [run(cli, 'run', client, *imports, *links), run(exe)]:
            if actual != ''.join(f'{x}\n' for x in expected).encode():
                raise AssertionError((actual, expected))
        print('PASS installed check/run/build + native replay', i, expected)
