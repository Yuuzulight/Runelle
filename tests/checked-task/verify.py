"""Linux x64. Only known positive sources are linked or executed."""
import ast
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

here = Path(__file__).resolve().parent
sdk = Path(sys.argv[1]).resolve(strict=True)
selector = ['--task-profile', 'checked-task-v1']
positive = (here/'positive.runelle').read_text()


def require(ok, detail):
    if not ok:
        raise AssertionError(detail)


def original():
    # Extract the frozen case definitions only, with no harness edits.
    tree = ast.parse((here.parent/'async-v1/ownership.py').read_text())
    env = {}

    def fixture(expr):
        if isinstance(expr, ast.Name) and expr.id=='base':
            return env['base']
        if isinstance(expr, ast.Call) and isinstance(expr.func, ast.Attribute) and expr.func.attr=='replace':
            require(not expr.keywords, 'unknown fixture syntax')
            return fixture(expr.func.value).replace(*(ast.literal_eval(a) for a in expr.args))
        raise AssertionError('unknown fixture expression')
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name):
            key = node.targets[0].id
            if key in ('base', 'cases'):
                if key=='base':
                    env[key] = ast.literal_eval(node.value)
                else:
                    env[key] = {ast.literal_eval(k):fixture(v)
                                for k,v in zip(node.value.keys,node.value.values)}
    cases = env['cases']
    del cases['control']  # trusted-only syntax, positive.runelle is the checked control
    require(len(cases)==13, 'original corpus drift')
    return cases


def batch(n):
    first = positive.index('  let idx')
    last = positive.index('  let status')
    return positive[:first]+''.join(positive[first:last].replace('idx',f'idx{i}') for i in range(n))+positive[last:]


