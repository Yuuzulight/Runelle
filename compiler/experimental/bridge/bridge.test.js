'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { lower,verify } = require('../../scalar');
const { run } = require('../../../runelle/pure');
const { compile } = require('../linux-x64');
const { decode } = require('./hosted');

assert.deepEqual(process.argv.slice(2),require.main === module ? [] : ['--bridge']);
const bootstrap = join(__dirname,'../../../bootstrap');
const compiler = join(bootstrap,'compiler.runelle');
const bridge = join(__dirname,'root.runelle');
const digest = b => createHash('sha256').update(b).digest('hex');

// Only the repository seed runs under Node. Treat every raw blob as data.
function seed(source) {
  const dir = fs.mkdtempSync(join(require('node:os').tmpdir(),'runelle-seed-'));
  try {
    const file = join(dir,'out.bin');
    execFileSync(process.execPath,[join(bootstrap,'seed.js'),source,file],
      { timeout:5000,maxBuffer:65536 });
    return fs.readFileSync(file);
  } finally {
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
function build(host,file) {
  const result = host(fs.readFileSync(file));
  assert.equal(result.status,0);
  return result.bytes;
}
const first = decode(seed(compiler),false);
const secondBytes = build(first,compiler);
const second = decode(secondBytes,true);
const thirdBytes = build(second,compiler);
assert.deepEqual(thirdBytes,secondBytes);
const third = decode(thirdBytes,true);
const emitter = build(third,bridge);
assert.deepEqual(build(second,bridge),emitter);
assert.deepEqual(build(first,bridge),emitter);
console.log('Hosted compiler fixed point',thirdBytes.length,digest(thirdBytes));
console.log('Hosted Runelle emitter',emitter.length,digest(emitter));
const stageThreeEmitter = decode(emitter,true);
const hosts = [decode(seed(bridge),false),stageThreeEmitter];
const roots = [];
for (const at of [0,7,11]) {
  const damaged = Buffer.from(emitter);
  damaged[at] = 0xff;
  assert.throws(() => decode(damaged,true));
}

// Serialize only the checked, closed Int subset. No constant folding.
function encode(source) {
  const ir = lower(source);
  verify(ir);
  assert.equal(ir.length,1);
  const bytes = [1];
  let nodes = 0;
  function walk([op,type,n,args],depth) {
    assert(type === 'Int' && depth <= 16 && ++nodes <= 63);
    if (op === 'const') {
      const value = Buffer.alloc(4);
      value.writeInt32LE(n);
      bytes.push(0,...value);
    } else {
      assert(['add','sub','mul'].includes(op));
      bytes.push({add:1,sub:2,mul:3}[op]);
      for (const arg of args) walk(arg,depth+1);
    }
  }
  walk(ir[0][2],1);
  assert(bytes.length <= 192);
  return Buffer.from(bytes);
}
for (const s of ['return true','return div(1,1)','fn f()->Int{return 1} return f()'])
  assert.throws(() => encode('program '+s));

// Independent prefix reader and instruction decoder. Consume both streams
// exactly, including unreachable right operands. Only record abstract events.
function validate(input,body) {
  assert(input.length <= 192 && input[0] === 1 && body.length <= 1136);
  let i = 1, pc = 0, nodes = 0;
  const events = [];
  function take(hex) {
    const end = pc+hex.length/2;
    assert.equal(body.toString('hex',pc,end),hex);
    pc = end;
  }
  function branch(hex,target) {
    take(hex);
    assert.equal(69+pc+4+body.readInt32LE(pc),target);
    pc += 4;
  }
  function expr(depth) {
    assert(depth <= 16 && ++nodes <= 63);
    take('41ffcb');
    branch('0f88',48);
    events.push('fuel');
    const tag = input[i++];
    if (tag === 0) {
      take('b8');
      const value = body.readInt32LE(pc);
      assert.equal(value,input.readInt32LE(i));
      pc += 4; i += 4;
      events.push(value);
    } else {
      assert(tag === 1 || tag === 2 || tag === 3);
      expr(depth+1); take('50');
      expr(depth+1); take('505958');
      take(tag === 1 ? '01c8' : tag === 2 ? '29c8' : '0fafc1');
      branch('0f80',28);
      events.push(tag === 1 ? 'add' : tag === 2 ? 'sub' : 'mul');
    }
  }
  take('554889e5');
  expr(1);
  take('5dc3');
  assert.equal(i,input.length);
  assert.equal(pc,body.length);
  return events;
}

function model(events,fuel) {
  const stack = [];
  for (const event of events) {
    if (event === 'fuel') {
      if (--fuel < 0) return 'Limit';
    } else if (typeof event === 'number') {
      stack.push(BigInt(event));
    } else {
      const b = stack.pop(), a = stack.pop();
      const result = event === 'add' ? a+b : event === 'sub' ? a-b : a*b;
      if (result < -2147483648n || result > 2147483647n) return 'Overflow';
      stack.push(result);
    }
  }
  assert.equal(stack.length,1);
  return Number(stack[0]);
}
function oracle(source) {
  try { return run(source); }
  catch (e) {
    if (e.detail?.code !== 'Overflow') throw e;
    return 'Overflow';
  }
}
const chain = n => 'add(1,'.repeat(n)+'1'+')'.repeat(n);
const tree = (n,op='add') => n ? op+'('+tree(n-1,op)+','+tree(n-1,op)+')' : '1';
const left = 'add(add(2147483647,1),-1)';
const right = 'add(-1,add(2147483647,1))';
const legacy = [
  ['0',0],['-2147483648',-2147483648],['2147483647',2147483647],
  ['add(-2147483648,2147483647)',-1],['add(-2147483648,-1)','Overflow'],
  ['add(add(-7,12),add(50,-13))',42],[left,'Overflow'],[right,'Overflow'],
  [chain(15),16],[tree(5),32],
];
const cases = [
  ...legacy,
  ['sub(3,7)',-4],['sub(-2147483648,-1)',-2147483647],
  ['sub(-2147483648,1)','Overflow'],['sub(2147483647,-1)','Overflow'],
  ['sub(0,-2147483648)','Overflow'],['sub(-1,2147483647)',-2147483648],
  ['mul(-2147483648,1)',-2147483648],['mul(2147483647,0)',0],
  ['mul(-2147483648,-1)','Overflow'],['mul(2147483647,2147483647)','Overflow'],
  ['mul(-46340,46340)',-2147395600],['mul(46341,46341)','Overflow'],
  ['sub(mul(6,8),add(9,-3))',42],['mul(sub(3,10),sub(-2,4))',42],
  ['mul(sub(-2147483648,1),0)','Overflow','Overflow'],
  ['mul(0,sub(-2147483648,1))','Overflow','Limit'],
  ['sub(mul(65536,65536),1)','Overflow','Overflow'],
  ['sub(1,mul(65536,65536))','Overflow','Limit'],
  [tree(5,'mul'),1],
];
for (const [expression,want,shortFuel] of cases) {
  const source = 'program return '+expression;
  const input = encode(source);
  assert.deepEqual(encode(source),input);
  assert.equal(oracle(source),want);
  const { object,type } = compile(source,'linux-x64');
  assert.equal(type,'Int');
  const text = Number(object.readBigUInt64LE(152));
  assert.equal(text,480);
  assert.equal(object.readBigUInt64LE(160),BigInt(object.length-text));
  const wrapper = '5541544883ec084989e441bb10270000e8300000004898e91e000000'+
    'b800000080e914000000b801000080e90a000000b802000080e9000000004c89e44883c408415c5dc3';
  assert.equal(object.toString('hex',text,text+69),wrapper);
  for (const host of hosts) {
    const { status,bytes } = host(input);
    assert.equal(status,0);
    const events = validate(input,bytes);
    assert.equal(model(events,10000),want);
    assert.deepEqual(bytes,object.subarray(text+69));
    assert.deepEqual(host(input).bytes,bytes);
    if (host === stageThreeEmitter) roots.push([source,want,bytes]);
    if (expression === left) assert.equal(model(events,4),'Overflow');
    if (expression === right) assert.equal(model(events,4),'Limit');
    if (shortFuel) assert.equal(model(events,4),shortFuel);
    if (expression === tree(5,'mul')) {
      assert.equal(input.length,192);
      assert.equal(bytes.length,1136);
    }
    if (expression === tree(5)) {
      assert.equal(input.length,192);
      assert.equal(bytes.length,1105);
    }
    if (expression === left || expression === 'sub(mul(6,8),add(9,-3))') {
      for (let at = 0; at < bytes.length; at++) {
        const bad = Buffer.from(bytes);
        bad[at] ^= 1;
        assert.throws(() => validate(input,bad));
      }
      assert.throws(() => validate(input,bytes.subarray(0,-1)));
      assert.throws(() => validate(input,Buffer.concat([bytes,Buffer.of(0)])));
    }
  }
}

// Pinned concatenation of all ten literal/addition roots from 09fc952.
assert.equal(digest(Buffer.concat(roots.slice(0,legacy.length).map(row => row[2]))),
  '64465edd8a036bba44fea46d8e7bbcbf30d6cf065cd523d5714194a10c8d2c7e');

const valid = encode('program return '+left);
const mixed = encode('program return sub(mul(6,8),add(9,-3))');
const invalid = [
  Buffer.of(1,4), Buffer.of(1,3,0,0,0,0,0,4),
  Buffer.concat([mixed,Buffer.of(0)]),
  ...Array.from({length:mixed.length-2},(_,n) => mixed.subarray(0,n+2)),
  Buffer.of(2,0,0,0,0,0), Buffer.of(1,2), Buffer.of(1,1,0,0,0,0,0,255),
  Buffer.concat([valid,Buffer.of(0)]), Buffer.alloc(193,1),
  Buffer.concat([encode('program return '+tree(5)),Buffer.of(0)]),
  Buffer.concat([Buffer.alloc(17,1),Buffer.alloc(17*5)]), // depth 17
  // 32 internal nodes and 31 complete leaves before the 64th node.
  Buffer.concat([Buffer.of(1,1),encode('program return '+tree(5)).subarray(1)]),
  ...Array.from({length:valid.length},(_,n) => valid.subarray(0,n)),
];
for (const input of invalid) {
  for (const host of hosts) assert.deepEqual(host(input),{status:2,bytes:Buffer.alloc(0)});
}
console.log(cases.length,'valid and',invalid.length,'invalid fixtures passed on both hosted builds');

// The optional Linux test consumes only these fixed compiler outputs after
// all hosted checks, including every malformed-input rejection, have passed.
assert.equal(roots.length,cases.length);
module.exports = roots;
