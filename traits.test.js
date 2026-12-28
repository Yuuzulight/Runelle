'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { parse, run } = require('./runelle/pure');
const { verify } = require('./runelle/verify');
const { replay } = require('./runelle/replay');
const { emitPure } = require('./compiler/pure');
const { emitRust } = require('./compiler/aot');
const { compileWasm } = require('./compiler/wasm');
const read = name => fs.readFileSync('examples/traits/'+name+'.runelle','utf8');
const trait = 'trait Order {fn before(Self,Self)->Bool} ';
const less = 'fn lower(a:Int,b:Int)->Bool{return lt(a,b)} ';
const bind = 'impl Order for Int = lower; ';
const choose = 'fn first<T:Order>(a:T,b:T)->T{return if Order.before(a,b){a}else{b}} ';
const base = trait + less + bind + choose;
const program = expr => 'program '+base+'return '+expr;
function rejects(code,body) {
  assert.throws(() => parse('program '+body), e => e.detail?.code === code);
}

assert.equal(run(read('earliest')),42);
assert.equal(run(read('preferred')),true);
assert.equal(run(program('first<Int>(9,4)')),4);
assert.equal(run(program('first<Int>(4,9)')),4);
const reversed = base.replace('before(a,b)','before(b,a)');
assert.equal(run('program '+reversed+'return first<Int>(4,9)'),9);
const swapped = base.replace('{a}else{b}','{b}else{a}');
for (const args of ['4,9','9,4'])
  assert.equal(run('program '+swapped+'return first<Int>('+args+')'),9);
const checked = parse(program('add(first<Int>(1,2),first<Int>(3,4))'));
assert.equal(checked.root.args[0].fn,checked.root.args[1].fn);
assert.equal(checked.root.args[0].fn.body.args[0].fn,checked.functions.get('lower'));
assert.equal(run('program fn trait(impl:Int)->Int{return impl} return trait(3)'),3);

rejects('UnknownTrait',choose+'return 0');
rejects('UnknownTrait',less+bind+'return 0');
rejects('DuplicateTrait',trait+trait+'return 0');
rejects('TraitSignature',trait.replace('->Bool','->Int')+'return 0');
rejects('TraitMethod',trait+choose.replace('before','after')+'return 0');
rejects('GenericBody',trait+choose.replace('before(a,b)','before(a,a)')+'return 0');
rejects('GenericSignature',trait+choose.replace('b:T','b:Bool')+'return 0');
rejects('UnknownImplementation',trait+bind+'return 0');
rejects('DuplicateImplementation',base+bind+'return 0');
rejects('MissingImplementation',trait+choose+'return first<Int>(1,2)');
const use = 'fn use()->Int{return first<Int>(1,2)} ';
rejects('MissingImplementation',trait+less+choose+use+bind+'return use()');
assert.equal(run('program '+trait+less+choose+bind+use+'return use()'),1);
rejects('MissingImplementation',base+'return if true { true } else { first<Bool>(true,false) }');
rejects('Type',base+'return first<Int>(1,false)');
rejects('MissingImplementation','struct A(x:Int) struct B(x:Int) '+trait+
  'fn cmp(a:A,b:A)->Bool{return true} impl Order for A=cmp; '+choose+
  'return first<B>(B(1),B(2)).x');
for (const bad of [
  'fn lower(a:Int,b:Int)->Int{return a} ',
  'fn lower(a:Int)->Bool{return true} ',
  'fn lower(a:Int,b:Bool)->Bool{return b} ',
  'fn lower<T>(x:T)->T{return x} ',
]) rejects('ImplementationType',trait+bad+bind+'return 0');

// One explicit implementation per unit. Same names cannot leak between units.
const library = (name,defs) => 'module '+name+' '+defs+'export fn '+name+
  '()->Int{return first<Int>(4,9)}';
const libs = [library('small',base),library('large',base.replace('lt(a,b)','lt(b,a)'))];
for (const sources of [libs,[...libs].reverse()])
  assert.equal(run('program import small.small import large.large return sub(large(),small())',
    undefined,sources),5);
assert.throws(() => parse('program import small.small '+trait+choose+'return first<Int>(1,2)',
  [libs[0]]),e => e.detail?.code === 'MissingImplementation');

