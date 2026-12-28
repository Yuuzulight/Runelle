'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { run, parse, MAX_BYTES } = require('./runelle/pure');
const { verify } = require('./runelle/verify');
const { replay } = require('./runelle/replay');
const { emitPure } = require('./compiler/pure');
const scanner = fs.readFileSync('scan.runelle','utf8');
const scan = b => run(scanner, Buffer.from(b));
const program = expr => 'program input Bytes return ' + expr;
const length = program('length(input())');
const empty = new Uint8Array();
function rejects(action, code) {
  assert.throws(action, e => e.detail?.code === code);
}
assert.equal(MAX_BYTES,256);
assert.equal(scan(''),0);
assert.equal(scan('12345+6'),5);
assert.equal(scan('09:7'),2);
assert.equal(scan('/0'),-1);
assert.equal(scan([255]),-1);
assert.equal(scan('9'.repeat(256)),256);
assert.equal(run(length,empty),0);
assert.equal(run(length,new Uint8Array(256)),256);
assert.equal(run(program('byte(input(),1)'),Buffer.from([0,1,255]).subarray(1)),255);
assert.equal(run(program('byte(input(),0)'),Buffer.from([0])),0);
assert.equal(run(program('if false { byte(input(),0) } else { 42 }'),empty),42);
assert.equal(run('program input Bytes fn last(b:Bytes)->Int{return byte(b,sub(length(b),1))} return last(input())',Buffer.from('Az')),122);
assert.equal(run('program fn byte(input:Int)->Int{return input} return byte(3)'),3);
rejects(() => run(length),'MissingInput');
rejects(() => run(length,'abc'),'InputType');
rejects(() => run(length,new Uint8Array(new SharedArrayBuffer(1))),'InputType');
rejects(() => run(length,new Uint8Array(257)),'InputLimit');
rejects(() => run('program return 0',empty),'UnexpectedInput');
for (const i of [-1,1,2147483647])
  rejects(() => run(program('byte(input(),'+i+')'),Buffer.from('x')),'Bounds');
rejects(() => run(program('byte(input(),0)'),empty),'Bounds');
rejects(() => run(program('byte(input(),div(1,0))'),empty),'Division');
for (const expr of ['input(1)','length(1)','byte(input(),true)','byte(input())'])
  rejects(() => parse(program(expr)),'Type');
rejects(() => parse(program('input()')),'ScalarRoot');
const fuel = n => 'program input Bytes fn f(x:Int,i:Int)->Int{return x} return repeat(' +
  n + ',length(input()),f)';
assert.equal(run(fuel(9996),empty),0);
rejects(() => run(fuel(9997),empty),'Limit');
const scalar = 'program fn f(x:Int)->Int ensures true {return x} return 0';
const evidence = verify(scalar);
for (const source of [scanner,length,scalar.replace('program','program input Bytes')]) {
  rejects(() => verify(source),'UnsupportedBytes');
  rejects(() => replay(source,evidence),'UnsupportedBytes');
  rejects(() => emitPure(source),'UnsupportedBytes');
}
console.log('Bytes checks passed');
