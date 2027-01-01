'use strict';
const assert = require('node:assert/strict');
const { spawnSync, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function testCleanup(compiler, runtime) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-'));
  const src = path.join(tmp, 'input.runelle');
  const exe = path.join(tmp, 'prog');
  let runs = 0;
  const check = (program, output = '') => {
    const obj = path.join(tmp, String(++runs) + '.o');
    fs.writeFileSync(src, program);
    const c = spawnSync(compiler, [src, '-o', obj], { timeout: 10000 });
    assert.equal(c.status, output === null ? 2 : 0, String(program));
    if (output === null) return assert(!fs.existsSync(obj));
    execFileSync('cc', ['-no-pie', '-Wl,-z,noexecstack', obj, runtime, '-o', exe]);
    const r = spawnSync(exe, [], { timeout: 5000, encoding: 'utf8' });
    assert.equal(r.status, 0, String(program) + r.stderr);
    assert.equal(r.stdout, output, String(program));
  };
  const pre = 'program\nextern fn r6_write_byte(n: i64) -> i64\n';
  const main = body => pre + 'fn main() -> i64 { ' + body + ' return 0 }';
  try {
    check(fs.readFileSync(path.join(__dirname, '../examples/stage6/ergonomics/scoped-cleanup.runelle')));
    check(main(`
      let mut n = 65
      defer r6_write_byte(n)
      n = n + 1
      if n == 66 { defer r6_write_byte(n) defer r6_write_byte(67) }
      if n == 0 { defer r6_write_byte(88) }
      r6_write_byte(68)
    `), 'CBDA');
    check(pre + `
      extern fn r6_alloc(n:u64)->Handle
      extern fn r6_free(h:Handle)->i64
      extern fn r6_vheap_live_handles()->u64
      service S { fn code()->i64 }
      fn outer()->i64 { return 65 }
      fn inner()->i64 { return 66 }
      fn log(x:i64)->i64 { return r6_write_byte(S::code()+x) }
      fn main()->i64 {
        provide S { code:outer } {
          defer log(0)
          let mut i=0
          while i<2 {
            let h=r6_alloc(1u64)
            defer r6_free(h)
            defer log(2)
            provide S { code:inner } {
              tether h as p,n {
                defer log(0)
                i=i+1
                if i==1 { continue }
                break
              }
            }
          }
          geis r6_vheap_live_handles()==0u64
          geis S::code()==65
        }
        return 0
      }`, 'BCBCA');
    check(pre + `
      enum R { Ok(i64), Err(i64) }
      fn get()->R { return R::Err(90) }
      fn test()->R {
        defer r6_write_byte(65)
        defer r6_write_byte(get()?)
        return R::Ok(2)
      }
      fn main()->i64 {
        let e=match test(){ R::Ok(v)=>v, R::Err(x)=>x }
        r6_write_byte(e)
        return 0
      }`, 'AZ');
    check(pre + `
      fn defer(x:i64)->i64 { return r6_write_byte(x) }
      fn test(x:i64)->i64 {
        defer r6_write_byte(65)
        return r6_write_byte(x)
      }
      fn main()->i64 { defer(68) test(66) return 0 }`, 'DBA');
    check(main('let n=if true { defer r6_write_byte(65) 2 } else { 1 } geis n==2'), 'A');
    for (const body of ['defer unknown(1)', 'defer r6_write_byte(1u64)', 'defer r6_write_byte()',
      'defer r6_write_byte(1,2)', 'defer { r6_write_byte(1) }', 'defer r6_write_byte(true)',
      'let r6_write_byte=1 defer r6_write_byte(1)', 'defer r6_write_byte(1) '.repeat(769)])
      check(main(body), null);
    check(pre + "struct Box { x:i64 } fn bad(b:Box)->i64 { return b.x } fn main()->i64 { defer bad(1) return 0 }", null);
    check(fs.readFileSync(path.join(__dirname, '../examples/stage6/ergonomics/interpolation.runelle')),
      '{queue} items=42 ready=true\n');
    const fmt = body => pre + `
      extern fn r6_print_str(s:str)->i64
      extern fn r6_free(h:Handle)->i64
      fn main()->i64 {
        let a = -2147483647i32 - 1i32
        let b = -9223372036854775807i64 - 1i64
        let c = 18446744073709551615u64
        let d = false
        let line = ${body}
        defer r6_free(line)
        r6_print_str(line)
        return 0
      }`;
    check(fmt('f"π {a} {b} {c} {d}"'),
      'π -2147483648 -9223372036854775808 18446744073709551615 false\n');
    check(fmt('"plain {missing}"'), 'plain {missing}\n');
    check(fmt('f"' + 'a'.repeat(4096) + '"'), 'a'.repeat(4096) + '\n');
    for (const pattern of ['{}', '{a', '}', '{a+1}', '{missing}', '{a}{a}{a}{a}{a}', 'X'.repeat(4097)])
      check(fmt('f"' + pattern + '"'), null);
    check(main('let x=1.0 let y=f"{x}"'), null);
    check(main('let x=Handle(1u64) let y=f"{x}"'), null);
    check(main('let x=f"ok" r6_fmt4()'), null);
    check(main(`
      defer r6_write_byte(90)
      for i in 65..=68 {
        defer r6_write_byte(i)
        if i==65 { continue }
        for j in 1..3 { defer r6_write_byte(48+j) break }
        if i==67 { break }
      }
    `), 'A1B1CZ');
    const aggregate = pre + `
      struct Inner { n:i64 }
      struct Box { inner:Inner, sum:i64 }
      extern fn r6_free(h:Handle)->i64
      fn main()->i64 {
        let buf="AB"
        defer r6_free(buf)
        let mut b=Box {inner:Inner {n:1},sum:0}
        for i in 0..2 { b.sum += buf[i] }
        geis b.sum==131
        geis b.inner.n==1
        return 0
      }`;
    check(aggregate);
    check(aggregate.replace('b.sum +=', 'b.inner +='), null);
    check(pre + `
      extern fn r6_free(h:Handle)->i64
      extern fn r6_region_enter()->u64
      extern fn r6_region_exit(m:u64)->i64
      fn main()->i64 {
        let mark=r6_region_enter()
        defer r6_region_exit(mark)
        let mut n=1
        let line=f"{n}"
        defer r6_free(line)
        n += 1
        r6_write_byte(line[0])
        return 0
      }`, '1');
    check(pre + `
      fn done() { r6_write_byte(90) return }
      fn log(x:i64) { r6_write_byte(x) return }
      fn main()->i64 { defer done() defer log(65) return 0 }
    `, 'AZ');
    check(main('defer r6_free()'), null);
    check(pre + `
      struct Bad { n:i64 }
      fn main()->i64 {
        let limit=2
        let dummy=Bad{n:0}
        let fun=||->i64 { /* dummy */ for i in 0..limit { defer r6_write_byte(i+65) } 42 }
        geis fun()==42
        return 0
      }`, 'AB');
    return runs;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
module.exports = testCleanup;
if (require.main === module) console.log(testCleanup(...process.argv.slice(2)));
