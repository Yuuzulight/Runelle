'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { parse, run } = require('./runelle/pure');
const { verify } = require('./runelle/verify');
const { replay } = require('./runelle/replay');
const { emitPure } = require('./compiler/pure');

const span = fs.readFileSync('span.runelle','utf8');
const token = fs.readFileSync('token.runelle','utf8');
assert.equal(run(span),13);
assert.equal(run(token),5);
assert.equal(run(token.replace('Token.Word(Span(8,5))','Token.End()')),0);
assert.equal(run(token.replace('Token.Word(Span(8,5))','Token.Number(12)')),2);
assert.equal(run('program enum E(A,B:Int) return match(E.A()){B(x)->div(x,0),A()->42}'),42);
assert.equal(run('program enum E(A:Int) fn f(x:Int)->Int {' +
  'return match(E.A(2)){A(y)->match(E.A(3)){A(z)->add(x,add(y,z))}}} return f(5)'),10);
assert.equal(run('program struct S(n:Int) fn step(s:S,i:Int)->S{return S(add(s.n,i))}' +
  ' return repeat(4,S(0),step).n'),6);
assert.equal(run('program fn match(x:Bool)->Bool{return x} return match(true)'),true);
function rejects(action,code) {
  assert.throws(action, error => error.detail?.code === code);
}
const invalid = [
  ['struct S(a:Int,a:Bool) return 0','Duplicate'],
  ['enum E(A,A) return 0','Duplicate'],
  ['enum E() return 0','EmptyType'],
  ['struct S(x:S) return 0','Type'],
  ['struct S(x:Int) return S(true).x','Type'],
  ['struct S(x:Int) return S(0).y','UnknownField'],
  ['struct S(x:Int) return S(1)','ScalarRoot'],
  ['struct S(x:Int) struct T(x:Int) fn f(s:S)->Int{return s.x} return f(T(1))','Type'],
  ['enum E(A:Int) return E.A()','Type'],
  ['enum E(A) return E.B()','UnknownVariant'],
  ['enum E(A,B) return match(E.A()){A()->1}','NonExhaustive'],
  ['enum E(A,B) return match(E.A()){A()->1,A()->2}','Duplicate'],
  ['enum E(A,B) return match(E.A()){A()->1,B()->false}','Type'],
  ['enum E(A,B) return match(E.A()){A()->1,C()->2}','UnknownVariant'],
  ['enum E(A,B:Int) return match(E.A()){B(x)->x,A()->x}','Unknown'],
  ['enum E(A) return match(1){A()->0}','Type'],
];
for (const [body,code] of invalid) rejects(() => parse('program ' + body),code);
rejects(() => run('program struct P(a:Int,b:Int) return P(div(1,0),add(2147483647,1)).b'),'Division');
const scalar = 'program fn f(x:Int)->Int ensures true {return x} return 0';
const evidence = verify(scalar);
for (const source of [span, token, scalar.replace('program','program enum Unused(A)')]) {
  rejects(() => verify(source),'UnsupportedData');
  rejects(() => replay(source,evidence),'UnsupportedData');
  rejects(() => emitPure(source),'UnsupportedData');
}
const identity = count => 'program struct S(n:Int) fn f(s:S,i:Int)->S{return s}' +
  ' return repeat(' + count + ',S(0),f).n';
assert.equal(run(identity(9995)),0);
rejects(() => run(identity(9996)),'Limit');
rejects(() => run('program enum E(A,B) return match(E.A()){A()->div(1,0),B()->0}'),'Division');
console.log('Data interpreter and scalar boundaries passed');
