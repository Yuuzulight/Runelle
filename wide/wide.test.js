'use strict';

const assert = require('node:assert/strict');
const { run, runResult, parse } = require('../runelle/pure');
const detached = require('../runelle/result');
const { lower, verify } = require('../compiler/scalar');
const legacy = require('../int32/bridge');
const { compile, adapt, prefix, source } = require('./bridge');
const min = -2147483648, max = 2147483647;
const int = v => ['const','Int',v,[]];
const node = (op,a,b) => [op,'Int',null,[a,b]];
const lit = (v,a,b) => [10,1,v,0,0,a,b];
const raw = text => Buffer.from(text);
const packed = (code,a,b) => -((code*257+a)*257+b);
const reject = (fn,code) => assert.throws(fn,e => e.detail?.code === code);

function once(text) {
  const original = detached.detach;
  let calls = 0, output;
  detached.detach = (defs,type,produce) => {
    assert.equal(type,'Output');
    output = original(defs,type,() => { calls++; return produce(); });
    return output;
  };
  try {
    const got = compile(raw(text));
    assert.equal(calls,1);
    if (got.fault < 0) {
      assert.deepEqual(got,{fault:output.fault});
      assert.equal(output.code.length,0);
    }
    return got;
  } finally { detached.detach = original; }
}

// Explicit operands, offsets and outcomes independent of either frontend.
const cases = [
  ['sub(-2147483648,1)','sub',min,1,30,33,'Overflow'],
  ['sub(2147483647,-1)','sub',max,-1,29,33,'Overflow'],
  ['add(-2147483648,-1)','add',min,-1,30,34,'Overflow'],
  ['sub(-2147483647,1)','sub',min+1,1,30,33,min],
  ['sub(2147483646,-1)','sub',max-1,-1,29,33,max],
  ['add(-2147483647,-1)','add',min+1,-1,30,34,min],
  ['sub(-2147483648,0)','sub',min,0,30,33,min],
  ['sub(0,-2147483648)','sub',0,min,20,33,'Overflow'],
  ['add(2147483647,-2147483648)','add',max,min,29,42,-1],
  ['add(-2147483648,2147483647)','add',min,max,30,42,-1],
  ['sub(-2147483648,2147483647)','sub',min,max,30,42,'Overflow'],
  ['sub(2147483647,-2147483648)','sub',max,min,29,42,'Overflow'],
  ['sub(-2147483648,-2147483648)','sub',min,min,30,43,0],
  ['add(-2147483648,-2147483648)','add',min,min,30,43,'Overflow'],
];
for (const [expr,op,a,b,comma,end,expected] of cases) {
  const text = 'program return '+expr;
  assert.equal(raw(text).length,end);
  const got = once(text);
  assert.deepEqual(got.records,[
    lit(a,19,comma),lit(b,comma+1,end-1),[op==='add'?11:12,1,0,1,2,15,end],
  ]);
  assert.deepEqual(got.ir,[[[],'Int',node(op,int(a),int(b))]]);
  verify(got.ir);
  assert.deepEqual(got.ir,lower(text));
  const [x,y] = got.ir[0][2][3].map(n => BigInt(n[2]));
  const value = op === 'add' ? x+y : x-y;
  assert.equal(value < BigInt(min) || value > BigInt(max) ? 'Overflow' : Number(value),expected);
  if (expected === 'Overflow') reject(() => run(text),'Overflow');
  else assert.equal(run(text),expected);
  assert.deepEqual(legacy.compile(raw(text)),{fault:packed(11,32,end)});
}

const edge = 'program return sub(-2147483648,-2147483648)';
const shifted = ' '.repeat(13)+'program return add(1,sub(2,3))';
assert.equal(shifted.length,43);
const moved = once(shifted);
assert.deepEqual(moved.records,[lit(1,32,33),lit(2,38,39),lit(3,40,41),
  [12,1,0,2,3,34,42],[11,1,0,1,4,28,43]]);
assert.deepEqual(moved.ir,[[[],'Int',node('add',int(1),node('sub',int(2),int(3)))]]);
assert.equal(run(shifted),0);
const sixteen = 'program return add ( 1 , 2 ) ';
for (const text of [sixteen,'program return-2147483648','program return add( - 1,2)',
  'program return add(2147483647,1)','program return sub(1,sub(2,3))',
  'program return 1ms2','program return 1->','program return add(add(add'])
  assert.deepEqual(once(text),legacy.compile(raw(text)),text);

for (const [text,code,a,b] of [
  [edge+' ',11,43,44],['x'.repeat(256),11,43,256],[sixteen+'123ms',12,29,34],
  ['program return sub(-2147483649,1)',13,19,30],
  ['program return sub(2147483647,-2147483649)',13,30,41],
  ['program return add(-2147483648,2147483648)',13,31,41],
  ['program return add(-2147483648,- 1ms)',7,33,36],
  ['program return sub(2147483647,--1)',7,31,32],
  ['program return sub(-2147483648,1',8,32,32],
  ['program return sub(-2147483648,1)->',9,33,35],
  ['program return sub(-2147483648,1)\0',10,33,34],
]) {
  assert.deepEqual(once(text),{fault:packed(code,a,b)},text);
  if (code === 13) reject(() => parse(text),'Range');
}
reject(() => compile(Buffer.alloc(257)),'InputLimit');
assert.throws(() => adapt(moved.records,44),/Invalid lowering/);
assert.throws(() => legacy.adapt(moved.records,43),/Invalid lowering/);
assert.ok(source.length <= 8192);
assert.equal(runResult(source.padEnd(8192),raw(edge),'Output').code.length,3);
reject(() => runResult(source.padEnd(8193),raw(edge),'Output'),'Source');

for (const text of [edge,shifted,sixteen+'123ms','program return sub(2147483647,-1)']) {
  const charged = n => runResult(prefix+
    'fn keep(o:Output,i:Int)->Output{return o}return repeat('+n+',lower(tree()),keep)',
    raw(text),'Output');
  let last = 0, first = 10000;
  while (first-last > 1) {
    const n = Math.floor((last+first)/2);
    try { charged(n); last = n; }
    catch (e) { if (e.detail?.code !== 'Limit') throw e; first = n; }
  }
  assert.deepEqual(charged(last),runResult(source,raw(text),'Output'));
  reject(() => charged(first),'Limit');
  console.log('Last extra step and first Limit',text,last,first);
}
console.log('Wide Int32 fixtures passed',source.length);
