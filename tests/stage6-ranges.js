'use strict';
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function checkRanges(compiler, runtime) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rc6-ranges-'));
  const input = path.join(dir, 'input.runelle');
  const object = path.join(dir, 'input.o');
  const binary = path.join(dir, 'program');
  let count = 0;
  function check(src, status = 0, output = '') {
    fs.writeFileSync(input, src);
    fs.rmSync(object, { force: true });
    const c = spawnSync(compiler, [input, '-o', object], { timeout: 10000 });
    assert.equal(c.status, status === 'reject' ? 2 : 0, src);
    count++;
    if (status === 'reject') {
      assert.equal(fs.existsSync(object), false, src);
      return;
    }
    execFileSync('cc', ['-no-pie', object, runtime, '-o', binary]);
    const run = spawnSync(binary, [], { timeout: 3000, encoding: 'utf8' });
    assert.equal(run.status, status, src);
    assert.equal(run.stdout, output, src);
  }
  const main = body => 'program\nfn main() -> i64 { ' + body + ' return 0 }';
  try {
    check(fs.readFileSync(path.join(__dirname, '../examples/stage6/ergonomics/ranges.runelle')));
    check(`program
      extern fn r6_write_byte(b: i64) -> i64
      fn mark(b: i64) -> i64 { r6_write_byte(b) return b }
      fn main() -> i64 {
        let mut sum = 0
        for n in mark(65)..mark(67) { sum += mark(n) }
        geis sum == 131
        return 0
      }`, 0, 'ACAB');
    check(main(`
      let in = 3
      let i = 1
      let mut total = 0
      for i in i..=in {
        for j in -2..3 {
          if j == 0 { continue }
          if j > 1 { break }
          total += i
        }
      }
      for k in 0..0 { geis false }
      for k in 4..=3 { geis false }
      geis i == 1 && total == 18`));
    check(main('let mut n = 7 n += n * 2 geis n == 21'));
    for (const max of ['9223372036854775807', '2147483647i32', '18446744073709551615u64']) {
      check(main(`let mut n = 0 for k in ${max}..=${max} { n += 1 continue } geis n == 1`));
    }
    check(main('let mut n = 0u64 n -= 1u64 geis n == 18446744073709551615u64'));
    for (const body of [
      'let mut x = 9223372036854775807 x += 1',
      'let mut x = 0x8000000000000000 x -= 1',
      'let mut x = 0x8000000000000000 x /= -1',
      'let mut x = 0x8000000000000000 x %= -1',
      'let mut x = 2147483647i32 x += 1i32',
      'let mut x = 1 for i in 0..64 { x *= 2 }',
      'let mut x = 1 let mut d = 1 for i in 0..2 { x /= d d -= 1 }',
      'for i in 0..(9223372036854775807 + 1) { break }',
    ]) check(main(body), 3);
    check(main('let mut x = 9223372036854775807 x += if true { geis false 1 } else { 0 }'), 2);
    for (const body of [
      'for i in 0..3 { i = 1 }',
      'for i in 0..3 { i += 1 }',
      'for i in 0..3 {} geis i == 3',
      'for i of 0..3 {}',
      'for i in true..false {}',
      'for i in 0..2u64 {}',
      'for i in 0...2 {}',
      'for i in 0.. {}',
      'let x = 1 x += 1',
      'let mut x = true x *= true',
      'let mut x = 1 x /= 1u64',
      'let mut x = 1 x + = 1',
    ]) check(main(body), 'reject');
    return count;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = checkRanges;
if (require.main === module) console.log(checkRanges(process.argv[2], process.argv[3]), 'range checks passed');
