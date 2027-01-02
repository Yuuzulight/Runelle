"""Linux x64, GNU binutils. Requires the trusted frozen compiler build directory."""
from hashlib import sha256
from pathlib import Path
import re
import struct
import subprocess
import sys
import tempfile

here = Path(__file__).resolve().parent
ref = Path(sys.argv[1]).resolve(strict=True)
win = ('--target','win64-coff')


def check(ok, why):
    if not ok:
        raise ValueError(why)


def pin(path, expected):
    check(sha256(path.read_bytes()).hexdigest() == expected, path)


def run(*args, status=0):
    result = subprocess.run(args, cwd=w, capture_output=True, timeout=40,
                            env=dict(PATH='/usr/bin:/bin',LC_ALL='C'))
    check(result.returncode == status, (args,result.stderr))
    return result.stdout


def build(driver, name):
    run(driver,src,'-o',name+'.o')
    run('cc',ref/'rt.o',name+'.o','-Wl,--gc-sections,-u,r6_svc_push',
        '-Wl,-z,noexecstack','-Wl,--build-id=none','-o',name)
    check((w/name).stat().st_size < 393216,'Linux size')
    return w/name


def measure(driver, name, expected):
    obj = w/(name+'.obj')
    run(driver,src,*win,'-o',obj)
    pin(obj,expected)
    data = obj.read_bytes()
    check(data[:4]==bytes.fromhex('64860200') and data[20:25]==b'.text','COFF')
    text = struct.unpack_from('<I',data,36)[0]
    print(name, 'COFF',len(data),'text',text,'cap minus text',393216-text,expected)
    return obj


def decode(obj):
    # Resolve branch destinations by instruction ordinal, including internal calls.
    lines = run('objdump','-drw','--no-show-raw-insn',obj).decode().splitlines()
    rows = [line.split('\t') for line in lines if re.match(r'^\s*[0-9a-f]+:\t',line)]
    labels = {int(row[0][:-1],16):i for i,row in enumerate(rows)}
    result = []
    for row in rows:
        op = row[1].split('#')[0].strip()
        branch = re.fullmatch(r'(j\w+|call)\s+([0-9a-f]+) <.*>',op)
        if branch:
            op = branch[1]+' '+str(labels[int(branch[2],16)])
        if len(row)>2:
            check(len(row)==4 and row[2].endswith('IMAGE_REL_AMD64_REL32'),'relocation')
            op += ' rel'+str(int(row[2].split(':')[0],16)-int(row[0][:-1],16))+' '+row[3]
        result.append(op)
    return result


def compare(before, after):
    a,b = decode(before),decode(after)
    check(len(a)==len(b),'instruction count')
    frames = moved = 0
    sub = re.compile(r'sub\s+\$(0x[0-9a-f]+),%rsp')
    slot = re.compile(r'-(0x[0-9a-f]+)\(%rbp\)')
    depth = high = outgoing = 0
    for i,(old,new) in enumerate(zip(a,b)):
        f = sub.fullmatch(new)
        if f and i and b[i-1].split()==['mov','%rsp,%rbp']:
            check(high+outgoing <= depth,'previous frame overlap')
            depth = int(f[1],16)
            check(sub.fullmatch(old) and depth%16==0 and depth>=112 and
                  depth < int(sub.fullmatch(old)[1],16),'frame')
            frames += 1
            high,outgoing = 64,32
            continue
        m = slot.search(old)
        if m:
            off = int(m[1],16)
            if off >= 240:
                check((off-240)%16==0,old)
                new_off = 72+(off-240)//2
                high = max(high,new_off)
                old = slot.sub(f'-{new_off:#x}(%rbp)',old)
                moved += 1
        stack = re.search(r'(0x[0-9a-f]+)\(%rsp\)',new)
        if stack:
            offset = int(stack[1],16)
            check(offset>=32 and offset%8==0,new)
            outgoing = max(outgoing,offset+8)
        check(old==new,(i,old,new))
    check(high+outgoing<=depth and moved and frames,'frame audit')
    print(before.name,'instructions',len(a),'frames',frames,'remapped',moved,
          'overflow branches',sum(x.startswith('jo ') for x in a))


def probe(source, symbol, offset, expected, control):
    # Pin each complete object before using its .text and two r6_abort relocations.
    run(cc,source,'--lib',*win,'-o','probe.obj')
    pin(w/'probe.obj',expected)
    run('objcopy','-O','binary','-j','.text','probe.obj','text.bin')
    (w/'bridge.S').write_text(f'''.text
.globl {symbol}
base:
.incbin "text.bin",0,14
.long r6_abort - . - 4
.incbin "text.bin",18,16
.long r6_abort - . - 4
.incbin "text.bin",38
.set {symbol},base+{offset}
''')
    run('cc','-O2','-Wl,-z,noexecstack',control,'bridge.S','-o','abi')
    run('./abi')
    if symbol=='wrap':
        for arg in 'samr':
            run('./abi',arg,status=3)
    print('PASS',symbol)


