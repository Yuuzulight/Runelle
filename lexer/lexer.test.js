'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { run } = require('../runelle/pure');
const { tokenize } = require('../runelle/check');
const source = fs.readFileSync(__dirname + '/lexer.runelle','utf8');
const entry = 'return resume(scan(0))';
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

// Build assertions in Runelle so every record is inspected from one scan.
function page(bytes, cursor, records, resume) {
  const conditions = [
    'eq(p.items.size(),' + records.length + ')',
    'eq(p.cursor,' + records.at(-1)[2] + ')',
    'eq(resume(p),' + resume + ')',
    ...records.map(([k,a,b],i) =>
      'eq(pack(p.items.at(' + i + ')),' + ((k*257+a)*257+b) + ')'),
  ];
  const check = conditions.reduceRight((rest,c) => 'if ' + c + ' { ' + rest + ' } else { false }','true');
  const root = 'fn inspect(p:Page)->Bool { return ' + check + ' } return inspect(scan(' + cursor + '))';
  assert.equal(run(source.replace(entry,root),bytes),true);
}
page(sample,0,expected,0);
page(Buffer.alloc(0),0,[[0,0,0]],0);
page(Buffer.from(' \t\r\n->, \n.:-!'),0,[
  [3,0,4],[4,4,6],[4,6,7],[3,7,9],[4,9,10],[4,10,11],[4,11,12],[4,12,13],[0,13,13],
],0);
page(Buffer.from([255,65,0,49]),0,[[5,0,1],[1,1,2],[5,2,3],[2,3,4],[0,4,4]],0);
page(Buffer.from('A'+'9'.repeat(255)),0,[[1,0,256],[0,256,256]],0);
page(Buffer.from('0'+'z'.repeat(255)),0,[[2,0,256],[0,256,256]],0);
for (const [n,count] of [[48,8],[49,3],[100,3],[101,1],[256,1]]) {
  const bytes = Buffer.alloc(n,33);
  const records = Array.from({length:count},(_,i)=>[4,i,i+1]);
  page(bytes,0,records,count);
  page(bytes,n-1,[[4,n-1,n],[0,n,n]],0);
  assert.equal(run(source,bytes),count);
}
const multi = Buffer.from('!!!!!!!!a_1 2ms->');
const cursor = run(source,multi);
assert.equal(cursor,8);
page(multi,cursor,[[1,8,11],[3,11,12],[2,12,15],[4,15,17],[0,17,17]],0);
assert.throws(() => run(source,Buffer.alloc(257)),e => e.detail?.code === 'InputLimit');
const dense = Buffer.alloc(256,33);
for (let i = 0; i < dense.length; i++) {
  const result = run(source.replace(entry,'return resume(scan(' + i + '))'),dense);
  assert.equal(result,i === 255 ? 0 : i+1);
}
const numeric = Buffer.from('1,2,3,4,' + '9'.repeat(40));
page(numeric,0,[[2,0,1],[4,1,2],[2,2,3],[4,3,4],[2,4,5],[4,5,6],[2,6,7],[4,7,8]],8);
page(numeric,8,[[2,8,48],[0,48,48]],0);
console.log('Runelle token page checks passed');

const mixed100 = Buffer.from('1a2b3c' + '4'.repeat(94));
page(mixed100,0,[[2,0,2],[2,2,4],[2,4,6]],6);
page(mixed100,6,[[2,6,100],[0,100,100]],0);
const numeric100 = Buffer.from('9'.repeat(49) + ',' + '7'.repeat(47) + 'abc');
page(numeric100,0,[[2,0,49],[4,49,50],[2,50,100],[0,100,100]],0);
page(Buffer.from('9'.repeat(255)+'z'),0,[[2,0,256],[0,256,256]],0);
const late = Buffer.from('9'.repeat(254)+'a1');
page(late,0,[[2,0,255]],255);
page(late,255,[[2,255,256],[0,256,256]],0);
console.log('Late numeric transition checks passed');
const farEdge = Buffer.from(' '.repeat(255)+'0');
page(farEdge,0,[[3,0,255]],255);
page(farEdge,255,[[2,255,256],[0,256,256]],0);
page(farEdge,256,[[0,256,256]],0);
