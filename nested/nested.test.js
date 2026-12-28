'use strict';
const assert = require('node:assert/strict');
const { runResult, run } = require('../runelle/pure');
const result = require('../runelle/result');
const { lower, verify } = require('../compiler/scalar');
const flat = require('../lowering/single');
const { compile, adapt, prefix, source } = require('./bridge');

assert.equal(source.length,7548);
function once(text) {
  const original = result.detach;
  let calls = 0;
  result.detach = (data,type,produce) => {
    assert.equal(type,'Output');
    return original(data,type,() => { calls++; return produce(); });
  };
  try { return compile(Buffer.from(text)); }
  finally { result.detach = original; assert.equal(calls,1); }
}
for (const text of ['program return 0','program return 007','program return add(1,0)',
  'program return add ( 001 , 02 ) ','program return add(999,999)',
  '', 'program return 1ms','program return add(1,','program return add(1,2) x'])
  assert.deepEqual(once(text),flat.compile(Buffer.from(text)),text);

const left = 'program return add(add(1,2),3)';
const right = 'program return add(1,add(2,3))';
const combined = 'program return add(add(01,2), 3)';
const lit = (v,p,w=1) => [10,1,v,0,0,p,p+w];
const sum = (l,r,a,b) => [11,1,0,l,r,a,b];
const leftRows = [lit(1,23),lit(2,25),sum(1,2,19,27),lit(3,28),sum(3,4,15,30)];
const rightRows = [lit(1,19),lit(2,25),lit(3,27),sum(2,3,21,29),sum(1,4,15,30)];
assert.equal(combined.length,32);
// Test-only evaluator for the permitted verified IR operations.
function value([op,type,imm,args]) {
  assert.equal(type,'Int');
  if (op === 'const') return imm;
  if (op === 'sub') return value(args[0])-value(args[1]);
  assert.equal(op,'add');
  return value(args[0])+value(args[1]);
}
for (const [text,expected,rows] of [
  [left,6,leftRows], [right,6,rightRows],
  [combined,6,[lit(1,23,2),lit(2,26),sum(1,2,19,28),lit(3,30),sum(3,4,15,32)]],
  ['program return add(9,add(999,8))',1016],
]) {
  const { records, ir } = once(text);
  if (rows) assert.deepEqual(records,rows);
  assert.deepEqual(ir,lower(text));
  verify(ir);
  assert.equal(value(ir[0][2]),expected);
  assert.equal(run(text),expected);
  assert.equal(runResult(prefix+'return tree()',Buffer.from(text),'Parse').nodes.length,5);
}
for (const [text,code,start,stop] of [
  ['program return add(add(add',14,23,26],
  ['program return add(add(1,2),add',14,28,31],
  ['program return add(add(,2),3)',5,23,24],
  ['program return add(1,add(2,))',7,27,28],
  ['program return add(add(1 2),3)',6,25,26],
  ['program return add(1,add(2,3)',8,29,29],
  ['program return add(add(1,2),',7,28,28],
  [left+'x',9,30,31], [left+' x',12,31,32],
  [combined+' ',11,32,33], ['x'.repeat(256),11,32,256],
]) assert.deepEqual(once(text),{fault:-((code*257+start)*257+stop)},text);
assert.throws(() => compile(Buffer.alloc(257)),e => e.detail?.code === 'InputLimit');

