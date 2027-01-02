"""Isolated cross-emission test. Only run with the verified diagnostics SDK."""
from hashlib import sha256
from pathlib import Path
import struct
import subprocess
import sys
import tempfile

here = Path(__file__).resolve().parent
repo = here.parents[2]
sdk = Path(sys.argv[1]).resolve(strict=True)
win = ('--target', 'win64-coff')


def require(ok, why):
    if not ok:
        raise ValueError(why)


def pin(path, expected):
    require(sha256(path.read_bytes()).hexdigest() == expected, path)


def run(*cmd, status=0):
    p = subprocess.run(cmd, cwd=w, env=dict(PATH='/usr/bin:/bin', LC_ALL='C'),
                       timeout=90, stdout=subprocess.PIPE)
    require(p.returncode == status, (cmd, p.returncode))
    return p.stdout


def coff(cc, src, name, expected):
    obj = w/name
    run(cc, src, *win, '-o', obj)
    pin(obj, expected)
    data = obj.read_bytes()
    require(struct.unpack_from('<HH', data) == (0x8664, 2) and
            data[20:28].rstrip(b'\0') == b'.text' and
            not struct.unpack_from('<I', data, 56)[0] & 0x1000, 'COFF')
    print(name, 'object',len(data),'text',struct.unpack_from('<I', data,36)[0])


def probe(cc, expected):
    # Only these hash-pinned .text images. Both export wrap at 0xa0 and
    # have exactly two REL32 references to r6_abort at offsets 14 and 34.
    run(cc, here/'probe.runelle', '--lib', *win, '-o', 'probe.obj')
    pin(w/'probe.obj', expected)
    run('objcopy','-O','binary','-j','.text','probe.obj','text.bin')
    (w/'bridge.S').write_text('''.text
.globl wrap
base:
.incbin "text.bin",0,14
.long r6_abort - . - 4
.incbin "text.bin",18,16
.long r6_abort - . - 4
.incbin "text.bin",38
.set wrap,base+160
''')
    run('cc','-O2','-Wl,-z,noexecstack',here/'abi.c','bridge.S','-o','abi')
    run('./abi')
    for arg in 'samr':
        run('./abi',arg,status=3)


with tempfile.TemporaryDirectory() as tmp:
    w = Path(tmp)
    pin(sdk/'bin/rc6','76f702cb1e3082d539d93d3eb47a3b60a2efd448cde8198175500685dd6ce7e3')
    ref = w/'ref'
    run(sys.executable,'-I',repo/'tools/stage6/checked-task/compiler.py',sdk/'bin/rc6',ref)
    old = ref/'rc2'
    pin(old,'479981b06351b72dbb29150848a0ea2ef6038df8232ddebd0caab3bcb023ddb2')
    src = ref/'compiler.runelle'
    pin(src,'471f9d519550ee5a301ba4a07168b8ce769c7fcaad2b2c38aa1ae6935b13cef9')
    new = w/'compiler.runelle'
    new.write_bytes(src.read_bytes())
    run('patch','--fuzz=0','-p1','-i',here/'direct.patch')
    pin(new,'16c0f3436a2389632ede0ad190ecaa2cb900effae20122d09b7f08c908d6c496')
    cc = old
    for i in range(3):
        run(cc,new,'-o',f'{i}.o')
        cc = w/f'rc{i}'
        run('cc',ref/'rt.o',f'{i}.o','-Wl,--gc-sections,-u,r6_svc_push',
            '-Wl,-z,noexecstack','-Wl,--build-id=none','-o',cc)
        require(cc.stat().st_size < 393216, 'Linux cap')
    for suffix in ('1.o','rc1'):
        require((w/suffix).read_bytes()==(w/suffix.replace('1','2')).read_bytes(), suffix)
    print('Linux', cc.stat().st_size,'object',(w/'2.o').stat().st_size)
    run(cc,src,'-o','control.o')
    require((w/'control.o').read_bytes()==(ref/'2.o').read_bytes(),'ELF changed')
    coff(old,src,'base.obj','cad017772fa1784492beb8c427e55283136c5630a3691cde8e52c51bb6a768b0')
    coff(cc,src,'same.obj','c2f8c2571852897f1049283d4a29b6b611a14a365d34c0222e42f815b752ed02')
    coff(cc,new,'self.obj','b848561619d0eb8aeff7c4a1d370caeadaab1f765387e885aae32dba895b186a')
    probe(old,'df2fb878d67afc64ca40a2827ac5741d3259f242f39d10b590240d1c967af820')
    probe(cc,'8f336fc92f68d3b466758f714795b4752c729f1e38ec6486d64b009a545009e4')
    # No direct parameter transfer from a leaf, mixed ABI or stack argument list.
    for case in (
        'export fn f(a:i64,b:i64,c:i64,d:i64)->i64 { return d-c+b-a }',
        'extern fn g(a:i64,b:f64)->i64 export fn f(a:i64,b:f64)->i64 { return g(a,b) }',
        'extern fn g(a:i64,b:i64,c:i64,d:i64,e:i64)->i64 '
        'export fn f(a:i64,b:i64,c:i64,d:i64,e:i64)->i64 { return g(e,d,c,b,a) }',
    ):
        (w/'fallback.runelle').write_text(case)
        for driver in (old,cc):
            run(driver,'fallback.runelle','--lib',*win,'-o',driver.parent/'fallback.obj')
        require((ref/'fallback.obj').read_bytes()==(w/'fallback.obj').read_bytes(),case)
    imports = []
    for mod in ('pool','reactor','async'):
        imports.extend(['--import-rmi',sdk/'async-v1'/(mod+'.rmi')])
    client = ['--tv1',here.parent/'positive.runelle',*imports]
    require(run(cc,*client,'-o','positive.o') == bytes.fromhex('2d00eb00d301ffff')+b'advance\nfinish\n','roles')
    pin(w/'positive.o','bbc5681f17f6cd90dd2c0730525b4e02240a3bb38fc415e5e594fd8068559f84')
    run(cc,*client,*win,'-o','denied.obj',status=2)
    require(not (w/'denied.obj').exists(),'unexpected Windows admission')
    print('PASS fixed point, MS ABI probe, overflow, Linux proof and Windows refusal')
