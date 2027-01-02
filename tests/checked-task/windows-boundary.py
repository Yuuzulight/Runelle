"""Frozen cross-emission evidence only. Run with the authenticated Linux scalar rc6-task."""
from hashlib import sha256
from pathlib import Path
import struct
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[2]
compiler = Path(sys.argv[1]).resolve(strict=True)


def require(ok, what):
    if not ok:
        raise ValueError(what)


def pin(path, digest):
    require(sha256(path.read_bytes()).hexdigest() == digest, path)


pin(compiler, '479981b06351b72dbb29150848a0ea2ef6038df8232ddebd0caab3bcb023ddb2')
src = Path(sys.argv[2]).resolve(strict=True)
pin(src, '471f9d519550ee5a301ba4a07168b8ce769c7fcaad2b2c38aa1ae6935b13cef9')
with tempfile.TemporaryDirectory() as folder:
    work = Path(folder)

    def run(*args, status=0):
        p = subprocess.run([compiler, *args], cwd=work, capture_output=True,
                           env=dict(PATH='/usr/bin:/bin', LC_ALL='C'), timeout=30)
        require(p.returncode == status, (p.returncode, p.stderr))
        return p

    win = ['--target', 'win64-coff']
    run(src, *win, '-o', 'compiler.obj')
    obj = work/'compiler.obj'
    pin(obj, 'cad017772fa1784492beb8c427e55283136c5630a3691cde8e52c51bb6a768b0')
    data = obj.read_bytes()
    require(struct.unpack_from('<HH', data) == (0x8664, 2) and
            data[20:28].rstrip(b'\0') == b'.text', 'COFF header')
    size = struct.unpack_from('<I', data, 36)[0]
    flags = struct.unpack_from('<I', data, 56)[0]
    require(size == 571548 and not flags & 0x1000, 'expected one non-COMDAT text section')
    print('COFF bytes', len(data), 'text', size, 'checked builder limit', 393216)

    imports = []
    for mod in ('pool', 'reactor', 'async'):
        path = root/('tools/stage6/async-v1' if mod == 'async' else 'stdlib/stage6')
        rmi = mod+'.rmi'
        run(path/(mod+'.runelle'), *win, '--lib', *(imports if mod == 'async' else []),
            '--emit-rmi', rmi, '-o', mod+'.obj')
        require((work/(mod+'.obj')).read_bytes()[:2] == b'\x64\x86', mod)
        require(b'ABI sysv-x64' in (work/rmi).read_bytes().splitlines(), 'legacy RMI changed')
        imports.extend(['--import-rmi', rmi])

    client = ['--tv1', root/'tests/checked-task/positive.runelle', *imports]
    positive = run(*client, '--target', 'x64-elf', '-o', 'control.o')
    require(positive.stdout == bytes.fromhex('2d00eb00d301ffff')+b'advance\nfinish\n', 'role proof')
    pin(work/'control.o', 'bbc5681f17f6cd90dd2c0730525b4e02240a3bb38fc415e5e594fd8068559f84')
    refused = run(*client, *win, '-o', 'client.obj', status=2)
    require(b'invalid program' in refused.stderr and not (work/'client.obj').exists(),
            'expected target refusal without artifact')
    print('PASS historical ELF control and Windows refusal only. No Windows execution.')
