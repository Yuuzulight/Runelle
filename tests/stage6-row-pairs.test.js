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
const pair = (name, second, cap = 'n') => `
export fn ${name}(h: Handle, row: u64, j: u64) -> i64 {
  tether h as p, bytes {
    let n = bytes / 8u64
    let v = v2f64_make(ptr_getf64(p, row + j, n), ptr_getf64(p, ${second}, ${cap}))
    observe_lanes(v2f64_lo(v), v2f64_hi(v))
  }
  return 0i64
}`;
const source = `module row_pairs
extern fn observe_lanes(lo: f64, hi: f64) -> i64
${pair('same_row', 'row + j + 1u64')}
${pair('other_row', 'j + j + 1u64')}
${pair('other_col', 'row + row + 1u64')}
${pair('ordered', 'row + j + 1u64', 'n / j')}

${['nested', 'crossed'].map(name => `
export fn ${name}(h: Handle, row: u64, j: u64) -> i64 {
  tether h as p, bytes {
    tether h as q, other {
      let n = ${name === 'nested' ? 'bytes' : 'other'} / 8u64
      let v = v2f64_make(ptr_getf64(p, row + j, n), ptr_getf64(p, row + j + 1u64, n))
      observe_lanes(v2f64_lo(v), v2f64_hi(v))
    }
  }
  return 0i64
}`).join('\n')}

export fn alias_store(h: Handle, row: u64, j: u64) -> i64 {
  tether h as p, bytes {
    let n = bytes / 8u64
    let old = ptr_getf64(p, row + j, n)
    ptr_setf64(p, row + j, n, 0.0)
    ptr_setf64(p, row + j + 1u64, n, 1.0)
    let v = v2f64_make(old, ptr_getf64(p, row + j + 1u64, n))
    observe_lanes(v2f64_lo(v), v2f64_hi(v))
  }
  return 0i64
}`;

const driver = `
#include <assert.h>
#include <stdint.h>
#include <string.h>
typedef uint64_t U;
typedef int64_t I;
extern U r6_alloc(U), r6_tether_ptr(U), r6_vheap_live_handles(void), r6_vheap_live_bytes(void);
extern I r6_tether_exit(U), r6_free(U), r6_argc(void);
typedef I kernel(U, U, U);
extern kernel nested, crossed, same_row, other_row, other_col, ordered, alias_store;
static U lo, hi, seen;
I observe_lanes(double a, double b) {
    memcpy(&lo, &a, 8);
    memcpy(&hi, &b, 8);
    ++seen;
    return 0;
}
I runelle_stage6_entry(void) {
    switch (r6_argc()) {
        case 2: return same_row(r6_alloc(16), 1, 1); // low lane out
        case 3: return same_row(r6_alloc(23), 1, 0); // high lane out
        case 4: return same_row(r6_alloc(16), UINT64_MAX, 0);
        case 5: return same_row(r6_alloc(16), UINT64_MAX, 2);
        case 6: return ordered(r6_alloc(8), 1, 0); // low fault before division
        case 7: return ordered(r6_alloc(8), 0, 0); // division before high fault
        case 8: return other_row(r6_alloc(24), 0, 1);
        case 9: return other_col(r6_alloc(24), 1, 0);
    }
    U data[] = {0x8000000000000000, 1, 0xfff0000000000000, 0x7ff0000000000123,
                0x7ff8000000004567, 0xbff0000000000000, 0x7fefffffffffffff, 0};
    U h = r6_alloc(sizeof data);
    memcpy((void *)r6_tether_ptr(h), data, sizeof data);
    r6_tether_exit(h);
    // Include a wrapped sum, both alignments and reads exactly at the end.
    for (U i = 0; i < 7; ++i) {
        for (U j = 0; j < 9; ++j) {
            assert(!nested(h, i-j, j) && lo == data[i] && hi == data[i+1]);
            assert(!crossed(h, i-j, j) && lo == data[i] && hi == data[i+1]);
            seen = 0;
            assert(!same_row(h, i-j, j) && seen == 1 && lo == data[i] && hi == data[i+1]);
        }
    }
    assert(!other_row(h, 1, 2) && lo == data[3] && hi == data[5]);
    assert(!other_col(h, 1, 2) && lo == data[3] && hi == data[3]);
    assert(!alias_store(h, 1, 2) && lo == data[3] && hi == UINT64_C(0x3ff0000000000000));
    data[3] = 0;
    data[4] = hi;
    assert(!memcmp((void *)r6_tether_ptr(h), data, sizeof data));
    r6_tether_exit(h);
    r6_free(h);
    assert(!r6_vheap_live_handles() && !r6_vheap_live_bytes());
    return 0;
}
`;

test('Stage 6 repeated row sums preserve lane bits, aliasing and trap order', { skip, timeout: 180000 }, () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'r6-row-pairs-'));
  try {
    const opts = { cwd, env, encoding: 'utf8', timeout: 15000 };
    const run = (cmd, ...args) => execFileSync(cmd, args, opts);
    const rc6 = bootstrapHostRc6(cwd, env, env);
    fs.writeFileSync(path.join(cwd, 'pairs.runelle'), source);
    fs.writeFileSync(path.join(cwd, 'driver.c'), driver);
    run(rc6, 'pairs.runelle', '--lib', '-o', 'pairs.o');
    run('cc', '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', 'driver.c',
      'pairs.o', 'rt6.o', '-Wl,-z,noexecstack', '-o', 'probe');
    run('./probe');
    for (const [i, code] of [2, 2, 2, 2, 2, 3, 2, 2].entries()) {
      const result = spawnSync('./probe', Array(i + 1).fill('x'), opts);
      assert.ifError(result.error);
      assert.equal(result.status, code, 'argc=' + (i + 2));
    }

    const symbols = run('nm', '-S', '--defined-only', 'pairs.o');
    for (const fn of ['nested', 'crossed', 'same_row', 'other_row', 'other_col', 'ordered', 'alias_store']) {
      const match = symbols.match(new RegExp('^([0-9a-f]+) +([0-9a-f]+) T ' + fn + '$', 'm'));
      assert.ok(match, fn);
      const start = parseInt(match[1], 16);
      const end = start + parseInt(match[2], 16);
      const asm = run('objdump', '-d', '-j', '.text', '--start-address=' + start,
        '--stop-address=' + end, 'pairs.o');
      assert.ok(asm.includes('<' + fn + '>:'));
      assert.match(asm, /\bretq?\s*$/);
      const loads = asm.match(/\bmovupd\s+\(%r\w+,%r\w+,8\),%xmm/g) || [];
      assert.equal(loads.length, fn === 'same_row' || fn === 'nested' ? 1 : 0, asm);
      if (fn === 'same_row' || fn === 'nested') {
        assert.match(asm, /\bjae\b[\s\S]*\bjae\b[\s\S]*\bmovupd\s+\(%r/);
        assert.doesNotMatch(asm, /\bunpcklpd\b/);
      } else {
        assert.match(asm, /\bunpcklpd\b/);
      }
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
