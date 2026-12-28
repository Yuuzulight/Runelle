'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { parse, run } = require('./runelle/pure');
const { verify } = require('./runelle/verify');
const { replay } = require('./runelle/replay');
const { emitPure } = require('./compiler/pure');
const { emitRust } = require('./compiler/aot');
const { compileWasm } = require('./compiler/wasm');
const example = fs.readFileSync('examples/constants/offset.runelle','utf8');
function reject(code,source,line) {
  assert.throws(() => parse(source), e => e.detail?.code === code &&
    (line === undefined || e.detail.line === line));
}
const program = body => 'program const n:Int = ' + body + '; return n';
assert.equal(run(example),96);
assert.equal(run(program('div(-7,2)')),-3);
assert.equal(run(program('if true { -2147483648 } else { div(1,0) }')),-2147483648);
assert.equal(run('program const ok:Bool = not(lt(2,1)); return ok'),true);
assert.equal(run('program const a:Int=add(b,b); const b:Int=add(c,c); const c:Int=3; return a'),12);
assert.deepEqual(parse(program('add(1,2)')).root,{kind:'const',type:'Int',height:1,value:3});
assert.equal(run('program fn const(x:Int)->Int{return x} return const(9)'),9);
reject('ConstantCycle',program('n'),1);
reject('ConstantCycle','program\nconst a:Int=b;\nconst b:Int=if true { 1 } else { a };\nreturn 0',3);
reject('ConstantType',program('true'),1);
reject('ConstantType','program const x:Bytes=0; return 0');
reject('Type',program('if true { 1 } else { false }'));
reject('Type',program('add(1,true)'));
reject('Unknown',program('absent'));
reject('Duplicate','program const n:Int=1; const n:Bool=true; return 0');
reject('Duplicate','program const n:Int=1; fn n()->Int{return 2} return 0');
reject('Duplicate','program const n:Int=1; fn f(n:Int)->Int{return n} return 0');
reject('Duplicate','program const n:Int=1; struct n(x:Int) return 0');
reject('Duplicate','program const n:Int=1; enum E(A:Int) return match(E.A(2)){A(n)->n}');
reject('ConstantOverflow',program('add(2147483647,1)'),1);
reject('ConstantOverflow',program('div(-2147483648,-1)'));
reject('ConstantDivision','program\nconst unused:Int=div(0,0);\nreturn 1',2);
reject('ConstantDivision',program('add(div(1,0),add(2147483647,1))'));
reject('ConstantEffect','program input Bytes const n:Int=if false { length(input()) } else { 0 }; return n');
reject('ConstantEffect',program('repeat(0,1,f)'));
reject('ConstantEffect',program('read()'));
reject('Syntax','program const n:Int=1 return n');
const lib = 'module a const scale:Int=3; export fn f(x:Int)->Int{return mul(x,scale)}';
assert.throws(() => parse('program import a.f const f:Int=2; return 0',[lib]),
  e => e.detail?.code === 'Duplicate');
assert.equal(run('program import a.f const scale:Int=2; return f(scale)',undefined,[lib]),6);
assert.throws(() => parse('program import a.f const x:Int=f(1); return x',[lib]),
  e => e.detail?.code === 'ConstantEffect');
const many = (count,depth) => 'program ' + Array.from({length:count},(_,i) =>
  'const c'+i+':Bool='+'not('.repeat(depth)+'true'+')'.repeat(depth)+';').join(' ');
assert.equal(run(many(32,0)+' return c31'),true);
reject('ConstantLimit',many(33,0)+' return true');
// Eight initializers of 32 nodes each. The ninth adds exactly one node.
assert.equal(run(many(8,31)+' return c7'),false);
reject('Limit',many(1,32)+' return c0');
reject('ConstantLimit',many(8,31)+' const extra:Int=1; return 0');
const fuel = n => 'program const seed:Int=mul(6,7); fn id(a:Int,i:Int)->Int{return a}' +
  ' return repeat('+n+',seed,id)';
assert.equal(run(fuel(9997)),42);
assert.throws(() => run(fuel(9998)),e => e.detail?.code === 'Limit');
for (const source of [example,'program const unused:Int=0; fn f()->Int ensures true {return 1} return f()']) {
  for (const target of [verify,s => replay(s,[]),emitPure])
    assert.throws(() => target(source),e => e.detail?.code === 'UnsupportedConstants');
  for (const target of [emitRust,compileWasm])
    assert.throws(() => target(source),e => e.detail?.code === 'Syntax');
}
console.log('Scalar constant checks passed');
