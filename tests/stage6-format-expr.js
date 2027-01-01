'use strict';
// Linux x64: node tests/stage6-format-expr.js <rc6> <runtime.o>
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const [compiler, runtime] = process.argv.slice(2);
assert.ok(compiler && runtime);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rc6-expr-'));
const opts = { encoding: 'utf8', timeout: 10000 };
const guard = path.join(tmp, 'guard.c');
let passed = 0, rejected = 0;
function check(body, expected) {
  const base = path.join(tmp, 'case' + (passed + rejected));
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
  const c = spawnSync(compiler, [base + '.runelle', '-o', obj], opts);
  if (expected === undefined) {
    assert.equal(c.status, 2, body);
    assert.equal(fs.existsSync(obj), false);
    rejected++;
    return;
  }
  assert.equal(c.status, 0, body + c.stderr);
  const trap = expected === 3;
  const flags = trap ? [guard, '-Wl,--wrap=r6_str_from_ro'] : [];
  execFileSync('cc', ['-no-pie', obj, runtime, ...flags, '-o', base], opts);
  const result = spawnSync(base, [], opts);
  assert.equal(result.status, trap ? 3 : 0, body);
  assert.equal(result.stdout, trap ? '' : expected, body);
  passed++;
}
try {
  // A failed interpolation must never have called the hidden literal allocator.
  fs.writeFileSync(guard, `#include <stdint.h>
#include <stdlib.h>
uint64_t __wrap_r6_str_from_ro(uint64_t p, uint64_t n) { _Exit(91); }
`);
  check(`let a=-17 let b=5 let ready=true
    let out=f"{{{a + b}}} {a-b} {a*b} {a/b} {a%b} {ready} {b-a} {b}"
    r6_print_str(out) r6_free(out)`, '{-12} -22 -85 -3 -2 true 22 5\n');
  check(`let a=2147483647i32 let b=1i32 let c=18446744073709551615u64 let d=1u64
    let out=f"{a-b} {c + d} {c/d}"
    r6_print_str(out) r6_free(out)`, '2147483646 0 18446744073709551615\n');
  check(`let mut a=4 let b=5 let c=6 let d=7 let e=8 let f=9 let g=10 let h=11
    let show=|| -> str { f"{a+b} {c*d} {e-f} {g%h}" }
    a=20
    let out=show() r6_print_str(out) r6_free(out)
    r6_free(Handle(show.__env))`, '9 42 -1 10\n');
  check(`let b=false let a=12 let show=|b:i64| -> str { f"{a / b} {b+a}" }
    let out=show(4) r6_print_str(out) r6_free(out)`, '3 16\n');
  check(`let a=29 let b=7 let c=3 let d=2
    let out=f"{a - b * c + d} {a-b-c} {a/b*c} {a%b*d} {a-b*c/d+b} {a + a + a}"
    r6_print_str(out) r6_free(out)`, '10 19 12 2 26 87\n');
  check(`let mut a=2 let b=3 let c=4 let d=5 let e=6 let f=7 let g=8 let h=9
    let show=|| -> str { f"{{{a+b*c-d+e*f-g+h}}} {a} {b+c}" }
    a=42
    let out=show() r6_print_str(out) r6_free(out)
    r6_free(Handle(show.__env))`, '{52} 2 7\n');
  check(`let a=0x8000000000000000 let b=1 let c=0 let u=18446744073709551615u64 let v=2u64
    let out=f"{a-a+c} {a-b*c} {u+v*v}"
    r6_print_str(out) r6_free(out)`, '0 -9223372036854775808 3\n');
  check(`let a=2i32 let b=3i32 let c=4i32 let t=false
    let show=|t:i32| -> str { f"{a*b+c*t} {a+t+t}" }
    let out=show(5i32) r6_print_str(out) r6_free(out)
    r6_free(Handle(show.__env))`, '26 12\n');
  check(`let a=1 let line=f"${'{a+a+a+a+a+a+a+a}'.repeat(8)}"
    r6_print_str(line) r6_free(line)`, '88888888\n');
  for (const body of [
    'let a=9223372036854775807 let b=1 let line=f"{a+b}"',
    'let a=2147483647i32 let b=2i32 let line=f"{a*b}"',
    'let a=0x8000000000000000 let b=-1 let line=f"{a/b}"',
    'let a=7 let b=0 let line=f"{a} {a+b} {a%b}"',
    'let a=3u64 let b=0u64 let line=f"{a/b}"',
    'let a=9223372036854775807 let b=1 let line=f"{a+b-b}"',
    'let a=2147483647i32 let b=2i32 let c=0i32 let line=f"{c+a*b*c}"',
    'let a=3 let b=0 let line=f"{a+a} {b*a/b} {a}"',
    'let a=0x8000000000000000 let b=-1 let c=1 let line=f"{c+a%b}"',
  ]) check(body, 3);
  for (const pattern of ['a+', 'a ** a', 'a+1', 'a+a+a+a+a+a+a+a+a', 'a&b', 'a+unknown', 'a+u', 't+t',
    'a+foo()', 'a[x]', 'a + a ', 'a/ b', 'a%t', 'a+{b', 'a+ ', 'a+a+t', 'a*a/u', 'a+a+unknown', 'a+a*', 'a+(a+a)']) {
    check(`let a=1 let u=1u64 let t=true let line=f"{${pattern}}"`);
  }
  check(`let a=1 let b=2 let c=3 let d=4 let e=5 let f=6 let g=7 let h=8 let i=9
    let show=|| -> str { f"{a+b+c+d+e+f+g+h} {a+b+i}" }`);
  console.log('Stage-6 arithmetic interpolation:', passed, 'native,', rejected, 'rejections');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
