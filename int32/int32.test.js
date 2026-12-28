'use strict';

const assert = require('node:assert/strict');
const { run, runResult, parse } = require('../runelle/pure');
const result = require('../runelle/result');
const { lower, verify } = require('../compiler/scalar');
const old = require('../nested/bridge');
const { compile, adapt, source, prefix } = require('./bridge');
const min = -2147483648, max = 2147483647;
const lit = (v,a,b) => [10,1,v,0,0,a,b];
const op = (code,a,b) => [code,1,0,1,2,a,b];
const int = v => ['const','Int',v,[]];
const call = (name,l,r) => [name,'Int',null,[int(l),int(r)]];
const program = expr => 'program return '+expr;
const fault = (fn,code) => assert.throws(fn,e => e.detail?.code === code);
function once(text) {
  const detach = result.detach;
  let count = 0, output;
  result.detach = (defs,type,produce) => {
    assert.equal(type,'Output');
    output = detach(defs,type,() => { count++; return produce(); });
    return output;
  };
  try {
    const actual = compile(Buffer.from(text));
    assert.equal(count,1);
    if (actual.fault < 0) {
      assert.equal(output.code.length,0);
      assert.deepEqual(actual,{fault:output.fault});
    }
    return actual;
  } finally { result.detach = detach; }
}

for (const [expr,value] of [
  ['2147483647',max],['-2147483648',min],['- 2147483648',min],
  ['-\n\t0002147483648',min],['-0',0],['- 000',0],['1000',1000],
  ['00000002147483647',max],['00000000000000000',0],
]) {
  const text = program(expr);
  const got = once(text);
  assert.deepEqual(got.records,[lit(value,15,text.length)]);
  assert.deepEqual(got.ir,[[[],'Int',int(value)]]);
  assert.deepEqual(got.ir,lower(text));
  assert.equal(run(text),value);
}

const compact = 'program return-2147483648';
assert.equal(Buffer.byteLength('program return'),14);
assert.deepEqual(once(compact),{records:[lit(min,14,25)],ir:[[[],'Int',int(min)]]});
assert.equal(run(compact),min);

// The minus ends page one. Whitespace and digits are on page two.
const split = 'program return add( - 1,2)';
const firstPage = runResult(prefix+'return scan(0)',Buffer.from(split),'Page');
assert.equal(firstPage.items.length,8);
assert.equal(firstPage.cursor,21);
assert.deepEqual({...firstPage.items[7]},{kind:4,start:20,stop:21});
const secondPage = runResult(prefix+'return scan(21)',Buffer.from(split),'Page');
assert.deepEqual(secondPage.items.slice(0,2).map(t => [t.kind,t.start,t.stop]),
  [[3,21,22],[2,22,23]]);
const signed = once(split);
assert.deepEqual(signed.records,[
  [10,1,-1,0,0,20,23],[10,1,2,0,0,24,25],[11,1,0,1,2,15,26],
]);
assert.deepEqual(signed.ir,[[[],'Int',call('add',-1,2)]]);
assert.deepEqual(signed.ir,lower(split));
verify(signed.ir);
assert.equal(run(split),1);

