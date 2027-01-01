'use strict';
// node tests/stage6-object-calls.js <stage6 compiler> <runtime object>
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const [compiler, runtime] = process.argv.slice(2);
assert.ok(compiler && runtime);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-objects-'));
const options = { encoding:'utf8', timeout:10000 };
let accepted = 0, rejected = 0;
function check(name, text, expected, flags=[]) {
  const file = path.join(dir, name);
  fs.writeFileSync(file+'.runelle', text);
  const result = spawnSync(compiler, [file+'.runelle', ...flags, '-o', file+'.o'], options);
  if (expected === undefined) {
    assert.equal(result.status, 2, name + ' must reject: ' + result.stderr);
    assert.equal(fs.existsSync(file+'.o'), false, name);
    rejected++;
    return;
  }
  assert.equal(result.status, 0, name + ': ' + result.stderr);
  const code = execFileSync('objdump',['-d',file+'.o'],options);
  assert.doesNotMatch(code,/\b(?:call|jmp)q?\s+\*/);
  execFileSync('gcc',['-no-pie',file+'.o',runtime,'-o',file],options);
  assert.equal(execFileSync(file,[],options),expected,name);
  accepted++;
}

const program = `
program
struct Up { n:i64 }
struct Down { n:i64 }
trait C { fn raw(self)->i64 fn calc(self,x:i64)->i64 }
extern fn r6_print_i64(x:i64)->i64
fn select(k:i64,a:dyn C,b:dyn C)->dyn C {
  return match k { 0=>a, _=>{b} }
}
fn apply(a:dyn C,b:dyn C)->i64 { return a.calc(b.raw()) }
impl C for Up {
  fn raw(self)->i64 { return self.n }
  fn calc(self,x:i64)->i64 { return self.n + x }
}
impl C for Down {
  fn raw(self)->i64 { return self.n }
  fn calc(self,x:i64)->i64 { return self.n - x }
}
fn main()->i64 {
 let mut v = Up { n:30i64 }
 let a = C::object(v)
 let b = C::object(Down {n:12i64})
 v.n = 55i64
 r6_print_i64(apply(select(0i64,a,b), select(1i64,a,b)))
 r6_print_i64(apply(select(1i64,a,b), select(0i64,a,b)))
 return 0i64
}
`;
const extra = `
struct Fake { tag:i64, n:i64 }
trait Read { fn take(self)->i64 }
impl Read for Up { fn take(self)->i64 { return self.n } }
fn trace(x:i64)->i64 { r6_print_i64(x) return x }
fn step(x:i64)->dyn C { return C::object(Up {n:trace(x)}) }
fn keep(x:dyn C,y:dyn C,z:dyn C)->dyn C { return if false {x} else {y} }
fn id<T>(x:T)->T { return x }
fn absorb(x:i64,y:i64)->i64 { return x }
`;
const body = program.replace('fn main()', extra+'fn main()');
const one = body.replace(' v.n = 55i64', ` let snapshot = select(1i64,b,a)
 v.n = 55i64
 r6_print_i64(snapshot.raw())
 r6_print_i64(keep(step(10i64),step(-2i64),step(3i64)).calc(1i64))`);
try {
  for (const flags of [[],['-O0'],['-g']]) {
    check('two'+flags, program, '42\n-18\n', flags);
    check('six'+flags, one, '30\n10\n-2\n3\n-1\n42\n-18\n', flags);
  }
  check('legacy', 'program struct dyn { v:i64 } fn take(x:dyn)->i64 { return x.v } fn main()->i64 { return take(dyn {v:0i64}) }','');
  for (const [name, before, after] of [
    ['same_layout','apply(select(0i64,a,b)', 'apply(Fake {tag:1i64,n:2i64}'],
    ['lanes','apply(select(0i64,a,b)', 'apply(1i64,2i64'],
    ['mixed','0=>a','0=>Read::object(Up {n:8i64})'],
    ['wrong_trait','apply(select(0i64,a,b)', 'apply(Read::object(v)'],
    ['scalar','0=>a','0=>2i64'],
    ['result','b:dyn C)->dyn C','b:dyn C)->dyn Read'],
    ['missing','return match k','if false {return a} let x = match k'],
    ['assign','return match k','a = b return match k'],
    ['mut','return match k','let mut alias = a return match k'],
    ['cast','return match k','let x = i64(a) return match k'],
    ['escape','return match k','let x = absorb(a) return match k'],
    ['generic','return match k','let x = id(a) return match k'],
    ['fnptr','return match k','let x = apply return match k'],
    ['wide','fn main()', 'fn wide(x:dyn C,y:dyn C,z:dyn C,n:i64)->i64 {return n} fn main()'],
    ['unknown','fn main()', 'fn other(x:dyn Missing)->i64 { return 1i64 } fn main()'],
    ['bad_impl','fn raw(self)->i64 { return self.n }','fn raw(self)->u64 { return 1u64 }'],
    ['export','fn select','export fn select'],
    ['extern','fn main()', 'extern fn foreign(x:dyn C)->i64 fn main()'],
    ['duplicate','fn main()', 'fn apply(x:i64)->i64 { return x } fn main()'],
    ['service','fn main()->i64 {','service S { fn act(x:i64,y:i64,z:i64,q:i64)->i64 } fn main()->i64 { provide S { act:apply } {}'],
    ['ctype','fn main()', 'fn wide(x:dyn C,z:f64)->i64 {return 1i64} fn main()'],
    ['badbool','fn main()', 'fn take(x:dyn C,t:bool)->i64 {return x.raw()} fn bad()->i64 { return take(step(1i64),1i64) } fn main()'],
    ['wrong_return','return a.calc(b.raw())','return true'],
    ['wrong_bool','fn main()', 'fn bad(x:dyn C)->bool { return 1i64 } fn main()'],
    ['no_impl','fn main()', 'trait No { fn get(self)->i64 } fn bad(x:dyn No)->i64 { return 1i64 } fn main()'],
    ['entry','fn main()', 'fn main(x:dyn C)'],
  ]) {
    assert.ok(body.includes(before));
    check(name, body.replace(before,after));
  }
  for (const target of ['wasm32','ptx','spirv']) check(target,program,undefined,['--target',target]);
  console.log({accepted,rejected});
} finally {
  fs.rmSync(dir,{recursive:true,force:true});
}
