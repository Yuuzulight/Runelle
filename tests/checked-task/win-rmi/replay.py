"""Linux-hosted cross-emission only. Run with the frozen scalar build directory."""
from hashlib import sha256
import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile

here = Path(__file__).resolve().parent
repo = here.parents[2]
ref = Path(sys.argv[1]).resolve(strict=True)
provider = repo/'tools/stage6/async-v1'
elf, win = 'x64-elf', 'win64-coff'


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def pin(path, value):
    require(digest(path) == value, path)


def run(*args, status=0):
    p = subprocess.run(args, cwd=w, timeout=30, capture_output=True,
                       env=dict(PATH='/usr/bin:/bin', LC_ALL='C'))
    require(p.returncode == status, (args, p.stderr))
    return p.stdout


def imports(t):
    return [a for m in ('pool','reactor','async') for a in ('--import-rmi',w/t/(m+'.rmi'))]


# Independent expected evidence for this one provider, never a certificate
# for the application callbacks. Positions are zero-based argument indexes.
def verify(evidence):
    require(evidence == dict(target=win, abi='msft-x64', module='s6_async_v1',
        checked=False, declaration=2231, operation='loop_add',
        source='5ad85f25092d86758fb8c2abccff42aed558719974ef950adfc73c8766506aae',
        policy='c8a4193f59234446c701c5982c487373ece3ecf3c1604a4b62b2d8b7e31679fb',
        rmi='8562aef01a625c4b0409afa964fe468b9808464b9a54af1d3baccada94cdec6d',
        object='cbab63b626716a72f9b66ae395d8acd5424ad47ed5ee8a429ca45d362ebb9a5b',
        roles=['1 step fn(Handle) -> i64','2 cleanup fn(Handle) -> i64']), 'evidence')


with tempfile.TemporaryDirectory() as tmp:
    w = Path(tmp)
    pin(ref/'rc2','479981b06351b72dbb29150848a0ea2ef6038df8232ddebd0caab3bcb023ddb2')
    pin(ref/'rt.o','f1a16995475c19b621e4d4b2d08e95d1e839f1a0d9d7f5e4dfdce159a272daa9')
    src = w/'compiler.runelle'
    src.write_bytes((ref/'compiler.runelle').read_bytes())
    pin(src,'471f9d519550ee5a301ba4a07168b8ce769c7fcaad2b2c38aa1ae6935b13cef9')
    run('patch','--fuzz=0','-p1','-i',here.parent/'win-size/direct.patch')
    pin(src,'16c0f3436a2389632ede0ad190ecaa2cb900effae20122d09b7f08c908d6c496')
    run('patch','--fuzz=0','-p1','-i',here/'target.patch')
    pin(src,'c484009c0aa0b370d4fb7917f4ebe7c2b0d023f4400266849c24ad069cacddbd')
    cc = w/'review'
    run(ref/'rc2',src,'-o','review.o')
    run('cc',ref/'rt.o','review.o','-Wl,--gc-sections,-u,r6_svc_push',
        '-Wl,-z,noexecstack','-Wl,--build-id=none','-o',cc)
    pin(cc,'d79f3b092c4b88ed9745926f505e32c7feb5c710dcf72acc9a5e266572223448')
    run(cc,src,'-o','self.o')
    require(digest(w/'self.o') == digest(w/'review.o') and cc.stat().st_size < 393216,'fixed point')
    run(cc,src,'--target',win,'-o','self.obj')
    pin(w/'self.obj','3a4bd7b0d7c21b5051c104b146f7e43b1431dcac96f0d80ab1fcb0283baeb3b7')
    print('Linux bytes',cc.stat().st_size,'Win64 text',struct.unpack_from('<I',(w/'self.obj').read_bytes(),36)[0])

    linux = json.loads((repo/'tests/async-v1/linux-x64-diagnostics-provider.json').read_bytes())['files']
    for t in (elf, win):
        out = w/t
        out.mkdir()
        for m in ('pool','reactor','async'):
            path = (provider if m == 'async' else repo/'stdlib/stage6')/(m+'.runelle')
            rmi, obj = out/(m+'.rmi'), out/(m+'.o')
            run(cc,path,'--lib','--target',t,*(imports(t)[:-2] if m=='async' else []),
                '--emit-rmi',rmi,'-o',obj)
            if t == elf:
                for f in (rmi,obj):
                    pin(f,linux['async-v1/'+f.name])
            else:
                require(obj.read_bytes()[:2] == b'\x64\x86' and
                        rmi.read_bytes().splitlines()[3] == b'ABI msft-x64',m)

    decl = b'export fn loop_add(s: Handle, step: fn(Handle) -> i64, cleanup: fn(Handle) -> i64, ctx: i64, ms: i64) -> i64 {'
    source = provider/'async.runelle'
    header = (w/win/'async.rmi').read_text().splitlines()
    require(header[5] == 'FN loop_add 5 Handle u64 u64 i64 i64 -> i64','lowered signature')
    evidence = dict(target=win, abi=header[3].split()[1], module=header[2].split()[1],
        checked=False, operation='loop_add', declaration=source.read_bytes().index(decl),
        source=digest(source), policy=digest(provider/'contract.json'),
        rmi=digest(w/win/'async.rmi'), object=digest(w/win/'async.o'),
        roles=['1 step fn(Handle) -> i64','2 cleanup fn(Handle) -> i64'])
    verify(evidence)
    for k,v in [('roles',evidence['roles'][::-1]),('roles',[]),('target',elf),
                ('object',digest(w/elf/'async.o')),('checked',True),('declaration',2232)]:
        try:
            verify({**evidence,k:v})
        except ValueError:
            continue
        raise ValueError(k)
    print('PASS provider evidence and six review-only denials')

    for t,other in [(elf,win),(win,elf)]:
        run(cc,provider/'async.runelle','--lib','--target',t,*imports(other)[:-2],
            '-o','wrong.o',status=2)
        require(not (w/'wrong.o').exists(),'cross-import')
    client = [cc,'--tv1',here.parent/'positive.runelle']
    require(run(*client,*imports(elf),'-o','positive.o') ==
            bytes.fromhex('2d00eb00d301ffff')+b'advance\nfinish\n','Linux proof')
    pin(w/'positive.o','bbc5681f17f6cd90dd2c0730525b4e02240a3bb38fc415e5e594fd8068559f84')
    run(*client,*imports(win),'--target',win,'-o','denied.obj',status=2)
    require(not (w/'denied.obj').exists(),'Windows selector')
    print('PASS Linux six pins and role proof, two cross-import refusals, Windows refusal')

    # Pinned AMD64 COFF body. Two REL32 abort relocations, symbol offset 40.
    run(cc,here/'roles.runelle','--lib','--target',win,'-o','probe.obj')
    pin(w/'probe.obj','662b1f38e2349605644bacd554fb14fddb2f7a715958164596007c68da7b2863')
    run('objcopy','-O','binary','-j','.text','probe.obj','text.bin')
    (w/'bridge.S').write_text('''.text
.globl abi_probe
base:
.incbin "text.bin",0,14
.long r6_abort - . - 4
.incbin "text.bin",18,16
.long r6_abort - . - 4
.incbin "text.bin",38
.set abi_probe,base+40
''')
    run('cc','-O2','-Wl,-z,noexecstack',here/'abi.c','bridge.S','-o','abi')
    run('./abi')
    print('PASS five Microsoft x64 arguments and ordered indirect callbacks under Linux')
