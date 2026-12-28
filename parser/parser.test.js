'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { run, parse } = require('../runelle/pure');
const read = name => fs.readFileSync(__dirname + '/' + name,'utf8').replaceAll('\r\n','\n');
const source = read('parser.runelle');
const lexer = read('../lexer/lexer.runelle');
const decl = [
  'struct Node(kind:Int,start:Int,stop:Int,value:Int,left:Int,right:Int)',
  'collection Nodes(Node,3)',
  'struct Parse(phase:Int,nodes:Nodes,begin:Int,fault:Int)', '', '',
].join('\n');
assert.equal(source.slice(0,source.indexOf('fn width(')).replace(decl,''),
  lexer.slice(0,lexer.indexOf('return resume(scan(0))')));

const interpret = text => run(source,Buffer.from(text));
const successes = [
  ['program return 0',0], ['program return 007',7],
  ['program return add(999,999)',1998], [read('sample.txt'),42],
  ['\tprogram\r\nreturn 3 \n',3], ['program return add(1,2)',3],
  ['program return add ( 1 , 2 ) ',3], ['program return 1'+' '.repeat(16),1],
];
for (const [text,value] of successes) {
  assert.equal(run(text),value);
  assert.equal(interpret(text),value,text);
}
function diagnostic(text,code,start,end) {
  const value = -interpret(text);
  assert.deepEqual([Math.floor(value/257/257),Math.floor(value/257)%257,value%257],
    [code,start,end],text);
}
const failures = [
  ['',1,0,0], ['progRam return 1',1,0,7], ['program',2,7,7],
  ['program returns 1',2,8,15], ['program return ',3,15,15],
  ['program return 1ms',3,15,18], ['program return add',4,18,18],
  ['program return add()',5,19,20], ['program return add(1 2)',6,21,22],
  ['program return add(1,',7,21,21], ['program return add(1,2',8,22,22],
  ['program return 1 junk',9,17,21], ['program return add(1,2)->',9,23,25],
  ['program return 1\0',10,16,17], ['program return add ( 1 , 2 ) x',12,29,30],
];
for (const [text,code,start,end] of failures) {
  assert.throws(() => parse(text),e => Boolean(e.detail?.code));
  diagnostic(text,code,start,end);
}
// These are valid in the larger frontend.
for (const [text,code,start,end] of [
  ['program return true',3,15,19], ['program return -1',3,15,16],
  ['program return 1000',13,15,19], ['program return 1'+' '.repeat(17),11,32,33],
  [' program return add ( 1 , 2 ) ',12,29,30],
]) {
  parse(text);
  diagnostic(text,code,start,end);
}
assert.throws(() => interpret('x'.repeat(257)),e => e.detail?.code === 'InputLimit');

const entry = 'return observe(tree(),0,0)';
assert.ok(source.endsWith(entry+'\n'));
const prefix = source.slice(0,-entry.length-1);
function query(text,id,f) {
  for (const arg of [id,f])
    assert.ok(Number.isInteger(arg) && (arg|0) === arg);
  return run(prefix+'return observe(tree(),'+id+','+f+')',Buffer.from(text));
}
function ast(text,value,nodes) {
  assert.equal(run(text),value);
  assert.equal(interpret(text),value);
  assert.equal(query(text,0,1),nodes.length);
  for (const [i,expected] of nodes.entries()) {
    const actual = [1,2,3,4,5,6].map(f => query(text,i+1,f));
    assert.deepEqual(actual,expected);
  }
  assert.equal(query(text,nodes.length+1,1),-1);
}
ast('program return 1',1,[[1,15,16,1,0,0]]);
ast('program return add(1,0)',1,[
  [1,19,20,1,0,0],[1,21,22,0,0,0],[2,15,23,0,1,2],
]);
const combined = 'program return add ( 001 , 02 ) ';
assert.equal(combined.length,32);
ast(combined,3,[[1,21,24,1,0,0],[1,27,29,2,0,0],[2,15,31,0,1,2]]);
for (const [id,f] of [[-2147483648,1],[2147483647,1],[0,2],[1,0],[1,7],[1,-1]])
  assert.equal(query(combined,id,f),-1);
const sixteen = 'program return add ( 1 , 2 ) ';
const lookahead = sixteen+'9ms';
assert.equal(lookahead.length,32);
diagnostic(lookahead,12,29,32);
diagnostic(sixteen+'123',12,29,32);
diagnostic(combined+'9',11,32,33);
diagnostic('1'.repeat(256),11,32,256);
for (const bad of [lookahead,'program return add(1,2) x','program return add(1,','1'.repeat(256)]) {
  assert.equal(query(bad,1,4),interpret(bad));
  assert.equal(query(bad,0,1),interpret(bad));
}

// Each identity step costs one unit shared with the seed, including
// both scans, tree construction and the requested observation.
function charged(count,expr,text) {
  const root = 'fn identity(x:Int,i:Int)->Int { return x } return repeat(' +
    count + ',' + expr + ',identity)';
  return run(prefix+root,Buffer.from(text));
}
function boundary(expr,text,last,value) {
  assert.equal(charged(last,expr,text),value);
  assert.throws(() => charged(last+1,expr,text),e => e.detail?.code === 'Limit');
}
boundary('resume(scan(0))',sixteen,7920,21);
boundary('resume(scan(0))','',9892,0);
function astBoundary(text,expr,value,max) {
  // Narrow the interval using fuel only. No clock or throughput measurement.
  let lo = 0, hi = max;
  assert.equal(charged(lo,expr,text),value);
  assert.throws(() => charged(hi,expr,text),e => e.detail?.code === 'Limit');
  while (hi-lo > 1) {
    const mid = Math.floor((lo+hi)/2);
    try {
      assert.equal(charged(mid,expr,text),value);
      lo = mid;
    } catch (e) {
      if (e.detail?.code !== 'Limit') throw e;
      hi = mid;
    }
  }
  boundary(expr,text,lo,value);
  console.log('Last passing extra steps',text.length,expr,lo);
}
astBoundary(sixteen,'observe(tree(),0,0)',3,4949);
astBoundary(combined,'observe(tree(),3,6)',2,7920);
astBoundary('program return add(1,2)','observe(tree(),0,0)',3,6735);
astBoundary('','observe(tree(),0,0)',-257*257,9892);
astBoundary(lookahead,'observe(tree(),0,0)',interpret(lookahead),7920);
// The comma is the eighth record. A non-digit in record nine must
// be reported at its own position on page two.
diagnostic('program return add(1,xx)',7,21,23);
diagnostic('program return add(1,2) 3',9,24,25);
console.log('Runelle parser checks passed');
