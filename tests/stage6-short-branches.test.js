'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { bootstrapHostRc6 } = require('../tools/ci/package-stage6-release');

const skip = process.platform !== 'linux' || process.arch !== 'x64';
const env = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
// Coalesced adds cost four bytes for imm8 or seven for imm32. Exercise
// the last positive rel8 displacement and the first unrepresentable one.
const spans = [[40, 10, 0], [127, 30, 1], [128, 32, 0]];
// The unordered floating comparison requires its fixed near JE. That
// keeps the loop prefix stable while we test the signed rel8 lower bound.
const backs = [[128, 24, 2], [129, 26, 1]];
// Force one live value per argument across an effectful call.
const params = Array.from({length: 12}, (_, i) => 'a' + i);
const source = `module jump
extern fn touch(n:u64)->u64
${spans.map(([size, a, b]) => `
export fn j${size}(n:u64)->u64 {
  let mut x = n
  if n != 0u64 { ${'x = x + 1u64 '.repeat(a)} ${'x = x + 1024u64 '.repeat(b)} }
  return touch(x)
}`).join('\n')}
${backs.map(([size, a, b]) => `
export fn back${size}(x:f64,y:f64,n:u64)->u64 {
  let mut z = x
  let mut v = n
  while z != y {
    ${'v = v + 1u64 '.repeat(a)} ${'v = v + 1024u64 '.repeat(b)}
    z = y
  }
  return v
}`).join('\n')}
export fn repeat_n(n:u64)->u64 {
  let mut i = 0u64
  let mut x = 1u64
  while i < n { x = x + x i = i + 1u64 }
  return x
}
export fn checked(x:i64,n:i64)->i64 {
  if n == 0i64 { return x }
  let mut v = x
  ${'v = v + 1i64 '.repeat(32)}
  return v
}
export fn pressure(${params.map(x => x + ':u64').join(',')})->u64 {
  if a0 != 0u64 { touch(a11) }
  return ${params.join(' + ')}
}
export fn unordered(x:f64,y:f64)->i64 {
  if x != y { return 1i64 }
  return 0i64
}
`;

const driver = `
#include <stdint.h>
#include <assert.h>
#include <math.h>
extern uint64_t j40(uint64_t), j127(uint64_t), j128(uint64_t), repeat_n(uint64_t);
extern uint64_t back128(double,double,uint64_t), back129(double,double,uint64_t);
extern int64_t r6_argc(void), checked(int64_t,int64_t), unordered(double,double);
extern uint64_t pressure(${params.map(() => 'uint64_t').join(',')});
static int calls;
uint64_t touch(uint64_t n) { ++calls; return n ^ 255; }
int64_t runelle_stage6_entry(void) {
  int64_t argc = r6_argc();
  if (argc > 1) {
    checked(INT64_MAX - (argc == 2 ? 0 : argc == 3 ? 15 : 31),1);
    return 1;
  }
  ${spans.map(([size, a, b]) => `assert(j${size}(0) == 255 && j${size}(7) == ((7 + ${a+b*1024}) ^ 255));`).join('\n  ')}
  assert(back128(2,2,7) == 7 && back128(1,2,7) == 7+24+2048);
  assert(back129(2,2,7) == 7 && back129(1,2,7) == 7+26+1024);
  assert(pressure(0,1,2,3,4,5,6,7,8,9,10,11) == 66 && calls == 6);
  assert(pressure(1,1,2,3,4,5,6,7,8,9,10,11) == 67 && calls == 7);
  assert(repeat_n(0) == 1 && repeat_n(63) == (UINT64_C(1)<<63) && repeat_n(64) == 0);
  assert(checked(INT64_MAX,0) == INT64_MAX && checked(INT64_MIN,1) == INT64_MIN+32 && checked(INT64_MAX-32,1) == INT64_MAX);
  assert(unordered(1,1) == 0 && unordered(2,1) == 1 && unordered(NAN,1) == 1);
  return 0;
}
`;

test('Stage 6 x64 branch ranges preserve calls, unordered comparisons and traps', { skip, timeout: 180000 }, () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'r6-branch-'));
  try {
    const opts = { cwd, env, encoding: 'utf8', timeout: 15000 };
    const run = (cmd, ...args) => execFileSync(cmd, args, opts);
    const rc6 = bootstrapHostRc6(cwd, env, env);
    fs.writeFileSync(path.join(cwd, 'jump.runelle'), source);
    fs.writeFileSync(path.join(cwd, 'driver.c'), driver);
    for (const mode of [[], ['-g'], ['-O0']]) {
      run(rc6, 'jump.runelle', '--lib', ...mode, '-o', 'jump.o');
      run('cc', '-O2', 'driver.c', 'jump.o', 'rt6.o', '-Wl,-z,noexecstack', '-o', 'probe');
      run('./probe');
      for (const n of [1, 2, 3]) {
        assert.equal(spawnSync('./probe', Array(n).fill('overflow'), opts).status, 3);
      }
      const relocs = run('readelf', '-Wr', 'jump.o');
      assert.equal((relocs.match(/R_X86_64_PLT32\s+\w+\s+touch - 4/g) || []).length, 4);
      if (mode.includes('-g')) assert.match(run('readelf', '--debug-dump=decodedline', 'jump.o'), /jump\.runelle/);
      const listing = fn => run('objdump', '-d', '--disassemble=' + fn, 'jump.o');
      if (!mode.length) {
        assert.equal((listing('checked').match(/70 [0-9a-f]{2}\s+jo\b/g) || []).length, 16);
        assert.match(listing('j40'), /74 28\s+je\b/);
        assert.match(listing('back128'), /eb 80\s+jmp\b/);
        // Shortening this JMP would give -129, so the near delta is -132.
        assert.match(listing('back129'), /e9 7c ff ff ff\s+jmp\b/);
        assert.match(listing('j127'), /74 7f\s+je\b/);
        assert.match(listing('j128'), /0f 84 80 00 00 00\s+je\b/);
        assert.match(listing('repeat_n'), /eb [89a-f][0-9a-f]\s+jmp\b/);
      } else {
        assert.match(listing('j40'), /0f 84 [0-9a-f ]+\s+je\b/);
        assert.match(listing('repeat_n'), /e9 [0-9a-f ]+\s+jmp\b/);
      }
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
