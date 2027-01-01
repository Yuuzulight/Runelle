"""Trusted runtime controls. No profile fallback for checked clients."""
from pathlib import Path
import subprocess
import sys
import tempfile
from verify import HERE, PROFILE, snapshot, staged

sdk = Path(sys.argv[1]).absolute()


def reject(root):
    try:
        snapshot(root)
    except (OSError, ValueError):
        return
    raise AssertionError('invalid provider passed')


with tempfile.TemporaryDirectory(prefix='scalar provider ') as folder:
    root = Path(folder)
    temp = root/'changed'
    files = snapshot(sdk)
    for path, data in files.items():
        out = temp/path
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(data)
    snapshot(temp)
    for path, data in files.items():
        out = temp/path
        out.write_bytes(data+b' ')
        reject(temp)
        out.write_bytes(data)
    out = temp/PROFILE/'contract.json'
    contract = out.read_bytes()
    out.write_bytes(b'{"status":"declaration-only",'+contract[1:])
    reject(temp)
    out.write_bytes(contract)
    extra = temp/PROFILE/'extra'
    extra.touch()
    reject(temp)
    extra.unlink()
    out.unlink()
    out.symlink_to(sdk/PROFILE/'contract.json')
    reject(temp)
    out.unlink()
    out.write_bytes(contract)
    real = temp/'saved'
    (temp/PROFILE).rename(real)
    (temp/PROFILE).symlink_to(real, target_is_directory=True)
    reject(temp)
    (temp/PROFILE).unlink()
    real.rename(temp/PROFILE)
    print('PASS component, inventory, contract and symlink denials')

    env = dict(PATH='/usr/bin:/bin', HOME=folder, TMPDIR=folder, LC_ALL='C')

    def run(*cmd):
        return subprocess.check_output(cmd, cwd=root, timeout=30, env=env)

    with staged(sdk, root/'private') as image:
        cli = image/'bin/runelle2'
        profile = image/PROFILE
        imports = []
        links = ['--runtime', profile/'runtime.o']
        for name in ('pool','reactor','async'):
            imports.extend(['--import-rmi', profile/(name+'.rmi')])
            links.extend(['--link-obj', profile/(name+'.o')])
        if len(sys.argv) == 3:
            previous = Path(sys.argv[2])/PROFILE
            if (previous/'async.rmi').read_bytes() != (profile/'async.rmi').read_bytes():
                raise AssertionError('expected identical interfaces')
            stale = (previous/'async.o').read_bytes()
            if stale == (profile/'async.o').read_bytes():
                raise AssertionError('expected different implementations')
            (temp/PROFILE/'async.o').write_bytes(stale)
            reject(temp)
            print('PASS refused stale object with identical RMI')
        if b'r6_net_wait_v1' not in run('nm','-u',profile/'async.o').split():
            raise AssertionError('missing synchronous wait reference')
        direct = (HERE/'direct.runelle').read_bytes()
        swapped = direct.replace(b',advance,finish,', b',finish,advance,')
        if swapped == direct:
            raise AssertionError('missing admission site')
        bad = root/'swapped.runelle'
        bad.write_bytes(swapped)
        run(cli, 'check', bad, *imports)
        print('BLOCKED legacy checker accepted swapped roles (check only)')
        for src, trace in [
            (HERE/'direct.runelle', b''),
            (HERE.parent/'async-v1/snapshot.runelle', b'0\n0\n0\n-1\n-1\n-2\n-2\n23\n23\n'),
            (HERE.parent/'stage6-taskloop-client.runelle', b''),
            (HERE.parent/'stage6-wait-v1/client.runelle', b''),
        ]:
            copied = root/'trusted.runelle'
            copied.write_bytes(src.read_bytes().replace(b'import s6_taskloop', b'import s6_async_v1'))
            copied.chmod(0o400)
            run(cli,'check',copied,*imports)
            if snapshot(image) != files:
                raise AssertionError('provider changed before link')
            run(cli,'build',copied,*imports,*links,'-o','app.o','--emit-exe','app')
            symbols = run('nm','-g','--defined-only','app').split()
            if b'r6_net_wait_v1' not in symbols or b'r6_tcp_start_numeric_v1' not in symbols:
                raise AssertionError('wrong runtime')
            if snapshot(image) != files or run(cli,'run',copied,*imports,*links) != trace:
                raise AssertionError('installed run')
            for _ in range(5):
                if run(root/'app') != trace:
                    raise AssertionError('trace')
            copied.unlink()
            print('PASS trusted only', src.name, 'check/run/build + five replays')

        # Harmless argv sentinel on the pinned legacy CLI. Never run a task
        # program with an unimplemented selector, even as a negative control.
        probe = root/'argv.runelle'
        probe.write_text('program\nextern fn r6_argc() -> i64\n'
                         'fn main() -> i64 { return 34 + r6_argc() }\n')
        selector = ['--task-profile', 'checked-task-v1']
        for op in ('check', 'build'):
            p = subprocess.run([cli, op, probe, *selector], env=env, cwd=root,
                               timeout=30, capture_output=True)
            if p.returncode != 1 or b'unexpected argument' not in p.stderr+p.stdout:
                raise AssertionError(op)
        for args, expected in [([], 35), (selector, 37)]:
            p = subprocess.run([cli, 'run', probe, '--runtime', profile/'runtime.o', *args],
                               cwd=root, env=env, timeout=30)
            if p.returncode != expected:
                raise AssertionError(('legacy argv sentinel', p.returncode))
        print('BLOCKED legacy check/build reject selector, run forwards both tokens')
