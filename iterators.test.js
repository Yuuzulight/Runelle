'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { parse, run } = require('./runelle/pure');
const { verify } = require('./runelle/verify');
const { replay } = require('./runelle/replay');
const { emitPure } = require('./compiler/pure');
const { emitRust } = require('./compiler/aot');
const { compileWasm } = require('./compiler/wasm');
const read = name => fs.readFileSync('examples/iterators/'+name+'.runelle','utf8');
const ints = 'program collection N(Int,64) ';
const test = 'fn zero(v:Int,i:Int)->Bool{return eq(v,0)} ';
const flags = 'program collection F(Bool,2) fn flag(v:Bool,i:Int)->Bool{return v} ';
function rejects(code,action) {
  assert.throws(action,e => e.detail?.code === code);
}
assert.equal(run(read('empty-span')),true);
assert.equal(run(read('sequential')),false);
assert.equal(run(ints+test+'return N().push(3).push(0).any(zero)'),true);
assert.equal(run(ints+test+'return N().push(3).push(4).any(zero)'),false);
assert.equal(run(ints+test+'return N().push(0).push(0).all(zero)'),true);
assert.equal(run('program struct R(any:Int,all:Int) return add(R(2,3).any,R(2,3).all)'),5);
const fault = 'fn check(v:Int,i:Int)->Bool{return eq(div(1,v),1)} ';
for (const [op,stop,go] of [['any',1,2],['all',2,1]]) {
  const answer = op === 'any';
  const evaluate = xs => run(ints+fault+'return '+xs+'.'+op+'(check)');
  assert.equal(evaluate('N()'),!answer);
  assert.equal(evaluate('N().push('+stop+').push(0)'),answer);
  rejects('Division',() => evaluate('N().push('+go+').push(0)'));
  rejects('Division',() => evaluate('N().push(0).push('+stop+')'));
  // Receiver construction is eager even if its first value would decide.
  rejects('Overflow',() => evaluate('N().push('+stop+').push(add(2147483647,1))'));
  rejects('Overflow',() => evaluate('N().push(0).push(add(2147483647,1))'));
  // Expanded height = leaf 32 + wrapper call + n negations + predicate call + method.
  const negate = (n,x) => 'not('.repeat(n)+x+')'.repeat(n);
  const deep = n => ints+'fn leaf(v:Int,i:Int)->Bool{return '+negate(30,'eq(v,i)')+'} '+
    'fn wrap(v:Int,i:Int)->Bool{return '+negate(n,'leaf(v,i)')+'} '+
    'fn pred(v:Int,i:Int)->Bool{return wrap(v,i)} return N().push(0).'+op+'(pred)';
  assert.equal(parse(deep(29)).root.height,64);
  assert.equal(run(deep(29)),false);
  rejects('Limit',() => parse(deep(30)));
  for (const [decl,code] of [
    ['', 'Unknown'],
    ['fn pred(x:Int)->Bool{return true} ', 'Type'],
    ['fn pred(x:Bool,i:Int)->Bool{return x} ', 'Type'],
    ['fn pred(x:Int,i:Bool)->Bool{return i} ', 'Type'],
    ['fn pred(x:Int,i:Int)->Int{return x} ', 'Type'],
    ['fn pred<T>(x:T)->T{return x} ', 'GenericCallback'],
  ]) rejects(code,() => parse(ints+decl+'return N().'+op+'(pred)'));
  rejects('Syntax',() => parse(ints+test+'return N().'+op+'(zero,zero)'));

  // Method + repeat + count + two pushes, two values and empty = 8.
  // One visit per identity step and one per predicate actually called.
  const fuel = (n,first) => flags+'fn keep(a:F,i:Int)->F{return a} return repeat('+
    n+',F().push('+first+').push('+answer+'),keep).'+op+'(flag)';
  assert.equal(run(fuel(9991,answer)),answer);
  rejects('Limit',() => run(fuel(9992,answer)));
  assert.equal(run(fuel(9990,!answer)),answer);
  rejects('Limit',() => run(fuel(9991,!answer)));
}

// Visit the last valid index and keep nested callbacks in their own scope.
const full = ints+'fn append(a:N,i:Int)->N{return a.push(i)} '+
  'fn same(v:Int,i:Int)->Bool{return eq(v,i)} fn last(v:Int,i:Int)->Bool{return eq(i,63)} '+
  'return repeat(64,N(),append).';
assert.equal(run(full+'all(same)'),true);
assert.equal(run(full+'any(last)'),true);
assert.equal(run(ints+'collection Rows(N,2) '+test+
  'fn contains(a:N,i:Int)->Bool{return a.any(zero)} return Rows().push(N().push(0)).push(N()).all(contains)'),false);
rejects('Type',() => parse('program struct A(v:Int) struct B(v:Int) collection Rows(A,2) '+
  'fn pred(x:B,i:Int)->Bool{return true} return Rows().any(pred)'));

// 2080 copied slots per visited predicate. A second visit exceeds 4096.
const storage = ints+'fn append(a:N,i:Int)->N{return a.push(i)} '+
  'fn pred(v:Int,i:Int)->Bool{return eq(repeat(64,N(),append).size(),v)} return N().push(64).push(64).';
assert.equal(run(storage+'any(pred)'),true);
rejects('Storage',() => run(storage+'all(pred)'));
const mismatch = storage.replaceAll('push(64)','push(63)');
assert.equal(run(mismatch+'all(pred)'),false);
rejects('Storage',() => run(mismatch+'any(pred)'));
// One receiver costs 2080 slots. A second evaluation would exceed 4096.
assert.equal(run(full+'any(same)'),true);
const text = 'program strings collection N(Int,2) fn yes(s:String)->Bool{return true} '+
  'fn pred(v:Int,i:Int)->Bool{return yes("'+'x'.repeat(2049)+'")} return N().push(1).push(2).';
assert.equal(run(text+'any(pred)'),true);
rejects('StringLimit',() => run(text+'all(pred)'));
const negative = text.replace('return true','return false');
assert.equal(run(negative+'all(pred)'),false);
rejects('StringLimit',() => run(negative+'any(pred)'));

const lib = (name,value) => 'module '+name+' collection N(Int,1) '+
  'fn pred(v:Int,i:Int)->Bool{return eq(v,'+value+')} export fn '+name+'()->Bool{return N().push(1).any(pred)}';
const libs = [lib('one',1),lib('two',2)];
for (const sources of [libs,[...libs].reverse()])
  assert.equal(run('program import one.one import two.two return if one() { not(two()) } else { false }',undefined,sources),true);
const imported = 'program import m.pred collection N(Int,1) return N().push(0).all(pred)';
assert.equal(run(imported,undefined,['module m export fn pred(v:Int,i:Int)->Bool{return eq(v,i)}']),true);
rejects('PrivateExport',() => parse(imported,['module m fn pred(v:Int,i:Int)->Bool{return true}']));

const evidence = verify('program fn f(x:Int)->Int ensures true {return x} return 0');
for (const source of [read('empty-span'),read('sequential')]) {
  for (const target of [verify,s => replay(s,evidence),emitPure])
    rejects('UnsupportedCollection',() => target(source));
  for (const target of [emitRust,compileWasm]) rejects('Syntax',() => target(source));
}
console.log('Short-circuit collection predicate checks passed');
