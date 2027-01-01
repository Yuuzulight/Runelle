'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { bootstrapHostRc6 } = require('../tools/ci/package-stage6-release');

const skip = process.platform !== 'linux' || process.arch !== 'x64';
const env = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const kernels = path.join(__dirname, '../tools/bench/opt381/kernels.runelle');
const extra = `
export fn read_byte(h: Handle, i: u64) -> i64 {
  tether h as p,n { return ptr_get8(p,i,n) }
  return 0i64
}
export fn tight(h:Handle,a:i64,b:i64,c:i64,d:i64,e:i64,f:i64,i:u64)->i64 {
  tether h as p,n {
    let x = ptr_get8(p,i,n)
    return x ^ a ^ b ^ c ^ d ^ e ^ f
  }
  return 0i64
}
`;
const driver = `
#include <assert.h>
#include <stdint.h>
typedef uint64_t U;
typedef int64_t I;
extern U r6_alloc(U), r6_vheap_live_handles(void), r6_vheap_live_bytes(void);
extern I r6_free(U), r6_set8(U,U,I), r6_argc(void);
extern I read_byte(U,U), tight(U,I,I,I,I,I,I,U), squared_error(U,U,I);
extern U count_events(U,U,U,U);
I runelle_stage6_entry(void) {
  U h = r6_alloc(256);
  for (I i=0; i<256; ++i) r6_set8(h,i,i);
  switch (r6_argc()) {
    case 2: read_byte(h,256); return 1;
    case 3: tight(h,1,2,3,4,5,6,UINT64_MAX); return 1;
    case 4: count_events(h,257,UINT64_MAX,0); return 1;
    case 5: squared_error(h,257,INT64_MIN); return 1;
    case 6: squared_error(h,1,INT64_MIN); return 1;
    case 7: squared_error(h,1,3037000500LL); return 1;
    case 8: squared_error(h,2,3037000499LL); return 1;
  }
  // Enumerating all byte values leaves exactly 8-popcount(mask) free bits.
  for (U a=0; a<256; ++a) for (U b=0; b<256; ++b) {
    U expected = 256u >> __builtin_popcount(a|b);
    assert(count_events(h,256,a,b) == expected);
    assert(count_events(h,256,a,b|(UINT64_MAX<<8)) == expected);
    assert(count_events(h,256,a|(UINT64_C(1)<<63),b) == 0);
  }
  I sum=0;
  U matches=0;
  for (I i=0; i<=256; ++i) {
    assert(squared_error(h,i,-128) == sum);
    assert(count_events(h,i,3,6) == matches);
    if (i == 256) break;
    assert(read_byte(h,i) == i);
    assert(tight(h,1,2,3,4,5,6,i) == (i^7));
    sum += (i+128)*(i+128);
    matches += i%8 == 3;
  }
  r6_free(h);
  assert(!r6_vheap_live_handles() && !r6_vheap_live_bytes());
  return 0;
}
`;

test('Stage 6 indexed byte loads preserve unsigned values, spills and trap order', { skip, timeout: 180000 }, () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'r6-byte-sib-'));
  try {
    const opts = { cwd, env, encoding: 'utf8', timeout: 15000 };
    const run = (cmd, ...args) => execFileSync(cmd, args, opts);
    const rc6 = bootstrapHostRc6(cwd, env, env);
    fs.writeFileSync(path.join(cwd, 'bytes.runelle'), fs.readFileSync(kernels, 'utf8') + extra);
    fs.writeFileSync(path.join(cwd, 'driver.c'), driver);
    for (const flags of [[], ['-O0'], ['-g']]) {
      run(rc6, 'bytes.runelle', '--lib', ...flags, '-o', 'bytes.o');
      run('cc', '-O2', '-Wall', '-Wextra', '-Werror', 'driver.c', 'bytes.o', 'rt6.o', '-Wl,-z,noexecstack', '-o', 'probe');
      run('./probe');
      for (const [i, code] of [2, 2, 2, 2, 3, 3, 3].entries()) {
        assert.equal(spawnSync('./probe', Array(i + 1).fill('x'), opts).status, code, 'case ' + (i + 2));
      }
      // Ubuntu binutils 2.42 may truncate the first function when asked
      // for a symbol by name. Bound disassembly by the ELF symbol extent.
      const symbols = run('nm', '-S', '--defined-only', 'bytes.o');
      for (const fn of ['read_byte', 'tight', 'squared_error', 'count_events']) {
        const match = symbols.match(new RegExp('^([0-9a-f]+) +([0-9a-f]+) T ' + fn + '$', 'm'));
        assert.ok(match, 'missing text symbol ' + fn);
        const start = parseInt(match[1], 16);
        const end = start + parseInt(match[2], 16);
        const asm = run('objdump', '-d', '-j', '.text', '--start-address=' + start,
          '--stop-address=' + end, 'bytes.o');
        assert.ok(asm.includes('<' + fn + '>:'), 'missing entry for ' + fn);
        assert.match(asm, /\bretq?\s*$/, 'incomplete disassembly of ' + fn);
        if (!flags.length) assert.match(asm, /\bmovzb[lq]\s+(?:0x0)?\(%r\w+,%r\w+,1\),%/);
        else assert.match(asm, /\bmovzbq\s+\(%rax\),%/);
      }
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
