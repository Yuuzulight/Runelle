'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { parse, run } = require('./runelle/pure');
const { verify } = require('./runelle/verify');
const { replay } = require('./runelle/replay');
const { emitPure } = require('./compiler/pure');
const { emitRust } = require('./compiler/aot');
const { compileWasm } = require('./compiler/wasm');
const read = name => fs.readFileSync('examples/generics/' + name + '.runelle','utf8');
const id = 'fn id<T>(x:T)->T{return x} ';
const pick = 'fn pick<U>(c:Bool,x:U,y:U)->U{return if c {x} else {y}} ';
const main = expr => 'program ' + id + pick + 'return ' + expr;
function reject(code,source) {
  assert.throws(() => parse(source),e => e.detail?.code === code);
}

assert.equal(run(read('choose')),42);
assert.equal(run(read('span')),5);
assert.equal(run(main('pick<Bool>(false,true,false)')),false);
assert.equal(run(main('id<Int>(-2147483648)')),-2147483648);
assert.equal(run('program strings '+pick+'return pick<String>(false,"no","yes")'),'yes');
assert.equal(run('program input Bytes '+id+'return byte(id<Bytes>(input()),0)',Buffer.from([255])),255);
assert.equal(run('program collection N(Int,2) '+id+'return id<N>(N().push(4)).at(0)'),4);
assert.equal(run('program enum E(A:Int) '+id+'return match(id<E>(E.A(8))){A(x)->x}'),8);
assert.equal(run('program fn id(n:Int)->Int{return n} return id(3)'),3);
const lib = 'module m '+id+'export fn one()->Int{return id<Int>(1)}';
assert.equal(run('program import m.one return one()',undefined,[lib]),1);
assert.throws(() => parse('program import m.id return 0',[lib]),e => e.detail?.code === 'PrivateExport');
assert.throws(() => parse('program import m.id return 0',['module m export '+id]),
  e => e.detail?.code === 'GenericExport');
// Identical private names and concrete types must not share reversed bodies.
const left = 'module a '+pick+'export fn left()->Int{return pick<Int>(true,2,7)}';
const right = 'module b '+pick.replace('{x} else {y}','{y} else {x}')+
  'export fn right()->Int{return pick<Int>(true,2,7)}';
for (const libs of [[left,right],[right,left]]) {
  const entry = 'program import a.left import b.right return sub(right(),left())';
  assert.equal(run(entry,undefined,libs),5);
}

// Selection uses eager function arguments and a lazy body, with no new evaluator.
assert.throws(() => run(main('pick<Int>(true,1,div(1,0))')),e => e.detail?.code === 'Division');
assert.throws(() => run(main('pick<Int>(false,add(2147483647,1),div(1,0))')),
  e => e.detail?.code === 'Overflow');
assert.equal(run(main('if true { 5 } else { id<Int>(div(1,0)) }')),5);
const fuel = n => 'program '+id+'fn step(x:Int,i:Int)->Int{return x} return id<Int>(repeat('+n+',7,step))';
assert.equal(run(fuel(9995)),7);
assert.throws(() => run(fuel(9996)),e => e.detail?.code === 'Limit');
// Call, flag, repeat plus two literals, other argument and three body visits.
const selectorFuel = (flag,n) => 'program '+pick+'fn step(x:Int,i:Int)->Int{return x} '+
  'return pick<Int>('+flag+',repeat('+n+',7,step),9)';
for (const flag of [true,false]) {
  assert.equal(run(selectorFuel(flag,9991)),flag ? 7 : 9);
  assert.throws(() => run(selectorFuel(flag,9992)),e => e.detail?.code === 'Limit');
}

for (const [expr,code] of [
  ['id(1)','GenericArgument'], ['id<>(1)','GenericArity'],
  ['id<Int,Bool>(1)','GenericArity'], ['id<Missing>(1)','Type'],
  ['id<Int>(1,2)','Type'], ['pick<Int>(true,1,2,3)','Type'],
  ['id<Int>(false)','Type'], ['id<Bool>()','Type'],
  ['pick<Int>(0,1,2)','Type'], ['pick<Int>(true,1,false)','Type'],
  ['repeat(0,0,id)','GenericCallback'], ['add<Int>(1,2)','NotGeneric'],
]) reject(code,main(expr));
// Fail on the disabled type itself, not on the later value argument.
for (const name of ['Bytes','String'])
  assert.throws(() => parse(main('id<\n'+name+'\n>(1)')),
    e => e.detail?.code === 'Type' && e.detail.line === 2);
reject('Syntax','program input Bytes return byte<Int>(input(),0)');
reject('NotGeneric','program fn byte(n:Int)->Int{return n} return byte<Int>(1)');
reject('Type','program struct A(x:Int) struct B(x:Int) '+id+'return id<A>(B(1)).x');
reject('GenericCallback','program collection N(Int,1) '+pick+'return N().fold(0,pick)');
for (const [definition,code] of [
  ['fn f<Int>(x:Int)->Int{return x}','GenericParameter'],
  ['fn f<A,B>(x:A)->A{return x}','GenericArity'],
  ['fn f<T>(x:Int)->T{return x}','GenericSignature'],
  ['fn f<T>(x:T)->Int{return x}','GenericSignature'],
  ['fn f<T>(x:T)->T{return 1}','GenericBody'],
  ['fn f<T>(x:T)->T{return f<T>(x)}','GenericBody'],
  ['fn f<T>(b:Bool,x:T,y:T)->T{return if b {x} else {x}}','GenericBody'],
  ['fn f<T>(b:Bool,x:T,y:T)->T{return if x {b} else {y}}','GenericBody'],
  ['fn f<T>(x:T)->T ensures true {return x}','GenericBody'],
  ['fn f<T>(a:Bool,x:T,x:T)->T{return if a {x} else {x}}','Duplicate'],
]) reject(code,'program '+definition+' return 0');

const declarations = n => 'program '+Array.from({length:n},(_,i) => id.replace('id','id'+i)).join('')+'return 0';
assert.equal(run(declarations(16)),0);
reject('GenericLimit',declarations(17));
const instances = n => {
  const names = Array.from({length:n},(_,i) => 'Box'+i);
  return 'program '+names.map(t => 'struct '+t+'(v:Int) ').join('')+id+
    names.map(t => 'fn get'+t+'(x:'+t+')->Int{return id<'+t+'>(x).v} ').join('')+
    'return id<Box0>(Box0(7)).v';
};
assert.equal(run(instances(16)),7);
reject('InstantiationLimit',instances(17));
// The unused wrappers specialize id. The dead selector uses Box0 again,
// but contributes one distinct (template, type) pair to the same budget.
const dead = n => instances(n).replace(id,id+pick).replace('return id<Box0>(Box0(7)).v',
  'return if true { 7 } else { pick<Box0>(true,Box0(1),Box0(2)).v }');
assert.equal(run(dead(15)),7);
reject('InstantiationLimit',dead(16));
const reused = parse(main('add(id<Int>(1),id<Int>(2))'));
assert.equal(reused.root.args[0].fn,reused.root.args[1].fn);
for (const source of [main('1'),read('choose'),read('span')]) {
  for (const target of [verify,s => replay(s,[]),emitPure])
    assert.throws(() => target(source),e => e.detail?.code === 'UnsupportedGenerics');
  for (const target of [emitRust,compileWasm])
    assert.throws(() => target(source),e => e.detail?.code === 'Syntax');
}
console.log('Generic identity and selection checks passed');
