"""Build the private fixed-point rc6 variant. Never rewrite client source."""
from hashlib import sha256
from pathlib import Path
import re
import subprocess
import sys

here = Path(__file__).resolve().parent
base = here.parents[2]/'bootstrap/linux/x64/stage6'
src = (base/'runellec6-selfhost.runelle').read_bytes()
if sha256(src).hexdigest() != '0beaccaf5d176d62e44009a07114a256cade6646555d6dbd3697cb77a4ba2b88':
    raise SystemExit('re-review compiler hooks')
text = src.decode()
# Common reads of fixed offsets in the private compiler only.
for k in range(1,9):
    text = re.sub(r'\bget\(([a-z][a-z_0-9]*) \+ '+str(k)+r'\)',rf'tv_slot{k}(\1)',text)
    text += f'\nfn tv_slot{k}(i:i64)->i64 {{ return r6_sget(u64(i+{k})) }}\n'


def hook(before, after):
    global text
    if text.count(before) != 1:
        raise ValueError(before)
    text = text.replace(before, after)


hook('  let mut allow_input = 0','  let mut checked_tasks = 0\n  let mut allow_input = 0')
hook('    if cli_match(ah, 2, 0x672d, 0)', '''    if cli_match(ah, 5, 0x3176742d2d, 0)!=0 { checked_tasks = 1 }
    else if cli_match(ah, 2, 0x672d, 0)''')
hook('  // Pass 1: Scan top-level', '''  if checked_tasks!=0 { tv_check() }
  // Pass 1: Scan top-level''')
hook('    if is_kw(KW_PROGRAM) != 0 {', '''    if checked_tasks!=0 && token_kind()==TK_IDENT {
      chk(tv_is("task_step")!=0 || tv_is("task_cleanup")!=0)
      next_tok()
      chk(is_kw(KW_FN)!=0)
      parse_fn_decl(0,0)
    } else if is_kw(KW_PROGRAM) != 0 {''')

work = Path(sys.argv[2]).resolve()
work.mkdir()
(work/'compiler.runelle').write_text(text + (here/'pass.runelle').read_text())
cc = Path(sys.argv[1]).resolve(strict=True)


def run(*args):
    subprocess.run(args, check=True, cwd=work, timeout=90, env=dict(PATH='/usr/bin:/bin', LC_ALL='C'))


run('/usr/bin/cc', '-Os', '-std=c11', '-ffunction-sections', '-fdata-sections',
    '-c', base/'runtime-stage6-vheap.c', '-o', 'rt.o')
for i in range(3):
    run(cc, 'compiler.runelle', '-o', f'{i}.o')
    cc = work/f'rc{i}'
    run('/usr/bin/cc', 'rt.o', f'{i}.o', '-Wl,--gc-sections,-u,r6_svc_push',
        '-Wl,-z,noexecstack', '-Wl,--build-id=none', '-o', cc)
if (work/'1.o').read_bytes() != (work/'2.o').read_bytes() or cc.stat().st_size >= 393216:
    raise SystemExit('fixed point or size failure')
print('PASS', cc, cc.stat().st_size, (work/'2.o').stat().st_size)
