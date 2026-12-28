'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { run, parse } = require('../runelle/pure');
const read = name => fs.readFileSync(__dirname + '/' + name,'utf8').replaceAll('\r\n','\n');
const source = read('parser.runelle');
const lexer = read('../lexer/lexer.runelle');
const decl = 'struct Parse(phase:Int,a:Int,b:Int,fault:Int)\n\n';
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

// The extra repeat shares fuel with its seed expression. A step
// returning its parameter consumes one expression per iteration.
function charged(count,expr,text) {
  const prefix = source.slice(0,source.indexOf('return if lt(length(input()),33)'));
  const root = 'fn identity(x:Int,i:Int)->Int { return x } return repeat(' +
    count + ',' + expr + ',identity)';
  return run(prefix+root,Buffer.from(text));
}
const full = source.slice(source.indexOf('return if lt(length(input()),33)') + 'return '.length);
function boundary(expr,text,last,value) {
  assert.equal(charged(last,expr,text),value);
  assert.throws(() => charged(last+1,expr,text),e => e.detail?.code === 'Limit');
}
const sixteen = 'program return add ( 1 , 2 ) ';
boundary('resume(scan(0))',sixteen,7920,21);
boundary('parsePage(scan(0))',sixteen,4954,3);
boundary(full,sixteen,4949,3);
boundary(full,'program return add(1,2)',6735,3);
boundary('resume(scan(0))','',9892,0);
boundary('parsePage(scan(0))','',9806,-257*257);
// The comma is the eighth record. A non-digit in record nine must
// be reported at its own position on page two.
diagnostic('program return add(1,xx)',7,21,23);
diagnostic('program return add(1,2) 3',9,24,25);
console.log('Runelle parser checks passed');
