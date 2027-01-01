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
const source = `
module words
export fn change(h: Handle, src: u64, dst: u64, bias: i64) -> i64 {
  tether h as p,n {
    let cap = n / 8u64
    let x = ptr_get64(p,src,cap)
    let y = x + bias
    ptr_set64(p,dst,cap,y)
    return ptr_get64(p,src,cap)
  }
  return 0i64
}
export fn fixed(h: Handle) -> i64 {
  tether h as p,n {
    return ptr_get64(p,1u64,n / 8u64)
  }
  return 0i64
}
export fn tight(h:Handle,a:i64,b:i64,c:i64,d:i64,e:i64,f:i64,i:u64)->i64 {
  tether h as p,n {
    let x = ptr_get64(p,i,n / 8u64)
    return x ^ a ^ b ^ c ^ d ^ e ^ f
  }
  return 0i64
}
export fn store(h:Handle,i:u64,v:i64)->i64 {
  tether h as p,n {
    ptr_set64(p,i,n / 8u64,v)
  }
  return 0i64
}
export fn read_word(h:Handle,i:u64)->i64 {
  tether h as p,n {
    return ptr_get64(p,i,n / 8u64)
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
extern I r6_free(U), r6_get64(U,U), r6_set64(U,U,I), r6_argc(void);
extern I change(U,U,U,I), fixed(U), tight(U,I,I,I,I,I,I,U), store(U,U,I), read_word(U,U);
I runelle_stage6_entry(void) {
  // The trailing seven bytes do not constitute a valid extra word.
  U h = r6_alloc(17*8+7);
  r6_set64(h,0,INT64_MAX);
  switch (r6_argc()) {
    case 2: change(h,17,17,1); return 1;
    case 3: change(h,0,17,1); return 1;
    case 4: change(h,0,17,0); return 1;
    case 5: store(h,17,22); return 1;
    case 6: read_word(h,UINT64_MAX); return 1;
  }
  I reference[17];
  for (U i=0; i<17; i++) {
    reference[i] = i%2 ? INT64_MIN+(I)i : INT64_MAX-(I)i;
    store(h,i,reference[i]);
    assert(r6_get64(h,i) == reference[i]);
    assert(read_word(h,i) == reference[i]);
    assert(tight(h,1,2,3,4,5,6,i) == (reference[i]^7));
    reference[i] = ((I)i-8)*INT64_C(4294967311);
    r6_set64(h,i,reference[i]);
  }
  for (U i=0; i<17; i++) for (U j=0; j<17; j++) {
    I delta = (I)i - (I)j + 7;
    reference[j] = reference[i] + delta;
    assert(change(h,i,j,delta) == reference[i]);
    assert(fixed(h) == reference[1]);
    for (U k=0; k<17; k++) assert(r6_get64(h,k) == reference[k]);
  }
  r6_free(h);
  assert(!r6_vheap_live_handles() && !r6_vheap_live_bytes());
  return 0;
}
`;

test('Stage 6 indexed qword addresses preserve aliasing, bounds and trap order', { skip, timeout: 180000 }, () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'r6-sib64-'));
  try {
    const opts = { cwd, env, encoding: 'utf8', timeout: 15000 };
    const run = (cmd, ...args) => execFileSync(cmd, args, opts);
    const rc6 = bootstrapHostRc6(cwd, env, env);
    fs.writeFileSync(path.join(cwd, 'memory.runelle'), source);
    fs.writeFileSync(path.join(cwd, 'driver.c'), driver);
    for (const flags of [[], ['-O0'], ['-g']]) {
      run(rc6, 'memory.runelle', '--lib', ...flags, '-o', 'memory.o');
      run('cc', '-O2', '-Wall', '-Wextra', '-Werror', 'driver.c', 'memory.o', 'rt6.o', '-Wl,-z,noexecstack', '-o', 'probe');
      run('./probe');
      // Invalid read, signed overflow before invalid write, then invalid writes and huge index.
      for (const [i, code] of [2, 3, 2, 2, 2].entries()) {
        assert.equal(spawnSync('./probe', Array(i + 1).fill('x'), opts).status, code, 'case ' + (i + 2));
      }
      const asm = fn => run('objdump', '-d', '--disassemble=' + fn, 'memory.o');
      const load = asm('read_word'), store = asm('store');
      const shift = /\bshl\s+\$0x3,%rcx/;
      if (!flags.length) {
        assert.match(load, /\bmov\s+(?:0x0)?\(%r\w+,%r\w+,8\),%r/);
        assert.match(store, /\bmov\s+%r\w+,(?:0x0)?\(%r\w+,%r\w+,8\)/);
        assert.doesNotMatch(load + store, shift);
      } else {
        assert.match(load, shift);
        assert.match(store, shift);
      }
      assert.match(asm('fixed'), shift);
      assert.match(asm('tight'), shift);
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
