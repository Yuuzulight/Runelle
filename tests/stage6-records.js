'use strict';

// Run with node tests/stage6-records.js <rc6> <runtime-stage6-vheap.o>.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const [compiler, runtime] = process.argv.slice(2);
assert(compiler && runtime);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rc6-records-'));
let accepted = 0, rejected = 0, trapped = 0;
function command(exe, args, expected, name) {
  const run = spawnSync(exe, args, { timeout: 20000, encoding: 'utf8' });
  if (run.error) throw run.error;
  assert.equal(run.status, expected, name + ' ' + (run.signal || '') + ' ' + run.stderr);
}
function check(name, source, outcome = 'pass') {
  const file = path.join(tmp, name + '.runelle');
  const object = file + '.o';
  const exe = file + '.exe';
  fs.writeFileSync(file, source);
  command(compiler, [file, '-o', object], outcome === 'reject' ? 2 : 0, name);
  if (outcome === 'reject') { rejected++; return; }
  command('gcc', ['-no-pie', object, runtime, '-Wl,-z,noexecstack', '-o', exe], 0, name);
  command(exe, [], outcome === 'trap' ? 2 : outcome === 'overflow' ? 3 : 0, name);
  if (outcome === 'trap' || outcome === 'overflow') trapped++;
  else accepted++;
}
try {
  check('example', fs.readFileSync(path.join(__dirname, '../examples/stage6/ergonomics/records_and_bytes.runelle')));
  const header = 'program struct A { x:i64, y:i64 } struct B { p:A, q:A } ';
  const main = code => 'fn main() -> i64 { ' + code + ' return 0i64 }';
  const a = 'A{x:1i64,y:2i64}';
  check('two-children', header + `
    fn swap(b:B) -> B { return B{q:b.p,p:b.q} }
    fn main() -> i64 {
      let mut b = B{q:A{y:4,x:3},p:A{x:1,y:2}}
      let orig = b
      b = swap(b)
      geis b.p.y == 4i64 && b.q.x == 1i64
      geis orig.p.y == 2i64 && orig.q.x == 3i64
      return 0
    }`);
  const triple = header + 'struct C { l:B, r:B } ';
  const init = 'C{l:B{p:A{x:1,y:2},q:A{x:3,y:4}},r:B{p:A{x:5,y:6},q:A{x:7,y:8}}}';
  const modify = code => main('let mut c = ' + init + ' ' + code);
  check('deep-update', triple + `
    fn last(c:C) -> i64 { return c.r.q.y }
    fn newC() -> C { return ${init} }
    fn main() -> i64 {
      let mut c = newC()
      let saved = c
      let right = c.r
      c.r.q.y += c.l.p.y
      geis c.r.q.y == 10 && c.r.q.x == 7
      c.l.p = c.r.q
      c.r.q.x = 9
      geis c.l.p.x == 7 && c.l.p.y == 10
      geis last(saved) == 8 && last(c) == 10 && right.q.x == 7
      c.r = c.l
      c.r.p.y = c.r.q.y
      geis c.r.p.y == 4 && c.l.p.y == 10
      geis c.r.q.x == 3 && c.l.q.y == 4
      return 0
    }`);
  check('deep-alias', `program
    struct Leaf { h:Handle, ok:Bool }
    struct Inner { bytes:Leaf }
    struct Root { tag:i64, buf:Inner }
    extern fn r6_free(h:Handle) -> i64
    fn main() -> i64 {
      let h = "abc"
      let mut root = Root{buf:Inner{bytes:Leaf{ok:true,h:h}},tag:1}
      let old = root
      root.buf.bytes.ok = false
      let alias = root.buf.bytes.h
      alias[0] = 100
      geis old.buf.bytes.ok && !root.buf.bytes.ok
      geis old.buf.bytes.h[0] == 100 && root.tag == 1
      r6_free(h)
      return 0
    }`);
  check('deep-overflow', triple + modify('c.r.q.y = 9223372036854775807 c.r.q.y += 1'), 'overflow');
  check('deep-zero', triple + modify('c.r.q.y /= 0'), 'overflow');
  for (const [name, code] of Object.entries({
    deepImmutable: main('let c = ' + init + ' c.r.q.y = 9'),
    scalarPath: modify('c.l.q.wrong = 1'),
    scalarChild: modify('c.l.q.x.y = 1'),
    aggregateCompound: modify('c.l.q += c.r.p'),
    wrongWidth: modify('c.l.q.x += 1i32'),
    wrongMiddle: 'struct D{p:A,q:A} ' + modify('c.r = D{p:' + a + ',q:' + a + '}'),
    wrongLeaf: 'struct E{x:i64,y:i64} ' + modify('c.r.p = E{x:5,y:6}'),
    exportedDeep: 'export fn bad(c:C)->i64{return c.l.p.x} ' + main(''),
    ninthLane: 'struct D{l:B,r:B,tag:i64} ' + main('')
  })) check(name, triple + code, 'reject');
  check('eight-leaves', `program
    struct Four { a:i64,b:i64,c:i64,d:i64 }
    struct Eight { l:Four,r:Four }
    fn make() -> Eight {
      return Eight{l:Four{a:1,b:2,c:3,d:4},r:Four{a:5,b:6,c:7,d:8}}
    }
    fn main() -> i64 { geis make().r.d == 8i64 return 0 }`);
  check('selected', header + `
    fn pick(v:Bool) -> B {
      return if v { B{p:A{x:1,y:2},q:A{x:3,y:4}} }
        else { B{p:A{x:5,y:6},q:A{x:7,y:8}} }
    }
    fn main() -> i64 {
      geis pick(true).p.y == 2i64
      geis pick(false).q.x == 7i64
      return 0
    }`);
  check('order', header + `
    extern fn r6_free(h:Handle) -> i64
    fn step(h:Handle) -> i64 {
      let old = h[0]
      h[0] = old + 1i64
      return old
    }
    fn main() -> i64 {
      let h = "abc"
      h[0] = 0
      h[step(h)] = step(h) + 256i64
      geis h[0] == 1i64
      let b = B{q:A{y:step(h),x:step(h)},p:A{x:step(h),y:step(h)}}
      geis b.q.y == 1i64 && b.q.x == 2i64
      geis b.p.x == 3i64 && b.p.y == 4i64
      geis h[0] == 5i64
      r6_free(h)
      return 0
    }`);
  for (const [name, code] of Object.entries({
    negative: 'let h = "x" let v = h[-1i64]',
    end: 'let h = "x" h[1] = 5',
    max: 'let h = "x" let v = h[18446744073709551615u64]',
    empty: 'let h = "" let v = h[0]',
    stale: 'let h = "x" r6_free(h) let v = h[0]'
  })) check(name, 'program extern fn r6_free(h:Handle) -> i64 ' + main(code), 'trap');
  for (const [name, code] of Object.entries({
    missing: 'let b = B{p:' + a + '}',
    duplicate: 'let b = B{p:' + a + ',p:' + a + ',q:' + a + '}',
    typo: 'let b = B{p:' + a + ',q:' + a + '} let x = b.p.z',
    immutable: 'let b = B{p:' + a + ',q:' + a + '} b.p = ' + a,
    integer: 'let h = 1i64 let v = h[0]',
    floating: 'let h = "z" let v = h[0.5]',
    boolean: 'let h = "z" h[true] = 1',
    value: 'let h = "z" h[0] = 1.5',
    unclosed: 'let h = "z" let v = h[0'
  })) check(name, header + main(code), 'reject');
  for (const [name, code] of Object.entries({
    wide: 'struct Bad{p:A,q:A,r:A,s:A,t:i64} ' + main(''),
    deeper: 'struct Three{z:B} struct Four{z:Three} struct Bad{z:Four} ' + main(''),
    exported: 'export struct Bad{z:A} ' + main(''),
    exportedFn: 'export fn bad(z:B) -> i64 {return 0} ' + main(''),
    imported: 'extern fn bad(z:B) -> i64 ' + main(''),
    wrong: 'struct C{x:i64,y:i64} ' + main('let b=B{p:C{x:1,y:2},q:' + a + '}'),
    mismatch: 'struct C{p:A,q:A} fn useB(b:B)->i64{return b.q.y} ' +
      main('useB(C{p:' + a + ',q:' + a + '})'),
    flat: 'fn useB(b:B)->i64{return b.q.y} ' + main('useB(1,2,3,4)'),
    signature: 'fn apply(f:Fn(i64)->i64)->i64{return f(1)} ' +
      main('let f = || -> i64 {1i64} apply(f)'),
    runtime: 'extern fn r6_get8(h:Handle, i:i64)->i64 ' + main('let h="a" let v=h[0]')
  })) check(name, header + code, 'reject');
  console.log('Stage 6 records and bytes', { accepted, trapped, rejected });
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
