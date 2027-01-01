"""Pass a trusted native rc6. Inspect only its own generated objects, then run the host pair."""
import hashlib
import platform
from pathlib import Path
import re
import struct
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
RUNTIME = ROOT / 'bootstrap/linux/x64/stage6/runtime-stage6-vheap.c'
HOSTS = {('Linux', 'x86_64'): 'x64-elf', ('Linux', 'aarch64'): 'arm64-elf',
         ('Darwin', 'arm64'): 'arm64-macho', ('Windows', 'amd64'): 'win64-coff'}


def check(ok, detail):
    if not ok:
        raise AssertionError(detail)


def calls(target, obj):
    """Collect undefined external call relocations, excluding data references."""
    def get(fmt, off):
        return struct.unpack_from('<' + fmt, obj, off)

    def name(off):
        return obj[off:obj.index(b'\0', off)].decode('ascii')

    if target.endswith('-elf'):
        machine, call = (62, 4) if target == 'x64-elf' else (183, 283)
        check(obj[:6] == b'\x7fELF\x02\x01' and get('HH', 16) == (1, machine), target)
        table, = get('Q', 40)
        stride, count = get('HH', 58)
        sections = [get('IIQQQQIIQQ', table + i*stride) for i in range(count)]
        for rel in sections:
            if rel[1] != 4 or not sections[rel[7]][2] & 4:  # SHT_RELA for executable section
                continue
            symbols = sections[rel[6]]
            strings = sections[symbols[6]][4]
            for p in range(rel[4], rel[4]+rel[5], rel[9]):
                kind, i = get('II', p+8)
                if kind == call:
                    off, flags, _, section = get('IBBH', symbols[4]+i*symbols[9])
                    if section == 0 and flags >> 4 == 1:
                        yield name(strings+off)
    elif target == 'win64-coff':
        check(get('H', 0) == (0x8664,) and obj[20:26] == b'.text\0', target)
        symbols, count = get('II', 8)
        reloc, = get('I', 44)
        for j in range(get('H', 52)[0]):
            i, kind = get('IH', reloc + j*10 + 4)
            sym = symbols + i*18
            if kind == 4 and get('h', sym+12)[0] == 0 and obj[sym+16] == 2:
                zero, offset = get('II', sym)
                yield (name(symbols + count*18 + offset) if not zero
                       else obj[sym:sym+8].rstrip(b'\0').decode('ascii'))
    else:
        check(get('II', 0) == (0xfeedfacf, 0x100000c) and get('I', 12)[0] == 1, target)
        cursor = 32
        commands = {}
        for _ in range(get('I', 16)[0]):
            kind, size = get('II', cursor)
            commands[kind] = cursor
            cursor += size
        symbols, _, strings = get('III', commands[2]+8)
        text = commands[0x19]+72
        check(name(text) == '__text', target)
        reloc, count = get('II', text+56)
        for j in range(count):
            info, = get('I', reloc + j*8 + 4)
            if info >> 24 == 0x2d:  # external, pcrel ARM64_RELOC_BRANCH26
                off, kind = get('IB', symbols + 16*(info & 0xffffff))
                if kind == 1:
                    yield name(strings+off).removeprefix('_')


def run(compiler, tmp):
    host = HOSTS[platform.system(), platform.machine().lower()]

    def command(*args):
        subprocess.run(args, check=True, cwd=tmp, timeout=60)

    # Include the entire native I/O block, even if a fixture loses a declaration.
    io = RUNTIME.read_text().split('int64_t r6_mkdir(', 1)[1]
    required = {'r6_mkdir'} | set(re.findall(r'^u?int64_t (r6_\w+)\(', io, re.M))
    covered = {target: set() for target in HOSTS.values()}
    for stem in ('stage6-native-contract', 'stage6-files'):
        source = ROOT / 'tests' / (stem + '.runelle')
        expected = set(re.findall(r'^extern fn (r6_\w+)', source.read_text(), re.M))
        for target in HOSTS.values():
            obj = tmp / (target+'.obj')
            command(compiler, source, '--target', target, '-o', obj)
            data = obj.read_bytes()
            found = set(calls(target, data))
            covered[target].update(found)
            check(found >= expected, (target, expected - found))
            print(stem, target, len(expected), hashlib.sha256(data).hexdigest(), flush=True)
        obj = tmp / (host+'.obj')
        if host == 'win64-coff':
            exe = tmp / 'contract.exe'
            command('cl', '/nologo', '/std:c11', '/O2', RUNTIME, obj, '/Fe:'+str(exe))
        else:
            exe = tmp / 'contract'
            command('cc', '-std=c11', '-O2', RUNTIME, obj, '-pthread', '-ldl', '-o', exe)
        command(exe, 'parent')
        print('native PASS', stem, host, flush=True)
    for target, found in covered.items():
        check(found >= required, (target, required - found))
        print(target, len(required), 'native I/O imports covered')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='runelle native ') as directory:
        run(Path(sys.argv[1]).resolve(strict=True), Path(directory))
