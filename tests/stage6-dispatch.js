'use strict';

// Run from the stage6 parity suite, or node tests/stage6-dispatch.js rc6 runtime.o
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const [compiler, runtime] = process.argv.slice(2);
assert.ok(compiler && runtime, 'expected Stage-6 compiler and runtime.o');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-dispatch-'));
const example = name => fs.readFileSync(path.join(__dirname, '..', 'examples', 'stage6', name + '.runelle'), 'utf8');
const options = { encoding: 'utf8', timeout: 10000 };
let passed = 0;
let rejected = 0;
function check(name, source, output) {
  const base = path.join(tmp, name);
  fs.writeFileSync(base + '.runelle', source);
  const r = spawnSync(compiler, [base + '.runelle', '-o', base + '.o'], options);
  if (output === undefined) {
    assert.equal(r.status, 2, name + ' must reject: ' + r.stderr);
    assert.equal(fs.existsSync(base + '.o'), false, name + ' emitted an object');
    rejected++;
    return;
  }
  assert.equal(r.status, 0, name + ' failed: ' + r.stderr);
  execFileSync('gcc', ['-no-pie', base + '.o', runtime, '-o', base], options);
  assert.equal(execFileSync(base, [], options), output, name);
  passed++;
}
try {
  const src = example('ergonomics/bound_trait');
  check('bound', src, '13\n42\n');
  check('legacy', example('03_generics_traits_closures'),
    'Runelle 2.0 Stage-6: Generics, Traits & Closures\n42\n4615063718147915776\n34\n60\n42\n99\n123\n43\n27\n4622522805030748160\n0\n');
  check('capture', `
program
extern fn r6_print_i64(x: i64) -> i64
extern fn r6_free(h: Handle) -> i64
extern fn r6_vheap_live_handles() -> u64
fn main() -> i64 {
  let a = 1i64 let b = 2i64 let c = 3i64
  let d = 4i64 let e = 5i64 let f = 6i64
  let g = 7i64
  let h = |g:i64| -> i64 { a+b+c+d+e+f+g+a }
  r6_print_i64(h(8i64))
  r6_free(Handle(h.__env))
  let t = |a:i64,b:i64,c:i64,d:i64,e:i64,f:i64,g:i64| -> i64 { a+b+c+d+e+f+g }
  r6_print_i64(t(1i64,2i64,3i64,4i64,5i64,6i64,7i64))
  geis r6_vheap_live_handles() == 0u64
  return 0i64
}
`, '30\n28\n');
  check('order', `program
extern fn r6_print_i64(x:i64)->i64
struct V { n:i64 }
trait Op { fn run(self,a:i64,b:i64,c:i64)->i64 fn value(self)->i64 }
impl Op for V {
  fn run(self,a:i64,b:i64,c:i64)->i64 { return self.n+a+b+c }
  fn value(self)->i64 { return self.n }
}
fn log(x:i64)->i64 { r6_print_i64(x) return x }
fn main()->i64 {
  let mut v = V { n:log(10i64) }
  let f = Op::run.bound(v)
  v = V { n:21i64 }
  let g = Op::value.bound(v)
  r6_print_i64(f(log(1i64),log(2i64),log(3i64)))
  r6_print_i64(g())
  return 0i64
}`, '10\n1\n2\n3\n16\n21\n');
  for (const [name, before, after] of [
    ['unknown', 'Apply::eval.bound', 'Apply::other.bound'],
    ['wrong_receiver', 'fn eval(self, x: i64) -> i64 {', 'fn eval(self: Scale, x: i64) -> i64 {'],
    ['bad_return', 'fn eval(self, x: i64) -> i64 {', 'fn eval(self, x: i64) -> u64 {'],
    ['bad_contract', 'eval(self, x: i64)', 'eval(self, x: u64)'],
    ['bad_impl', 'fn eval(self, x: i64) -> i64 {', 'fn eval(self, x: u64) -> i64 {'],
    ['flat_impostor', 'fn eval(self, x: i64) -> i64 {', 'fn eval(self, x: Scale) -> i64 {'],
    ['wide', 'base: i64', 'base: i64, extra:i64'],
    ['wrong_type', 'base: i64', 'base: u64'],
    ['bad_arity', 'f(x)', 'f()'],
    ['conflict', 'grant Apply for Scale', 'grant Apply for Offset'],
    ['missing_grant', 'grant Apply for Scale', 'impl Scale'],
    ['bad_signature', 'let a = select', 'let a:Fn()->i64 = select'],
    ['nonreceiver', 'eval(self, x: i64)', 'eval(n:Self, x: i64)'],
  ]) {
    assert.ok(src.includes(before));
    let bad = src.replace(before, after);
    if (name === 'wide') bad = bad.replace('base: n', 'base: n, extra: 1i64');
    check(name, bad);
  }
  for (const [name, body] of [
    ['duplicate', '|a:i64,a:i64| -> i64 { a }'],
    ['eight', '|a:i64,b:i64,c:i64,d:i64,e:i64,f:i64,g:i64,h:i64| -> i64 { a }'],
    ['nine', '|| -> i64 { a+b+c+d+e+f+g+h+i }'],
    ['record', '|| -> i64 { v.n }'],
  ]) check(name, `program
struct V { n:i64 }
fn main()->i64 {
  let a=1i64 let b=2i64 let c=3i64 let d=4i64
  let e=5i64 let f=6i64 let g=7i64 let h=8i64 let i=9i64 let v=V { n:a }
  let z = ${body}
  return 0i64
}`);
  const obj = example('ergonomics/trait_object');
  check('object', obj, '7\n6\n13\n9\n9\n6\n54\n');
  const disasm = execFileSync('objdump', ['-d', path.join(tmp, 'object.o')], options);
  assert.match(disasm, /\bcallq?\s+[0-9a-f]/);
  assert.doesNotMatch(disasm, /\b(?:call|jmp)q?\s+\*/);
  const setup = obj.replace('trait Transform', `
struct Other { base:i64 }
trait Show { fn show(self)->i64 }
impl Show for Offset { fn show(self)->i64 { return self.base } }
fn leak(a:i64,b:i64)->i64 { return a+b }
trait Transform`);
  check('object_setup', setup, '7\n6\n13\n9\n9\n6\n54\n');
  for (const [name, before, after] of [
    ['wrong_nominal', 'Transform::object(v)', 'Transform::object(Other { base: 7i64 })'],
    ['missing_method', 'chosen.value()', 'chosen.unsupported()'],
    ['missing_arg', 'saved.apply(trace(6i64))', 'saved.apply()'],
    ['wrong_arg', 'saved.apply(trace(6i64))', 'saved.apply(6u64)'],
    ['extra_arg', 'chosen.value()', 'chosen.value(6i64)'],
    ['unsafe_lane', 'chosen.value()', 'chosen.__tag'],
    ['unknown_selector', 'chosen.value()', 'chosen()'],
    ['mutable', 'let saved = chosen', 'let mut saved = chosen'],
    ['escape', 'return saved.apply(trace(6i64))', 'return saved'],
    ['flatten', 'let saved = chosen', 'let saved = chosen leak(chosen)'],
    ['capture_obj', 'let saved = chosen', 'let saved = chosen let f = || -> i64 { saved.value() }'],
    ['bad_method', 'fn value(self)->i64 { return self.factor }', 'fn value(self)->u64 { return 0u64 }'],
    ['payload_ty', 'factor:i64', 'factor:u64'],
    ['as_scalar', 'let saved = chosen', 'let saved = chosen let bad = !chosen'],
    ['cross_trait', 'Transform::object(v)', 'Show::object(v)'],
  ]) {
    assert.ok(obj.includes(before));
    check(name, setup.replace(before, after));
  }
  function limits(methods, types) {
    const range = n => Array.from({length:n}, (_,i)=>i);
    const method = i => 'fn m' + i + '(self)->i64';
    return `program
trait Check { ${range(methods).map(method).join(' ')} }
${range(types).map(j => `struct R${j} { x:i64 }
impl Check for R${j} {
  ${range(methods).map(i => method(i) + ' { return self.x + ' + j + 'i64 }').join('\n  ')}
}`).join('\n')}
fn main()->i64 {
  let v = Check::object(R7 { x:35i64 })
  geis v.m3() == 42i64
  return 0i64
}`;
  }
  check('object_limits', limits(4, 8), '');
  check('too_many_methods', limits(5, 8));
  check('too_many_types', limits(4, 9));
  console.log('Stage-6 dispatch and closures:', passed, 'native,', rejected, 'rejections');
} finally {
  fs.rmSync(tmp, {recursive:true, force:true});
}