for (const [expr,body,rows,value] of [
  ['sub( -2,1)',call('sub',-2,1),[lit(-2,20,22),lit(1,23,24),op(12,15,25)],-3],
  ['sub(1,-2)',call('sub',1,-2),[lit(1,19,20),lit(-2,21,23),op(12,15,24)],3],
  ['sub(0,2147483647)',call('sub',0,max),[lit(0,19,20),lit(max,21,31),op(12,15,32)],-max],
  ['add(2147483647,0)',call('add',max,0),[lit(max,19,29),lit(0,30,31),op(11,15,32)],max],
  ['add(2147483647,1)',call('add',max,1),[lit(max,19,29),lit(1,30,31),op(11,15,32)],'Overflow'],
  ['add(1,2147483647)',call('add',1,max),[lit(1,19,20),lit(max,21,31),op(11,15,32)],'Overflow'],
]) {
  const text = program(expr);
  const got = once(text);
  assert.deepEqual(got.records,rows);
  assert.deepEqual(got.ir,[[[],'Int',body]]);
  assert.deepEqual(got.ir,lower(text));
  verify(got.ir);
  const [name,,,args] = got.ir[0][2];
  const [a,b] = args.map(node => BigInt(node[2]));
  const exact = name === 'add' ? a+b : a-b;
  assert.equal(exact < BigInt(min) || exact > BigInt(max) ? 'Overflow' : Number(exact),value);
  if (value === 'Overflow') {
    assert.equal(Buffer.byteLength(text),32);
    assert.equal(exact,2147483648n);
    fault(() => run(text),'Overflow');
  }
  else assert.equal(run(text),value);
}
const nested = program('add(-1,sub(2,3))');
assert.deepEqual(once(nested).ir,[[[],'Int',['add','Int',null,[int(-1),call('sub',2,3)]]]]);
assert.equal(run(nested),-2);

for (const [expr,code,a,b] of [
  ['2147483648',13,15,25],['-2147483649',13,15,26],['- 2147483649',13,15,27],
  ['99999999999999999',13,15,32],['21474836480',13,15,26],
  ['add(2147483648,1)',13,19,29],['add(1,2147483648)',13,21,31],
  ['-',3,16,16],['--1',3,16,17],['+1',3,15,16],['-1ms',3,16,19],
  ['-add(1,2)',3,16,19],['sub(1,-)',7,22,23],['1 2',9,17,18],
  ['sub(0,-2147483648)',11,32,33],['add(-2147483648,1)',11,32,33],
]) {
  const text = program(expr);
  assert.deepEqual(once(text),{fault:-((code*257+a)*257+b)},expr);
  if (code === 13) fault(() => parse(text),'Range');
}
// The larger interpreter can execute these. The bounded frontend must
// stop before emitting any rows, even if the arithmetic would overflow.
for (const [expr,size] of [
  ['sub(0,-2147483648)',33],['sub(2147483647,-1)',33],
  ['add(-2147483648,-1)',34],['sub(-2147483648,1)',33],
]) {
  const text = program(expr);
  assert.equal(Buffer.byteLength(text),size);
  assert.deepEqual(once(text),{fault:-((11*257+32)*257+size)});
  fault(() => run(text),'Overflow');
}
for (const expr of ['1','add(1,2)','sub(1,sub(2,3))','add(add(1,2),3)','add(1,','sub(sub(sub'])
  assert.deepEqual(once(program(expr)),old.compile(Buffer.from(program(expr))));
for (const row of [lit(min-1,15,26),lit(max+1,15,25),lit(min,15,25),lit(max,15,24)])
  assert.throws(() => adapt([row],26),/Invalid lowering/);
assert.throws(() => old.adapt([lit(max,15,25)],25),/Invalid lowering/);
const bytes = Buffer.from(program('add(2147483647,1)'));
assert.equal(source.length,7654);
assert.equal(runResult(source.padEnd(8192),bytes,'Output').code.length,3);
fault(() => runResult(source.padEnd(8193),bytes,'Output'),'Source');
for (const [expr,last,first] of [
  ['-2147483648',7264,7265],['2147483647',7454,7455],
  ['-2147483649',7418,7419],['2147483648',7601,7602],
  ['add(2147483647,1)',5405,5406],['add(1,2147483647)',5405,5406],
  ['add(-1,sub(2,3))',3959,3960],
]) {
  assert.equal(first,last+1);
  const input = Buffer.from(program(expr));
  const charged = n => runResult(prefix+
    'fn keep(o:Output,i:Int)->Output{return o}return repeat('+n+',lower(tree()),keep)',
    input,'Output');
  assert.deepEqual(charged(last),runResult(source,input,'Output'));
  fault(() => charged(first),'Limit');
  console.log('Last extra step and first Limit',expr,last,first);
}
console.log('Int32 fixtures passed',source.length);
