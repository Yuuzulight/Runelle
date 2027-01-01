'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { bootstrapHostRc6 } = require('../tools/ci/package-stage6-release');

const env = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const skip = process.platform !== 'linux' || process.arch !== 'x64';

// Independent of the byte benchmark. Vary the start value, accumulator and
// high halves of both compare operands to detect truncation and stale AL bits.
const filter = (name, op, body = 'total = total + 1u64') => `
export fn ${name}(start:u64, m:u64, y:u64, n:u64, seed:u64)->u64 {
  let mut total = seed
  let mut i = 0u64
  while i < n {
    if ((start + i) & m) ${op} y { ${body} }
    i = i + 1u64
  }
  return total
}`;

const source = `module holdouts
extern fn record(i:u64)->i64
${filter('equal_count', '==')}
${filter('different_count', '!=')}
${filter('below_count', '<')}
${filter('weighted_count', '==', 'total = total + 2u64')}
${filter('ordered', '==', 'record(i) total = total + 1u64')}
export fn checked(x:u64, y:u64, seed:i64)->i64 {
  let mut total = seed
  let mut i = 0u64
  while i < 1u64 {
    if x == y { total = total + 1i64 }
    i = i + 1u64
  }
  return total
}
`;

const driver = `
#include <stdint.h>
#include <assert.h>
typedef uint64_t word;
typedef word count_fn(word, word, word, word, word);
extern count_fn equal_count, different_count, below_count, weighted_count, ordered;
extern int64_t checked(word, word, int64_t);
extern int64_t r6_argc(void);
static word trace[257], used;
int64_t record(word i) {
  assert(used < 257);
  trace[used++] = i;
  return 0;
}
int64_t runelle_stage6_entry(void) {
  if (r6_argc() > 1) {
    checked(7,7,INT64_MAX);
    return 1;
  }
  assert(checked(7,8,INT64_MAX) == INT64_MAX);
  assert(checked(7,7,INT64_MIN) == INT64_MIN + 1);
  const word high = UINT64_C(1) << 63;
  const word values[] = {0,1,2,7,255,256,high,high+1,UINT64_MAX};
  const word counts[] = {0,1,2,17,257};
  for (unsigned a = 0; a < 9; a++) for (unsigned b = 0; b < 9; b++)
    for (unsigned c = 0; c < 9; c++) for (unsigned d = 0; d < 5; d++) {
      word x = values[a], m = values[b], y = values[c], n = counts[d];
      word seed = values[(a+b+c+d)%9], matches = 0, less = 0;
      used = 0;
      word result = ordered(x,m,y,n,seed);
      for (word i = 0; i < n; ++i) {
        word v = (x+i)&m;
        if (v == y) {
          assert(matches < used && trace[matches] == i);
          ++matches;
        }
        less += v < y;
      }
      assert(matches == used && result == seed + matches);
      assert(equal_count(x,m,y,n,seed) == seed + matches);
      assert(different_count(x,m,y,n,seed) == seed + n - matches);
      assert(below_count(x,m,y,n,seed) == seed + less);
      assert(weighted_count(x,m,y,n,seed) == seed + 2*matches);
    }
  return 0;
}
`;

test('Stage 6 event counters retain 64-bit comparisons, wrap, effects and traps', { skip, timeout: 180000 }, () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'r6-events-'));
  try {
    const opts = { cwd, env, timeout: 15000, encoding: 'utf8' };
    const rc6 = bootstrapHostRc6(cwd, env, env);
    fs.writeFileSync(path.join(cwd, 'filter.runelle'), source);
    fs.writeFileSync(path.join(cwd, 'oracle.c'), driver);
    execFileSync(rc6, ['filter.runelle', '--lib', '-o', 'filter.o'], opts);
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', 'oracle.c',
      'filter.o', 'rt6.o', '-Wl,-z,noexecstack', '-o', 'check'], opts);
    execFileSync('./check', [], opts);
    assert.equal(spawnSync('./check', ['overflow'], opts).status, 3);
    // Binutils 2.42 can count the unnamed .text prefix against the first
    // symbol's size with --disassemble=name. Use its exact ELF range instead.
    const symbols = execFileSync('nm', ['-S', '--defined-only', 'filter.o'], opts);
    const listing = fn => {
      const match = symbols.match(new RegExp('^([0-9a-f]+) +([0-9a-f]+) T ' + fn + '$', 'm'));
      assert.ok(match, 'missing text symbol ' + fn);
      const start = parseInt(match[1], 16);
      const end = start + parseInt(match[2], 16);
      const code = execFileSync('objdump', ['-d', '-j', '.text', '--start-address=' + start,
        '--stop-address=' + end, 'filter.o'], opts);
      assert.ok(code.includes('<' + fn + '>:'), 'missing entry for ' + fn);
      assert.match(code, /\bretq?\s*$/, 'incomplete disassembly of ' + fn);
      return code;
    };
    assert.match(listing('equal_count'), /\bsete\s+%al/);
    assert.match(listing('different_count'), /\bsetne\s+%al/);
    for (const fn of ['equal_count', 'different_count']) {
      const code = listing(fn);
      assert.doesNotMatch(code, /\bj(?:e|ne)\b/);
      assert.match(code, /\bmovzbl\s+%al,\s*%eax/);
    }
    assert.match(listing('ordered'), /\bcallq?\b/);
    assert.match(listing('checked'), /\bjo\b/);
    for (const fn of ['below_count', 'weighted_count', 'ordered', 'checked']) {
      assert.doesNotMatch(listing(fn), /\bsetn?e\s+%al/);
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