with tempfile.TemporaryDirectory() as tmp:
    w = Path(tmp)
    pin(ref/'rc2','479981b06351b72dbb29150848a0ea2ef6038df8232ddebd0caab3bcb023ddb2')
    pin(ref/'rt.o','f1a16995475c19b621e4d4b2d08e95d1e839f1a0d9d7f5e4dfdce159a272daa9')
    src = w/'compiler.runelle'
    src.write_bytes((ref/'compiler.runelle').read_bytes())
    pin(src,'471f9d519550ee5a301ba4a07168b8ce769c7fcaad2b2c38aa1ae6935b13cef9')
    for patch in ('win-size/direct.patch','win-rmi/target.patch'):
        run('patch','--fuzz=0','-p1','-i',here.parent/patch)
    pin(src,'c484009c0aa0b370d4fb7917f4ebe7c2b0d023f4400266849c24ad069cacddbd')
    original = w/'original.runelle'
    original.write_bytes(src.read_bytes())
    old = build(ref/'rc2','old')
    pin(old,'d79f3b092c4b88ed9745926f505e32c7feb5c710dcf72acc9a5e266572223448')
    before = measure(old,'base','3a4bd7b0d7c21b5051c104b146f7e43b1431dcac96f0d80ab1fcb0283baeb3b7')
    run('patch','--fuzz=0','-p1','-i',here/'frame.patch')
    pin(src,'b19e927af0b4072f4360e07ae4daf0a37b36feab2f29c023661fc638ddea77a8')
    cc = old
    for n in range(3):
        cc = build(cc,'r'+str(n))
    for ext in ('','.o'):
        check((w/('r1'+ext)).read_bytes()==(w/('r2'+ext)).read_bytes(),'fixed point')
    print('Linux executable',cc.stat().st_size,'object',(w/'r2.o').stat().st_size)
    measure(cc,'self','88b683a601af238fa64c86eecc63f5fec132ea7b7e5a33156eda3c10d52130e6')
    src = original
    run(cc,src,'-o','elf.o')
    check((w/'elf.o').read_bytes()==(w/'old.o').read_bytes(),'Linux regression')
    compare(before,measure(cc,'same','4657cef0775fde75d86d8b817524d15b4547d5cf13b38f8c20370068e77efcd5'))
    for source,flags in [(here/'fp.runelle',()),(here/'pressure.runelle',('-g',)),
                         (here/'pressure.runelle',('-O0',))]:
        for driver in (old,cc):
            run(driver,source,'--lib',*win,*flags,'-o',driver.name+'.obj')
        check((w/'old.obj').read_bytes()==(w/'r2.obj').read_bytes(),flags)
        if not flags:
            ops = decode(w/'r2.obj')
            for reg in ('%xmm14','%xmm15'):
                check(any(reg+',-' in op for op in ops) and
                      any('(%rbp),'+reg in op for op in ops),reg)
    print('PASS identical FP/vector XMM saves and restores, debug, -O0')
    size = here.parent/'win-size'
    roles = here.parent/'win-rmi'
    probe(here/'pressure.runelle','pressure',424,
          'c2368f17eed2bf9f63f312be3ea72bad2c02b297072767251c887e5332413d73',here/'pressure.c')
    probe(roles/'roles.runelle','abi_probe',40,
          '503c102ace525e348bef3512318c799a4232f4c730e4b5f0637fa800c422e06d',roles/'abi.c')
    probe(size/'probe.runelle','wrap',136,
          '2a3c7f9ee69e9e877985737c19b451fbd556ab384c33c4ebb8bd7f3900a70e22',size/'abi.c')

    repo = here.parents[2]
    deps = {}
    for target in ('x64-elf','win64-coff'):
        deps[target] = []
        for m in ('pool','reactor','async'):
            source = repo/('tools/stage6/async-v1' if m=='async' else 'stdlib/stage6')/(m+'.runelle')
            for driver in (old,cc):
                stem = w/(target+m+driver.name)
                run(driver,source,'--lib','--target',target,*(deps[target] if m=='async' else []),
                    '--emit-rmi',stem.with_suffix('.rmi'),'-o',stem.with_suffix('.o'))
            for ext in (['.rmi','.o'] if target=='x64-elf' else ['.rmi']):
                check((w/(target+m+'old'+ext)).read_bytes()==stem.with_suffix(ext).read_bytes(),m)
            deps[target].extend(['--import-rmi',stem.with_suffix('.rmi')])
        if target=='win64-coff':
            pin(stem.with_suffix('.rmi'),'8562aef01a625c4b0409afa964fe468b9808464b9a54af1d3baccada94cdec6d')
            print('new Win64 provider',sha256(stem.with_suffix('.o').read_bytes()).hexdigest())
    for target,other in [('x64-elf','win64-coff'),('win64-coff','x64-elf')]:
        run(cc,source,'--lib','--target',target,*deps[other][:-2],'-o','bad.o',status=2)
        check(not (w/'bad.o').exists(),'cross-import')
    client = [cc,'--tv1',here.parent/'positive.runelle']
    check(run(*client,*deps['x64-elf'],'-o','positive.o') ==
          bytes.fromhex('2d00eb00d301ffff')+b'advance\nfinish\n','Linux proof')
    pin(w/'positive.o','bbc5681f17f6cd90dd2c0730525b4e02240a3bb38fc415e5e594fd8068559f84')
    run(*client,*deps['win64-coff'],*win,'-o','denied.obj',status=2)
    check(not (w/'denied.obj').exists(),'Windows admission')
    print('PASS provider interfaces, Linux objects, roles, cross-import refusals, Win64 refusal')
