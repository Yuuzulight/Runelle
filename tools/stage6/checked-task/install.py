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
REFERENCE = '07bc83405c4cb46a196904497e8ea0d7a5676585be0f7de673ec04e1be5d2ece'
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
    historical = (handoff/'linux-r12-bindings.json').read_bytes()
    require(sha256(historical).hexdigest()=='08629dedfa84e63735cab56ac4db9c1ca773617eaa39e1011330330141fffdbd', 'R12 binding reference')
    expected = (handoff/'linux-diagnostics-bindings.json').read_bytes()
    require(sha256(expected).hexdigest()=='d23f8739a9a8ca3458ee2b98495aa14745414b5699051110592a6fa3510837ce', 'binding reference')
    actual = subprocess.check_output([sys.executable,'-B',handoff/'bindings.py',sdk,'--diagnostics'],
                                     env=dict(PATH='/usr/bin:/bin',LC_ALL='C'),timeout=30)
    require(actual==expected, 'SDK, provider or symbol mismatch')
    bindings = json.loads(expected)
    # Only the CLI and receipts change. Verify every original symbol and role.
    prior = json.loads(historical)
    for key in ('cli','provider','sdk_inventory'):
        prior[key] = bindings[key]
    require(prior==bindings, 'R12 binding drift')
    base = ROOT/'tests/async-v1/linux-x64-r12-provider.json'
    require(digest(base)=='ae183c7b6678dca23fa27ee5b21f76f9c83405c8f22571fa86f15ef8cb4926dc', 'R12 provider reference')
    ref = ROOT/'tests/async-v1/linux-x64-diagnostics-provider.json'
    require(digest(ref) == REFERENCE, 'provider reference')
    provider = json.loads(ref.read_bytes())
    hashes = provider['files']
    original = json.loads(base.read_bytes())
    for name in ('bin/rc6', 'bin/rc6_3'):
        original['files'][name] = hashes[name]
    require(original==provider, 'R12 provider drift')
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
