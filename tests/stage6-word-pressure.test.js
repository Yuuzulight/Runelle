'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { bootstrapHostRc6 } = require('../tools/ci/package-stage6-release');

// Cold parameters survive both nested backedges and the tether cleanup.
// Check the first fault when the final iteration would be out of bounds.
const source = `module word_pressure
export fn repeated_sum(h: Handle, rounds: u64, count: u64, seed: i64,
                       a: i64, b: i64, c: i64, d: i64) -> i64 {
  let mut total = seed
  tether h as p, bytes {
    let n = bytes / 8u64
    let mut row = 0u64
    while row < rounds {
      let mut i = 0u64
      while i < count {
        let v = ptr_get64(p, i, n)
        total = total + v
        i = i + 1u64
      }
      row = row + 1u64
    }
  }
  return total + a - b + c - d
}`;

const driver = `
#include <assert.h>
#include <stdint.h>
#include <string.h>
typedef int64_t I;
typedef uint64_t U;
extern U r6_alloc(U), r6_tether_ptr(U), r6_vheap_live_handles(void);
extern I r6_tether_exit(U), r6_free(U), r6_argc(void);
extern I repeated_sum(U, U, U, I, I, I, I, I);
I runelle_stage6_entry(void) {
    I data[] = {1, -4, 7, -8, 0x100000000LL};
    U h = r6_alloc(sizeof data);
    memcpy((void *)r6_tether_ptr(h), data, sizeof data);
    r6_tether_exit(h);
    if (r6_argc() == 2) return repeated_sum(h,1,6,INT64_MAX,0,0,0,0);
    if (r6_argc() == 3) return repeated_sum(h,1,6,0,INT64_MAX,0,0,0);
    for (I r=0; r<=8; ++r) for (I n=0; n<=5; ++n) {
        I sum = -99;
        for (I j=0; j<r; ++j) for (I i=0; i<n; ++i) sum += data[i];
        assert(repeated_sum(h,r,n,-99,11,22,44,88) == sum+11-22+44-88);
    }
    r6_free(h);
    assert(r6_vheap_live_handles()==0);
    return 0;
}`;

test('Stage 6 nested word reads retain cold arguments, bounds and signed overflow order', {
  skip: process.platform !== 'linux' || process.arch !== 'x64', timeout: 180000
}, () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'r6-words-'));
  const env = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
  const opts = { cwd, env, encoding: 'utf8', timeout: 15000 };
  const run = (cmd, ...args) => execFileSync(cmd, args, opts);
  try {
    const rc6 = bootstrapHostRc6(cwd, env, env);
    fs.writeFileSync(path.join(cwd, 'words.runelle'), source);
    fs.writeFileSync(path.join(cwd, 'driver.c'), driver);
    for (const flags of [['-O0'], ['-g'], []]) {
      run(rc6, 'words.runelle', '--lib', ...flags, '-o', 'words.o');
      run('cc', '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', 'driver.c',
        'words.o', 'rt6.o', '-Wl,-z,noexecstack', '-o', 'probe');
      run('./probe');
      for (const [args, code] of [[['x'], 3], [['x','y'], 2]]) {
        const result = spawnSync('./probe', args, opts);
        assert.ifError(result.error);
        assert.equal(result.status, code);
      }
    }
    const asm = run('objdump', '-d', '-Mintel', '--no-show-raw-insn', 'words.o');
    // Follow the loaded register to the checked addition. Ignore addresses.
    assert.match(asm, /\bmov\s+(r\w+),QWORD PTR \[rax\]\s*\n[^\n]*\n[^\n]*\badd\s+rax,\1\s*\n[^\n]*\bjo\b/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
