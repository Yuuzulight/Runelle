"""Linux x64 installation evidence only. No checked compiler or link authorization."""
from contextlib import contextmanager
from hashlib import sha256
import os
from pathlib import Path
import json
import stat

HERE = Path(__file__).resolve().parent
PROFILE = Path('async-v1')
BIN = ('bin/rc6', 'bin/rc6_3', 'bin/runelle2', 'bin/runelle2.target')
# These attest to one reviewed local installation only. Never accept a
# caller-supplied digest, or treat a trusted receipt as a checked capability.
OUTER = '0e55c369c17de3ea3b16d76dc6241a3615e62b1327e23fee66a5f20752099f03'
PROVIDER = '2bc1d091ccf19370ee41cc1a298506098aad17f88eb2ccb39b288f836c499188'
CONTRACT = 'c8a4193f59234446c701c5982c487373ece3ecf3c1604a4b62b2d8b7e31679fb'


@contextmanager
def directory(path):
    """Walk fixed names without following intermediate or leaf symlinks."""
    fd = os.open('/', os.O_RDONLY | os.O_DIRECTORY)
    try:
        for part in path.absolute().parts[1:]:
            if part == '..':
                raise ValueError('parent path component')
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


def read(directory_fd, name):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory_fd)
    with os.fdopen(fd, 'rb') as f:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > 16777216:
            raise ValueError('invalid file: '+name)
        data = f.read(16777217)
        if len(data) != info.st_size:
            raise ValueError('size changed: '+name)
        return data


# Distinct review anchors. Callers select a version, never supply digests.
R12_OUTER = '07f34a4e7e55f07bdc065ea5ab2d6a7179566333d73cfc399ef90c1413ba61f3'
R12_PROVIDER = 'ae183c7b6678dca23fa27ee5b21f76f9c83405c8f22571fa86f15ef8cb4926dc'


def anchors(r12=False, diagnostics=False):
    if diagnostics:
        if r12:
            raise ValueError('conflicting receipts')
        return ('b073e532b445bc848c30fdcef9378a3c7eca691e8ba155f8a689d9a8cc79b999',
                '07bc83405c4cb46a196904497e8ea0d7a5676585be0f7de673ec04e1be5d2ece')
    return (R12_OUTER, R12_PROVIDER) if r12 else (OUTER, PROVIDER)


def snapshot(sdk, *, r12=False, diagnostics=False):
    outer_pin, provider_pin = anchors(r12, diagnostics)
    with directory(sdk) as root:
        sums = read(root, 'SHA256SUMS')
    if sha256(sums).hexdigest() != outer_pin:
        raise ValueError('unknown SDK receipt')
    outer = {name: digest for digest, name in
             (line.split('  ', 1) for line in sums.decode().splitlines())}
    with directory(sdk/PROFILE) as profile:
        raw = read(profile, 'provider.json')
        if sha256(raw).hexdigest() != provider_pin:
            raise ValueError('provider mismatch')
        provider = json.loads(raw)
        entries = provider['files']
        names = {Path(k).name for k in entries if k.startswith('async-v1/')}
        if set(os.listdir(profile)) != names | {'provider.json'}:
            raise ValueError('unexpected profile inventory')
    if len(entries) != 14 or provider['admission'] != 'trusted-callbacks-only':
        raise ValueError('not the reviewed trusted provider')
    files = {Path('SHA256SUMS'): sums, PROFILE/'provider.json': raw}
    for name in sorted(set(entries) | {'bin/runelle2'}):
        path = Path(name)
        with directory(sdk/path.parent) as parent:
            data = read(parent, path.name)
        actual = sha256(data).hexdigest()
        if entries.get(name, actual) != actual or outer[name] != actual:
            raise ValueError('component mismatch: '+name)
        files[path] = data
    if outer['async-v1/provider.json'] != provider_pin or outer['async-v1/contract.json'] != CONTRACT:
        raise ValueError('wrong provider binding')
    if files[Path(BIN[3])] != b'x64-elf' or files[Path(BIN[0])] != files[Path(BIN[1])]:
        raise ValueError('wrong compiler or target')
    return files


@contextmanager
def staged(sdk, dest, *, r12=False, diagnostics=False):
    files = snapshot(sdk, r12=r12, diagnostics=diagnostics)
    for path, data in files.items():
        out = dest/path
        out.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with out.open('xb') as f:
            f.write(data)
        out.chmod(0o500 if str(path) in BIN[:3] else 0o400)
    dirs = [dest/PROFILE, dest/'stdlib/stage6', dest/'stdlib', dest/'bin', dest]
    try:
        for d in dirs:
            d.chmod(0o500)
        if snapshot(dest, r12=r12, diagnostics=diagnostics) != files:
            raise ValueError('staging mismatch')
        yield dest
    finally:
        for d in reversed(dirs):
            d.chmod(0o700)
