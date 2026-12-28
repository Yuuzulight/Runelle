'use strict';

const assert = require('node:assert/strict');
const { run } = require('../runelle/pure');
const { lower:reference, verify } = require('../compiler/scalar');
const { compile, adapt, prefix } = require('./bridge');
const source = 'program return add(1,0)';
const bytes = Buffer.from(source);
const expected = [[10,1,1,0,0,19,20],[10,1,0,0,0,21,22],[11,1,0,1,2,15,23]];
assert.deepEqual(compile(bytes).records,expected);
for (const text of ['program return 1','program return 007',source,
  'program return add(999,999)','program return add ( 001 , 02 ) ']) {
  const { ir } = compile(Buffer.from(text));
  // Independent oracle only. The bridge never calls reference().
  assert.deepEqual(ir,reference(text));
  verify(ir);
  const root = ir[0][2];
  const value = root[0] === 'const' ? root[2] : root[3][0][2]+root[3][1][2];
  assert.equal(value,run(text));
}
for (const [text,code,start,stop] of [
  ['',1,0,0],['program return add(1,',7,21,21],
  [source+' x',9,24,25],['program return add ( 1 , 2 ) 9ms',12,29,32],
  ['x'.repeat(256),11,32,256],
]) {
  assert.deepEqual(compile(Buffer.from(text)),{fault:-((code*257+start)*257+stop)});
}
assert.throws(() => compile(Buffer.alloc(257)),/InputLimit/);
assert.throws(() => compile(new Uint8Array(new SharedArrayBuffer(1))),/InputType/);

// Bypass tree() for structural negative tests only. All constructors below
// are fixed fixtures. User bytes never enter the compiler source.
const a = 'Node(1,19,20,1,0,0)';
const b = 'Node(1,21,22,0,0,0)';
const sum = 'Node(2,15,23,0,1,2)';
function inspect(nodes,phase=9,id=0,field=0) {
  const ns = 'Nodes()'+nodes.map(n => '.push('+n+')').join('');
  const root = 'return inspect(lower(Parse('+phase+','+ns+',0,0)),'+id+','+field+')';
  assert.ok(prefix.length+root.length <= 8192);
  return run(prefix+root,bytes);
}
assert.equal(inspect([a,b,sum]),3);
assert.equal(inspect([a,b,sum],9,3,5),2);
assert.equal(inspect([a],8),-1);
assert.equal(inspect([a],9,2,1),-1);
assert.equal(inspect([a],9,1,8),-1);
for (const nodes of [
  [],[a,b],[a,b,a],[sum],[a,b,'Node(2,15,23,0,1,3)'],
  [a,b,'Node(2,15,23,0,2,1)'],[a,b,'Node(2,15,23,0,1,1)'],
  [a,b,'Node(2,15,23,0,0,2)'],[a,b,'Node(2,15,23,0,1,4)'],
  [a,b,'Node(2,19,23,0,1,2)'],[a,b,'Node(2,15,22,0,1,2)'],
  [a,a,sum],[b,a,sum],['Node(1,-1,1,1,0,0)'],['Node(1,19,19,1,0,0)'],
  ['Node(1,19,24,1,0,0)'],['Node(1,19,20,1000,0,0)'],
  ['Node(3,19,20,1,0,0)'],['Node(1,19,20,1,1,0)'],
]) assert.equal(inspect(nodes),-1);
for (const [row,col,value] of [
  [0,0,11],[0,1,2],[0,2,-1],[1,3,1],[2,4,3],[2,3,2],
  [2,5,19],[2,6,24],[1,5,19],[0,2,1.5],
]) {
  const copy = expected.map(r => r.slice());
  copy[row][col] = value;
  assert.throws(() => adapt(copy,bytes.length),/Invalid lowering/);
}
const bad = reference(source);
bad[0][2][3][0][1] = 'Bool';
assert.throws(() => verify(bad),/Invalid scalar IR/);
const query = prefix+'return inspect(lower(tree()),3,7)';
assert.ok(query.length <= 8192);
assert.equal(run(query.padEnd(8192),bytes),23);
assert.throws(() => run(query.padEnd(8193),bytes),e => e.detail?.code === 'Source');
function boundary(text,id,f,last,value) {
  const execute = n => run(prefix+'fn keep(x:Int,i:Int)->Int{return x}return repeat('+
    n+',inspect(lower(tree()),'+id+','+f+'),keep)',Buffer.from(text));
  assert.equal(execute(last),value);
  assert.throws(() => execute(last+1),e => e.detail?.code === 'Limit');
}
boundary('program return 1',1,3,8170,1);
boundary('program return add ( 001 , 02 ) ',3,7,4289,31);
boundary('program return add ( 1 , 2 ) 9ms',0,0,4308,-800073);
for (const rows of [[],expected.slice(0,2),[[]],[expected[0].slice(1)]])
  assert.throws(() => adapt(rows,bytes.length),/Invalid lowering/);
for (const size of [22,33,-1,23.5])
  assert.throws(() => adapt(expected,size),/Invalid lowering/);
console.log('Runelle lowering checks passed, query characters',query.length);