with tempfile.TemporaryDirectory() as td:
    root = Path(td)
    kit = root/'private'
    shutil.copytree(sdk, kit)
    cli = kit/'bin/runelle2'
    profile = kit/'profiles/checked-task-v1'
    source = root/'client.runelle'

    def invoke(*args, status=0):
        proc = subprocess.run([cli,*args],cwd=root,timeout=20,capture_output=True,
                              env=dict(PATH='/usr/bin:/bin',LC_ALL='C',HOME=td,TMPDIR=td))
        require(proc.returncode==status,(args,proc.returncode,proc.stderr))
        return proc.stderr

    shutil.copyfile(profile/'rc6-task',root/'observer-rc6')
    (root/'observer-rc6').chmod(0o500)
    before = '  let idx ='
    after = '  let status ='
    tests = [
        (positive,0),
        (positive.replace('finish,65','finish,66'),23),
        (positive.replace('finish,65','finish,-9223372036854775807'),23),
        (positive.replace(before,'  cancel(tok)\n'+before),90),
        (positive.replace(after,'  cancel(tok)\n'+after),255),
        (positive.replace('65,5000','65,0'),254),
        (positive.replace('advance','walk').replace('finish','closeIt'),0),
        (batch(64),0), (batch(65),90),
    ]
    for i,(client,expected) in enumerate(tests):
        source.write_text(client)
        invoke('check',source,*selector)
        invoke('run',*selector,source,status=expected)
        exe=root/f'client{i}'
        invoke('build',source,*selector,'--emit-exe',exe)
        require(subprocess.run([exe],cwd=root,timeout=10).returncode==expected,i)
        # Independent observation link, never supplied as a driver override.
        imports = [a for n in ('pool','reactor','async') for a in ('--import-rmi',profile/(n+'.rmi'))]
        subprocess.run([root/'observer-rc6','--tv1',source,*imports,'-o',root/'client.o'],
                       check=True,capture_output=True,timeout=10)
        subprocess.run(['/usr/bin/cc',here/'observe.c',root/'client.o',
                        *(profile/(n+'.o') for n in ('runtime','pool','reactor','async')),
                        '-Wl,--wrap=task_status,--wrap=task_pc,-z,noexecstack','-o',root/'observed'],
                       check=True,timeout=10)
        observed = subprocess.run([root/'observed'],capture_output=True,timeout=10)
        rows = observed.stdout.decode().splitlines()
        drops = [r for r in rows if r.startswith('drop ')]
        require(observed.returncode==expected and drops==['drop '+str([0,23,23,0,-1,-2,0,0,0][i])]*[1,1,1,0,1,1,1,64,64][i],(i,rows))
        require(('read' in rows)==(i not in (3,4,5)),(i,rows))
    print('PASS installed check/run/build and native replay',len(tests))
    # Ordinary application arguments following the separator stay untouched.
    source.write_text('program\nextern fn r6_argc()->i64\nfn main()->i64 { return 34+r6_argc() }\n')
    invoke('run',source,'--',*selector,status=37)
    cases=original()
    for name,case in cases.items():
        source.write_text(case)
        require(b'checked-task-v1:' in invoke('check',source,*selector,status=2),name)
    print('REFUSED unchanged 11 probes + 2 malformed, check only')
    mutations=[
        ('advance(f:Handle)','advance()'),
        ('advance(f:Handle)','advance(f:u64)'),
        ('finish(f:Handle)','finish()'),
        ('return 23','return i64(u64(f))'),
        ('return 23','return r6_free(f)'),
        ('return 23','return 1'),
        ('return task_yield(f,1)','task_yield(f,1) return task_yield(f,1)'),
        ('task_status(f) == 0 { return 0','task_status(f) == 0 { return task_yield(f,1)'),
        ('return 23','return task_block(f,1,finish,0)'),
        ('return 23','return task_block(f,1,finish,i64(u64(f)))'),
        ('65,5000)','i64(u64(scope)),5000)'),
        ('advance,finish','finish,advance'), ('advance,finish','advance,advance'),
        ('advance,finish','0u64,finish'), ('advance,finish','u64(advance),finish'),
        ('task_step fn','fn'), ('task_cleanup fn','task_step fn'),
        ('task_context(f)','task_value(f)'), ('task_status(f)','task_pc(f)'),
        ('task_yield(f,1)','task_poll(f,1,f,2)'), ('task_yield(f,1)','task_yield(f,0)'),
        ('task_sleep(f,2,1)','task_sleep(f,2,60001)'),
        ('return 23','return 18446744073709551616'),
        ('return 23','let a = f return 0'), ('return 23','return advance(f)'),
        ('if idx < 0','if idx <= 0'), ('if idx < 0','if idx < 1'),
        ('let idx = ',''),
        ('cancel_free(tok)\n  return status','return status'),
        ('fn main','fn dead(f:Handle)->i64 { return r6_free(f) } fn main'),
        ('task_step fn','extern fn evil()->i64 task_step fn'),
        ('if idx < 0','let idx = 0 if idx < 0'),
        ('loop_new(tok,5000,1)','loop_new(tok,5000,2)'),
    ]
    for old,new in mutations:
        require(positive.count(old)==1,old)
        source.write_text(positive.replace(old,new))
        require(b'checked-task-v1:' in invoke('check',source,*selector,status=2),new)
    print('REFUSED checked dialect mutations',len(mutations))
    source.write_text(positive)
    for opts in [['--runtime','bad'],['--link-obj','bad'],['--import-rmi','bad'],['--target','win64-coff'],selector]:
        invoke('check',source,*selector,*opts,status=1)
    invoke('check',source,'--task-profile','unknown',status=1)
    for name in ['async.o','async.runelle','runtime.o','rc6-task','contract.json']:
        path=profile/name
        data=path.read_bytes()
        path.write_bytes(data+b' ')
        invoke('check',source,*selector,status=1)
        path.write_bytes(data)
    for name in ['provider.json','contract.json']:
        contract = profile/'contract.json'
        saved = contract.read_bytes()
        contract.write_bytes((kit/'async-v1'/name).read_bytes())
        invoke('check',source,*selector,status=1)
        contract.write_bytes(saved)
    (profile/'extra').touch()
    invoke('check',source,*selector,status=1)
    (profile/'extra').unlink()
    (profile/'async.o').unlink()
    (profile/'async.o').symlink_to(kit/'async-v1/async.o')
    invoke('check',source,*selector,status=1)
    print('REFUSED selection overrides and provider substitutions',15)