// Direct malformed constructor fixtures exercise Runelle independently
// of the adapter. No supplied program text enters these declarations.
function injected(rows) {
  const nodes = rows.map(([op,,v,l,r,a,b]) =>
    '.push(Node(' + [op-9,a,b,v,l,r].join(',') + '))').join('');
  const root = 'return lower(Parse(9,Nodes()'+nodes+',15,0))';
  assert.ok(prefix.length+root.length <= 8192);
  return runResult(prefix+root,Buffer.from(left),'Output');
}
assert.equal(injected(leftRows).code.length,5);
for (const [rows,i,j,v] of [
  [leftRows,2,4,3],[leftRows,2,3,4],[leftRows,4,3,1],[leftRows,4,4,3],
  [rightRows,3,3,1],[rightRows,4,3,2],[rightRows,4,4,5],[rightRows,4,4,-1],
  [leftRows,2,6,29],[rightRows,3,5,19],[leftRows,1,5,23],[leftRows,0,3,1],
]) {
  const bad = rows.map(r => r.slice());
  bad[i][j] = v;
  assert.throws(() => adapt(bad,30),/Invalid lowering/);
  const output = injected(bad);
  assert.equal(output.fault,-1);
  assert.equal(output.code.length,0);
}
// Expected trees are independent of both lowerers. Distinguish association
// and order even when the operations share an arithmetic identity.
const integer = n => ['const','Int',n,[]];
const plus = (a,b) => ['add','Int',null,[a,b]];
const minus = (a,b) => ['sub','Int',null,[a,b]];
const difference = (l,r,a,b) => [12,1,0,l,r,a,b];
const mixLeft = 'program return sub(add(1,2),9)';
const mixRight = 'program return sub(1,add(2,9))';
const subLeft = 'program return sub(sub(1,2),9)';
const subRight = 'program return sub(1,sub(2,9))';
const mixLimit = 'program return add(01, sub(2,9))';
const one = integer(1), two = integer(2), nine = integer(9);
const ml = [lit(1,23),lit(2,25),sum(1,2,19,27),lit(9,28),difference(3,4,15,30)];
const mr = [lit(1,19),lit(2,25),lit(9,27),sum(2,3,21,29),difference(1,4,15,30)];
assert.equal(mixLimit.length,32);
for (const [text,body,expected,rows] of [
  ['program return sub(1,9)',minus(one,nine),-8,
    [lit(1,19),lit(9,21),difference(1,2,15,23)]],
  [mixLeft,minus(plus(one,two),nine),-6,ml],
  [mixRight,minus(one,plus(two,nine)),-10,mr],
  [subLeft,minus(minus(one,two),nine),-10,[
    [10,1,1,0,0,23,24],[10,1,2,0,0,25,26],[12,1,0,1,2,19,27],
    [10,1,9,0,0,28,29],[12,1,0,3,4,15,30],
  ]],
  [subRight,minus(one,minus(two,nine)),8,[
    [10,1,1,0,0,19,20],[10,1,2,0,0,25,26],[10,1,9,0,0,27,28],
    [12,1,0,2,3,21,29],[12,1,0,1,4,15,30],
  ]],
  ['program return add(sub(1,2),9)',plus(minus(one,two),nine),8],
  [mixLimit,plus(one,minus(two,nine)),-6,
    [lit(1,19,2),lit(2,27),lit(9,29),difference(2,3,23,31),sum(1,4,15,32)]],
]) {
  const { records, ir } = once(text);
  if (rows) assert.deepEqual(records,rows);
  assert.deepEqual(ir,[[[],'Int',body]]);
  assert.deepEqual(ir,lower(text));
  verify(ir);
  assert.equal(value(ir[0][2]),expected);
  assert.equal(run(text),expected);
}
for (const [text,code,a,b] of [
  ['program return SUB(1,2)',3,15,18],['program return suu(1,2)',3,15,18],
  ['program return subx(1,2)',3,15,19],['program return sub(neg,1)',5,19,22],
  ['program return add(1,sb(2,3))',7,21,23],
  ['program return sub(add(sub',14,23,26],
  ['program return add(sub(1,2),sub',14,28,31],
  ['program return sub(1,sub(2,9)',8,29,29],
  [mixRight+' x',12,31,32],[mixLimit+' ',11,32,33],
]) assert.deepEqual(once(text),{fault:-((code*257+a)*257+b)},text);
for (const [rows,i,j,v] of [
  [ml,4,3,1],[ml,4,4,5],[mr,4,3,4],[mr,4,4,2],
  [mr,4,2,1],[ml,4,0,13],[ml,4,5,19],[mr,4,6,28],
]) {
  const bad = rows.map(row => row.slice());
  bad[i][j] = v;
  assert.throws(() => adapt(bad,30),/Invalid lowering/);
  const out = injected(bad);
  assert.equal(out.fault,-1);
  assert.equal(out.code.length,0);
}
const input = Buffer.from(combined);
assert.equal(runResult(source.padEnd(8192),input,'Output').code.length,5);
assert.throws(() => runResult(source.padEnd(8193),input,'Output'),e => e.detail?.code === 'Source');
// Exact extra identity steps for this linked compiler and the first Limit.
for (const [text,last,first,fault] of [
  [left,4362,4363,0],[right,4358,4359,0],[combined,3943,3944,0],
  [mixLeft,4337,4338,0],[mixRight,4333,4334,0],[mixLimit,3914,3915,0],
  [subLeft,4308,4309,0],[subRight,4308,4309,0],
  ['program return add(add(add',6966,6967,-930623],
  ['program return sub(add(sub',6920,6921,-930623],
]) {
  assert.equal(first,last+1);
  const charged = n => runResult(prefix+
    'fn keep(o:Output,i:Int)->Output{return o}return repeat('+n+',lower(tree()),keep)',
    Buffer.from(text),'Output');
  const output = charged(last);
  assert.equal(output.fault,fault);
  assert.equal(output.code.length,fault ? 0 : 5);
  assert.throws(() => charged(first),e => e.detail?.code === 'Limit');
}
console.log('Nested lowering checks passed',source.length);
