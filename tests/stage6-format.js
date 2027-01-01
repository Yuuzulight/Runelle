'use strict';
// node tests/stage6-format.js <rc6> <runtime.o>
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const [compiler, runtime] = process.argv.slice(2);
assert.ok(compiler && runtime);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rc6-format-'));
const opts = { encoding: 'utf8', timeout: 10000 };
let passed = 0, rejected = 0;
function check(name, body, expected) {
  const base = path.join(tmp, name);
  fs.writeFileSync(base + '.runelle', `program
extern fn r6_print_str(s:str)->i64
extern fn r6_free(h:Handle)->i64
extern fn r6_vheap_live_handles()->u64
fn main()->i64 {
  ${body}
  geis r6_vheap_live_handles() == 0u64
  return 0
}`);
  const obj = base + '.o';
  const result = spawnSync(compiler, [base + '.runelle', '-o', obj], opts);
  if (expected === undefined) {
    assert.equal(result.status, 2, name);
    assert.equal(fs.existsSync(obj), false, name);
    rejected++;
    return;
  }
  assert.equal(result.status, 0, name);
  execFileSync('cc', ['-no-pie', obj, runtime, '-o', base], opts);
  assert.equal(execFileSync(base, [], opts), expected, name);
  passed++;
}
try {
  check('eight', `
    let a = -2147483647i32 - 1i32
    let b = -9223372036854775807i64 - 1i64
    let c = 18446744073709551615u64
    let d = true let e = 42 let f = false let g = 6u64 let mut h = -7
    let other = 5
    let tell = || -> str { f"π {{other}} {a} {b} {c} {d} {e} {f} {g} {h}" }
    h = 1
    let line = tell()
    r6_print_str(line)
    r6_free(line)
    r6_free(Handle(tell.__env))
  `, 'π {other} -2147483648 -9223372036854775808 18446744073709551615 true 42 false 6 -7\n');
  check('shadow', `
    let a = 17 let b = 0.0
    let tell = |b:i64| -> str { /* f"{missing}" */ f"{{b}} {b}/{a}/{a}" }
    let line = tell(9)
    r6_print_str(line)
    r6_free(line)
  `, '{b} 9/17/17\n');
  check('mixed', `
    let a = 1 let b = 2 let c = 3 let d = 4 let e = 5 let f = 6 let g = 7 let h = 8
    let sum = || -> i64 { a+b+c+d+e+f+g+h }
    let total = sum()
    let short = f"{total}"
    let long = f"{a}{b}{c}{d}{e}"
    r6_print_str(short)
    r6_print_str(long)
    r6_free(short)
    r6_free(long)
    r6_free(Handle(sum.__env))
  `, '36\n12345\n');
  const pad = 'x'.repeat(4096 - 24);
  check('limit', `let a = 18446744073709551615u64
    let line = f"${pad}${'{a}'.repeat(8)}"
    r6_print_str(line) r6_free(line)`, pad + '18446744073709551615'.repeat(8) + '\n');
  for (const [i, pattern] of ['{a}'.repeat(9), '{a}{a}{a}{a}{a}{a}{a}{a+1}', '{no}', '{a}}', 'x'.repeat(4097)].entries()) {
    check('invalid' + i, `let a=1 let tell = || -> str { f"${pattern}" }`);
  }
  check('type', 'let a=1 let b=0.0 let tell = || -> str { f"{a}{a}{a}{a}{a}{a}{a}{b}" }');
  check('nine', `let a=1 let b=2 let c=3 let d=4 let e=5 let f=6 let g=7 let h=8 let i=9
    let tell = || -> str { let n=i f"{a}{b}{c}{d}{e}{f}{g}{h}" }`);
  check('hidden', 'let a=1 let line=f"{a}{a}{a}{a}{a}" r6_fmt8()');
  console.log('Stage-6 interpolation:', passed, 'native,', rejected, 'rejections');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
