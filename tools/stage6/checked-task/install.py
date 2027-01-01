"""Build a *new* private compiler review kit from a trusted Linux x64 checkout."""
from hashlib import sha256
from pathlib import Path
import json
import os
import runpy
import shutil
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
REFERENCE = 'ae183c7b6678dca23fa27ee5b21f76f9c83405c8f22571fa86f15ef8cb4926dc'
PROFILE = 'checked-task-v1'


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(p):
    return sha256(p.read_bytes()).hexdigest()


def install(sdk, dest):
    require(os.uname().sysname == 'Linux' and os.uname().machine == 'x86_64', 'host')
    require(not dest.exists() and not dest.is_symlink(), 'new prefix required')
    handoff = ROOT/'tests/checked-task-v1'
    expected = (handoff/'linux-r12-bindings.json').read_bytes()
    require(sha256(expected).hexdigest()=='08629dedfa84e63735cab56ac4db9c1ca773617eaa39e1011330330141fffdbd', 'binding reference')
    actual = subprocess.check_output([sys.executable,'-B',handoff/'bindings.py',sdk,'--r12'],
                                     env=dict(PATH='/usr/bin:/bin',LC_ALL='C'),timeout=30)
    require(actual==expected, 'SDK, provider or symbol mismatch')
    bindings = json.loads(expected)
    ref = ROOT/'tests/async-v1/linux-x64-r12-provider.json'
    require(digest(ref) == REFERENCE, 'provider reference')
    hashes = json.loads(ref.read_bytes())['files']
    # Only the R12 pair is valid here. Preserve the historical receipts separately.
    for rel in ('bin/rc6', 'bin/rc6_3', 'bin/runelle2.target',
                'stdlib/stage6/reactor.runelle', 'stdlib/stage6/pool.runelle'):
        require(not (sdk/rel).is_symlink() and digest(sdk/rel) == hashes[rel], rel)
    require(not any(p.is_symlink() for p in sdk.rglob('*')), 'redirected SDK')
    with tempfile.TemporaryDirectory(dir=dest.parent) as td:
        work = Path(td)
        image = work/'image'
        shutil.copytree(sdk, image)
        sums = image/'SHA256SUMS'
        require(digest(sums)==bindings['sdk_inventory'], 'outer receipt')
        rows = {path:pin for pin,path in (line.split('  ',1) for line in sums.read_text().splitlines())}
        require({p.relative_to(image).as_posix():digest(p) for p in image.rglob('*')
                 if p.is_file() and p!=sums}==rows, 'incomplete SDK')
        sums.rename(image/'SHA256SUMS.base')
        # Rebuild, never reuse the installed trusted-only objects as authorization.
        build = work/'compiler'
        subprocess.run([sys.executable, '-I', HERE/'compiler.py', image/'bin/rc6_3', build],
                       check=True, timeout=120)
        compiler = build/'rc2'
        scratch = work/'scratch'
        for folder in ('bin','stdlib/stage6'):
            (scratch/folder).mkdir(parents=True)
        for n in ('rc6','rc6_3'):
            shutil.copy(compiler, scratch/'bin'/n)
        for rel in ('bin/runelle2.target','stdlib/stage6/reactor.runelle','stdlib/stage6/pool.runelle'):
            shutil.copyfile(image/rel, scratch/rel)
        shutil.copyfile(ROOT/'bootstrap/linux/x64/stage6/runtime-stage6-vheap.c', work/'runtime.c')

        def run(*args):
            subprocess.run(args, cwd=work, check=True, timeout=90,
                           env=dict(PATH='/usr/bin:/bin', LC_ALL='C'))

        runpy.run_path(str(HERE.parent/'async-v1/build.py'))['build'](
            work, scratch, scratch/'bin/rc6_3', 'x64-elf', run)
        for rel, pin in hashes.items():
            if rel not in ('bin/rc6', 'bin/rc6_3'):
                require(digest(scratch/rel) == pin, rel)
        # Source digests bind full declarations including roles, unlike RMI1.
        lib = scratch/'async-v1'
        signature = 'export fn loop_add(s: Handle, step: fn(Handle) -> i64, cleanup: fn(Handle) -> i64, ctx: i64, ms: i64) -> i64 {'
        require(signature in (lib/'async.runelle').read_text().splitlines(), 'signature')
        policy = json.loads((lib/'contract.json').read_bytes())
        profile = image/'profiles'/PROFILE
        profile.mkdir(parents=True)
        for module in ('pool','reactor','async'):
            for suffix in ('.o','.rmi','.runelle'):
                folder = lib if suffix != '.runelle' or module == 'async' else scratch/'stdlib/stage6'
                shutil.copyfile(folder/(module+suffix), profile/(module+suffix))
        shutil.copyfile(lib/'runtime.o', profile/'runtime.o')
        shutil.copyfile(compiler, profile/'rc6-task')
        launcher = image/'bin/runelle2'
        launcher.rename(image/'bin/runelle2.base')
        template = (HERE/'driver.py').read_bytes()
        manifest = dict(schema='runelle.task.review.1', profile=PROFILE, target='x64-elf',
                        abi='sysv-x64', module='s6_async_v1', wait='synchronous-disarm-v1',
                        providerReference=REFERENCE, bindings=bindings, policy=policy['profile'], roles=policy['roles'],
                        context=policy['context'], admission=policy['admission'],
                        ownerCalls=policy['owner_calls'], signature=signature,
                        policyDigest=hashes['async-v1/contract.json'],
                        compilerSource=digest(build/'compiler.runelle'),
                        driverTemplate=sha256(template).hexdigest(),
                        files={p.name:digest(p) for p in profile.iterdir()},
                        tools={name:digest(image/'bin'/name) for name in
                               ('rc6','rc6_3','runelle2.target','runelle2.base')},
                        system={name:digest(Path('/usr/bin')/name) for name in ('cc','ld','as')})
        contract = profile/'contract.json'
        contract.write_text(json.dumps(manifest,sort_keys=True,separators=(',',':'))+'\n')
        require(template.count(b'@PROFILE_PIN@')==1, 'anchor')
        launcher.write_bytes(template.replace(b'@PROFILE_PIN@',digest(contract).encode()))
        launcher.chmod(0o755)
        print('review anchor', digest(contract), 'launcher', digest(launcher))
        sums.write_text(''.join(f'{digest(p)}  {p.relative_to(image).as_posix()}\n'
                                for p in sorted(image.rglob('*')) if p.is_file()))
        image.rename(dest)


if __name__ == '__main__':
    install(Path(sys.argv[1]).absolute(), Path(sys.argv[2]).absolute())
