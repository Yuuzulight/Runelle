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

// SysV leaf functions have 11 allocatable GPRs. Keep all 14 parameters
// live past the branch, including the spilled comparison operand x13.
const args = Array.from({ length: 14 }, (_, i) => 'x' + i);
function probe(name, condition, reuse = false) {
  return `
export fn ${name}(${args.map(x => x + ':i64').join(',')})->i64 {
  ${reuse ? 'let v = x0 & x1' : ''}
  if ${condition} { return 3i64 }
  return ${args.join(' ^ ')}${reuse ? ' ^ v' : ''}
}
`;
}
const source = 'module compares\n' +
  probe('mask', '(x0 & x1) == x13') +
  probe('sum', '(x0 + x1) < x13') +
  probe('right', 'x13 == (x0 & x1)') +
  probe('reuse', 'v == x13', true);

const driver = `
#include <assert.h>
#include <stdint.h>
typedef int64_t probe(${args.map(() => 'int64_t').join(',')});
extern probe mask, sum, right, reuse;
extern int64_t r6_argc(void);
#define ARGS a, b, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, c
int64_t runelle_stage6_entry(void) {
  const int64_t mode = r6_argc();
  if (mode > 1) {
    int64_t a = mode == 2 ? INT64_MAX : INT64_MIN;
    int64_t b = mode == 2 ? 1 : -1, c = 0;
    sum(ARGS);
    return 1;
  }
  const int64_t values[] = { INT64_MIN, INT64_MIN+1, -4294967297LL, -1,
                            0, 1, 4294967296LL, INT64_MAX-1, INT64_MAX };
  for (int i = 0; i < 9; ++i) for (int j = 0; j < 9; ++j) for (int k = 0; k < 9; ++k) {
    int64_t a = values[i], b = values[j], c = values[k];
    int64_t bits = a ^ b ^ c;
    for (int r = 2; r <= 12; ++r) bits ^= r;
    int64_t expected = (a & b) == c ? 3 : bits;
    assert(mask(ARGS) == expected);
    assert(right(ARGS) == expected);
    assert(reuse(ARGS) == ((a & b) == c ? 3 : bits ^ (a & b)));
    int64_t s;
    if (!__builtin_add_overflow(a, b, &s)) assert(sum(ARGS) == (s < c ? 3 : bits));
  }
  return 0;
}
`;

test('Stage 6 forwards a single-use spill to the left compare operand only', { skip, timeout: 180000 }, () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'r6-spill-'));
  try {
    const opts = { cwd, env, timeout: 15000, encoding: 'utf8' };
    const rc6 = bootstrapHostRc6(cwd, env, env);
    fs.writeFileSync(path.join(cwd, 'probe.runelle'), source);
    fs.writeFileSync(path.join(cwd, 'oracle.c'), driver);
    execFileSync(rc6, ['probe.runelle', '--lib', '-o', 'probe.o'], opts);
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', 'oracle.c',
      'probe.o', 'rt6.o', '-Wl,-z,noexecstack', '-o', 'probe'], opts);
    execFileSync('./probe', [], opts);
    for (const flags of [['overflow'], ['negative', 'overflow']]) {
      assert.equal(spawnSync('./probe', flags, opts).status, 3);
    }

    function interval(fn) {
      const asm = execFileSync('objdump', ['-d', '--no-show-raw-insn', '--disassemble=' + fn, 'probe.o'], opts);
      const lines = asm.split('\n').map(line => line.replace(/^\s*[0-9a-f]+:\s*/, '').replace(/\s+/g, ' '));
      const start = lines.findIndex(line => /^(and|add) .*%rax$/.test(line));
      const end = lines.findIndex((line, i) => i > start && line === 'cmp %rcx,%rax');
      assert.ok(start >= 0 && end > start, asm);
      return lines.slice(start, end).join('\n');
    }
    // Same pressure in all four functions. Only the right-side frame
    // load may remain between the eligible producer and its comparison.
    assert.match(interval('mask'), /^and .*%rax\nmov -0x[0-9a-f]+\(%rbp\),%rcx$/);
    assert.match(interval('sum'), /^add .*%rax\njo [^\n]+\nmov -0x[0-9a-f]+\(%rbp\),%rcx$/);
    assert.match(interval('right'), /mov %rax,(-0x[0-9a-f]+\(%rbp\))\nmov [^\n]+,%rax\nmov \1,%rcx/);
    assert.match(interval('reuse'), /mov %rax,(-0x[0-9a-f]+\(%rbp\))\nmov \1,%rax/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
