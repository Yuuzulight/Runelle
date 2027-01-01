#!/usr/bin/python3 -I
"""Linux x64 isolated review driver. All client admission is in native rc6."""
from hashlib import sha256
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile

PIN = '@PROFILE_PIN@'
PROFILE = 'checked-task-v1'
BIN = Path(__file__).absolute().parent
PROFILE_ROOT = BIN.parent/'profiles'/PROFILE


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def read(path, limit=8 << 20):
    require(path.resolve(strict=True) == path and not path.is_symlink(), 'path redirection')
    fd = os.open('/',os.O_RDONLY | os.O_DIRECTORY)
    try:
        for part in path.parts[1:-1]:
            child = os.open(part, os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY, dir_fd=fd)
            os.close(fd)
            fd = child
        leaf = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
    finally:
        os.close(fd)
    with os.fdopen(leaf, 'rb') as f:
        st = os.fstat(f.fileno())
        require(stat.S_ISREG(st.st_mode) and st.st_nlink==1, 'expected unique regular file')
        data = f.read(limit+1)
        require(len(data) <= limit, 'input too large')
        return data


def digest(data):
    return sha256(data).hexdigest()


def inventory():
    raw = read(PROFILE_ROOT/'contract.json')
    require(digest(raw) == PIN, 'unrecognized checked profile')
    m = json.loads(raw)
    require(m['profile'] == PROFILE and m['policy'] == 'scalar-snapshot-v1'
            and m['target'] == 'x64-elf' and m['module'] == 's6_async_v1'
            and os.uname().sysname == 'Linux' and os.uname().machine == 'x86_64', 'target or profile')
    require({p.name for p in PROFILE_ROOT.iterdir()} == set(m['files']) | {'contract.json'}, 'inventory')
    require(digest(read(BIN/'runelle2').replace(PIN.encode(), b'@PROFILE_' + b'PIN@')) == m['driverTemplate'], 'driver')
    for name, expected in m['tools'].items():
        require(digest(read(BIN/name)) == expected, name)
    for name, expected in m['system'].items():
        require(digest((Path('/usr/bin')/name).read_bytes()) == expected, name)
    return m


def checked(args):
    require(len(args)>=4 and args[0] in ('check','run','build'), 'command')
    require(args.count('--task-profile') == 1, 'profile selection')
    pos = args.index('--task-profile')
    require(args[pos:pos+2] == ['--task-profile',PROFILE], 'profile selection')
    del args[pos:pos+2]
    cmd, src, *rest = args
    require(not src.startswith('-') and (not rest if cmd!='build' else
            len(rest)==2 and rest[0]=='--emit-exe' and not rest[1].startswith('-')), 'unsupported arguments')
    if cmd=='build':
        dest = Path(rest[1]).absolute()
        require(dest.parent.resolve(strict=True)==dest.parent and BIN.parent not in dest.parents
                and not dest.exists() and not dest.is_symlink(), 'new output outside kit required')
    m = inventory()
    source = read(Path(src).absolute(), 32768)
    with tempfile.TemporaryDirectory(dir='/tmp', prefix='r6-task-') as tmp:
        root = Path(tmp)
        env = dict(PATH='/usr/bin:/bin',LC_ALL='C',HOME=tmp,TMPDIR=tmp)
        for name, pin in m['files'].items():
            data = read(PROFILE_ROOT/name)
            require(digest(data)==pin, name)
            (root/name).write_bytes(data)
            (root/name).chmod(0o500 if name=='rc6-task' else 0o400)
        (root/'input.runelle').write_bytes(source)
        (root/'input.runelle').chmod(0o400)
        imports = [arg for n in ('pool','reactor','async') for arg in ('--import-rmi',n+'.rmi')]
        result = subprocess.run([root/'rc6-task','--tv1','input.runelle',*imports,'-o','client.o'],
                                cwd=root, env=env, capture_output=True, timeout=20)
        if result.returncode:
            sys.stderr.buffer.write(b'checked-task-v1: admission refused\n'+result.stderr)
            return 2
        proof = result.stdout
        offsets = []
        while len(proof)>=2 and proof[:2]!=b'\xff\xff':
            offsets.append(int.from_bytes(proof[:2],'little'))
            proof = proof[2:]
        require(proof[:2]==b'\xff\xff' and 3<=len(offsets)<=67 and offsets==sorted(set(offsets)), 'site proof')
        step, cleanup = proof[2:].decode('ascii').splitlines()
        require(step!=cleanup and all(source.startswith(word, off) for word,off in
                zip([b'task_step',b'task_cleanup']+[b'loop_add']*(len(offsets)-2),offsets)), 'role proof')
        record = dict(contract=PIN, target=m['target'], source=digest(source),
                      sites=offsets[2:], roles=[dict(role=r,symbol=n,declaration=off,effects=m['roles'][r])
                      for r,n,off in zip(('step','cleanup'),(step,cleanup),offsets)],
                      object=digest(read(root/'client.o')))
        if cmd=='check':
            return 0

        def validate():
            require(inventory()==m and digest(read(root/'input.runelle'))==record['source']
                    and digest(read(root/'client.o'))==record['object'], 'link identity')
            for name,pin in m['files'].items():
                require(digest(read(root/name))==pin and digest(read(PROFILE_ROOT/name))==pin, name)

        validate()
        subprocess.run(['/usr/bin/cc','runtime.o','client.o','pool.o','reactor.o','async.o',
                        '-Wl,-z,noexecstack','-Wl,--build-id=none','-o','image'],
                       check=True, cwd=root, env=env, timeout=20)
        image = read(root/'image')
        record['image'] = digest(image)
        (root/'link.json').write_text(json.dumps(record,sort_keys=True))
        validate()
        if cmd=='run':
            require(digest(read(root/'image'))==record['image'], 'image identity')
            return subprocess.run([root/'image'],cwd=root,env=env).returncode
        with dest.open('xb') as f:
            f.write(image)
            os.fchmod(f.fileno(),0o700)
        return 0


if __name__ == '__main__':
    args = sys.argv[1:]
    options = args[:args.index('--')] if '--' in args else args
    if not any(arg.startswith('--task-profile') for arg in options):
        os.execv(BIN/'runelle2.base', [str(BIN/'runelle2.base'), *args])
    try:
        sys.exit(checked(args))
    except (ValueError, OSError, subprocess.SubprocessError) as exc:
        sys.exit(f'checked-task-v1: {exc}')
