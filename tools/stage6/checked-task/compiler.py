"""Build the private fixed-point rc6 variant. Never rewrite client source."""
from hashlib import sha256
from pathlib import Path
import re
import subprocess
import sys

here = Path(__file__).resolve().parent
base = here.parents[2]/'bootstrap/linux/x64/stage6'
src = (base/'runellec6-selfhost.runelle').read_bytes()
if sha256(src).hexdigest() != '1f6b242ec80fba1397b9faa3a392262df0ecbb81f922af1c014142e9612c6844':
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
# Checked admission never permits the ordinary CLI's token recovery.
hook('    else if cli_match(ah, 2, 0x672d, 0)', '''    else if cli_match(ah, 5, 0x3176742d2d, 0)!=0 { chk(get(D_RECOVER)==0) checked_tasks = 1 }
    else if cli_match(ah, 2, 0x672d, 0)''')
hook('  // Pass 1: Scan top-level', '''  if checked_tasks!=0 { tv_check() }
  // Pass 1: Scan top-level''')
hook('    if is_kw(KW_PROGRAM) != 0 {', '''    if checked_tasks!=0 && token_kind()==TK_IDENT {
      chk(tv_is("task_step")!=0 || tv_is("task_cleanup")!=0)
      next_tok()
      chk(is_kw(KW_FN)!=0)
      parse_fn_decl(0,0)
    } else if is_kw(KW_PROGRAM) != 0 {''')

review = (here/'pass.runelle').read_text()
if sys.argv[3:] == ['--socket']:
    # Specialize the closed grammar at compiler build time. No client rewrite.
    hook('0x3176742d2d', '0x3276742d2d')
    # Factor common fixed-offset stores only for pure local or literal RHS.
    # No expression with an observable evaluation moves across the index check.
    for k in range(1, 7):
        text = re.sub(r'\bput\(([a-z][a-z_0-9]*) \+ '+str(k)+r', ([a-z][a-z_0-9]*|[0-9]+)\)',
                      rf'tv_store{k}(\1, \2)', text)
        text += f'\nfn tv_store{k}(i:i64,v:i64)->i64 {{ return put(i+{k},v) }}\n'
    review = (review[:review.index('fn tv_commit(')]
              + review[review.index('fn tv_proof('):review.index('fn tv_check(')]
              + (here/'socket.runelle').read_text())
    review = review.replace('checked-task-v1:', 'checked-task-socket-v2:')
    review = review.replace('chk(name!=tv_id("tok")', 'chk(name!=tv_id("owner") && name!=tv_id("idx") && name!=tv_id("tok")')
    review = review.replace('let timer = tv_is("task_sleep")', 'let timer = tv_is("task_wait_owned_v2")')
    review = review.replace('if timer!=0 { expect_ch(44) tv_num(60000) }',
                            'if timer!=0 { expect_ch(44) chk(tv_num(3)>0) }')
elif sys.argv[3:]:
    raise ValueError('profile')
work = Path(sys.argv[2]).resolve()
work.mkdir()
(work/'compiler.runelle').write_text(text + review)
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
