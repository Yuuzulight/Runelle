'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { run } = require('../runelle/pure');
const { tokenize } = require('../runelle/check');
const source = fs.readFileSync(__dirname + '/lexer.runelle','utf8');
const entry = 'return pack(next(0))';
assert.ok(source.endsWith(entry + '\n') || source.endsWith(entry + '\r\n'));
function read(bytes, expression) {
  const value = run(source.replace(entry,'return pack(' + expression + ')'),bytes);
  return [Math.floor(value / 257 / 257),Math.floor(value / 257) % 257,value % 257];
}
function stream(bytes) {
  const tokens = [];
  let cursor = 0;
  for (let i = 0; i <= bytes.length; i++) {
    const token = read(bytes,'next(' + cursor + ')');
    const [kind,start,stop] = token;
    tokens.push(token);
    assert.equal(start,cursor);
    if (kind === 0) {
      assert.deepEqual(token,[0,bytes.length,bytes.length]);
      return tokens;
    }
    assert.ok(kind >= 1 && kind <= 5 && stop > start && stop <= bytes.length);
    cursor = stop;
  }
  assert.fail('missing EOF');
}
const sample = Buffer.from('_a9 42ms->x');
const expected = [[1,0,3],[3,3,4],[2,4,8],[4,8,10],[1,10,11],[0,11,11]];
assert.deepEqual(stream(sample),expected);
let expression = 'next(0)';
for (const token of expected) {
  assert.deepEqual(read(sample,expression),token);
  expression = 'advance(' + expression + ')';
}
assert.deepEqual(read(sample,expression),[0,11,11]);
assert.deepEqual(stream(Buffer.from([0,255,65,127,11])),
  [[5,0,1],[5,1,2],[1,2,3],[5,3,4],[5,4,5],[0,5,5]]);
for (const [c,k] of [['a',1],['_',1],['9',2],['\t',3]]) {
  assert.deepEqual(stream(Buffer.alloc(256,c)),[[k,0,256],[0,256,256]]);
}
assert.deepEqual(stream(Buffer.from('2'+'z'.repeat(255))),[[2,0,256],[0,256,256]]);
assert.equal(stream(Buffer.alloc(256,45)).length,257);
assert.throws(() => run(source,Buffer.alloc(257)),e => e.detail?.code === 'InputLimit');
for (const p of [-1,2]) assert.throws(() => read(Buffer.from('x'),'next('+p+')'),e => e.detail?.code === 'Bounds');

const fixtures = ['', ' \t\r\n ', 'program input Bytes\nreturn byte(input(),0)',
  'fn _id9(x:Int)->Int { return x }', '42ms3 9a_4 0B -12', 'a--->b-', '(){}.,:=<>+*/![]',
  'one\r\n\ttwo\nthree', 'A9_Zz 0123 abc123', '->->', 'x'.repeat(256)];
for (const text of fixtures) {
  const tokens = stream(Buffer.from(text));
  const actual = [];
  for (const [kind,start,end] of tokens) {
    if (kind === 0 || kind === 3) continue;
    assert.notEqual(kind,5);
    actual.push({word:text.slice(start,end),line:text.slice(0,start).split('\n').length});
  }
  assert.deepEqual(actual,tokenize(text).tokens,text);
}
console.log('Lexer checks passed, JS frontend fixtures',fixtures.length);