// Eight traits, two bindings each. An extra nominal type provides binding 17.
const table = Array.from({length:8},(_,i) => 'trait R'+i+' {fn test(Self,Self)->Bool} '+
  'impl R'+i+' for Int=lower; impl R'+i+' for Bool=flag; ').join('');
const full = 'struct S(x:Int) '+less+'fn flag(a:Bool,b:Bool)->Bool{return a} '+
  'fn cmp(a:S,b:S)->Bool{return true} '+table;
assert.equal(run('program '+full+'return 1'),1);
rejects('TraitLimit',full+trait+'return 0');
rejects('ImplementationLimit',full+'impl R0 for S=cmp; return 0');
rejects('DuplicateImplementation',full+'impl R0 for Int=lower; return 0');
const many = n => Array.from({length:n},(_,i) => choose.replace('first','pick'+i)+
  'fn call'+i+'()->Int{return pick'+i+'<Int>(1,2)} ').join('');
const saturated = trait+less+bind+'fn flag(a:Bool,b:Bool)->Bool{return a} impl Order for Bool=flag; '+many(16);
assert.equal(run('program '+saturated+'return pick0<Int>(2,1)'),1);
rejects('InstantiationLimit',saturated+'return pick0<Bool>(true,false)');
rejects('MissingImplementation',trait+less+bind+many(16)+'return pick0<Bool>(true,false)');
// Fifteen constrained instances and one identity fill the same table.
const mixed = trait+less+bind+many(15)+'fn id<T>(x:T)->T{return x} '+
  'fn last()->Int{return id<Int>(5)} ';
assert.equal(run('program '+mixed+'return id<Int>(last())'),5);
rejects('InstantiationLimit',mixed+'return id<Bool>(true)');

// Predicate leaf height 32. Wrapper call, negations, method call, if and
// selector call give 32 + 1 + n + 3. Both source bodies fit depth 32.
const negate = (n,expr) => 'not('.repeat(n)+expr+')'.repeat(n);
const deep = n => trait+'fn leaf(a:Int,b:Int)->Bool{return '+negate(30,'lt(a,b)')+'} '+
  'fn lower(a:Int,b:Int)->Bool{return '+negate(n,'leaf(a,b)')+'} '+
  bind+choose+'return first<Int>(2,3)';
assert.equal(parse('program '+deep(28)).root.height,64);
assert.equal(run('program '+deep(28)),2);
rejects('Limit',deep(29));

// 13 fixed visits including the comparison call, its two arguments and lt body.
const fuel = n => 'program '+base+'fn step(x:Int,i:Int)->Int{return x} '+
  'return first<Int>(repeat('+n+',2,step),3)';
assert.equal(run(fuel(9987)),2);
assert.throws(() => run(fuel(9988)),e => e.detail?.code === 'Limit');
assert.throws(() => run(program('first<Int>(div(1,0),add(2147483647,1))')),
  e => e.detail?.code === 'Division');
assert.throws(() => run(program('first<Int>(1,0)').replace('lt(a,b)','lt(div(a,b),0)')),
  e => e.detail?.code === 'Division');
const faulting = arg => program('first<Int>(1,'+arg+')').replace('lt(a,b)','lt(div(a,0),b)');
assert.throws(() => run(faulting('add(2147483647,1)')),e => e.detail?.code === 'Overflow');
assert.throws(() => run(faulting('2')),e => e.detail?.code === 'Division');
const combined = 'program input Bytes strings const n:Int=1; collection C(Int,2) '+base+'return n';
for (const source of [read('earliest'),'program '+trait+'return 0',combined]) {
  for (const target of [verify,s => replay(s,[]),emitPure])
    assert.throws(() => target(source), e => e.detail?.code === 'UnsupportedTraits');
  for (const target of [emitRust,compileWasm])
    assert.throws(() => target(source), e => e.detail?.code === 'Syntax');
}
for (const source of [libs[0],'program import small.small '+trait+'return 0'])
  for (const target of [verify,s => replay(s,[]),emitPure])
    assert.throws(() => target(source),e => e.detail?.code === 'UnsupportedModules');
console.log('Trait selector checks passed');
