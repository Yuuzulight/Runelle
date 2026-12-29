'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {createHash} = require('node:crypto');
const {decode} = require('./hosted');
const hash = b => createHash('sha256').update(b).digest('hex');

// Fixed layout. Target after both arms is the end of the data fragment.
function branch(loop,n) {
  const data = Buffer.from('b80000000085c00f8400000000e900000000','hex');
  data.writeInt32LE(n,1);
  data.writeInt32LE(data.length-13,9);
  data.writeInt32LE(loop ? -data.length : 0,14);
  return data;
}

// Independent positions from the literal fixture spelling. At the first
// two pushes the scanner still owns the keyword and its lookahead.
function reference(text,base) {
  const m = /^\s*(while|if)\s+(-?\d+)\s*\{\s*\}\s*(else\s*\{\s*\}\s*)?\}$/.exec(text);
  assert(m);
  const loop = m[1] === 'while', kind = loop ? 24389253 : 550;
  assert.equal(!loop,!!m[3]);
  assert(base <= 125);
  const start = text.indexOf(m[1])+m[1].length;
  const first = text.indexOf('{')+1;
  const after = loop ? text.length : text.indexOf('else')+4;
  const trace = [];
  function event(depth,value,pc,tok,pos) {
    trace.push(base+depth,value,pc,tok,text.charCodeAt(pos) || -1,pos+1);
  }
  event(1,0,0,kind,start);
  event(2,kind,0,kind,start);
  event(3,9,9,123,first);
  for (const [depth,value] of [[2,9],[1,kind],[0,0]])
    event(depth,value,18,loop ? 125 : 176997,after);
  if (!loop) {
    event(1,14,18,176997,after);
    event(0,14,18,125,text.length);
  }
  const words = Buffer.alloc(trace.length*4);
  trace.forEach((n,i)=>words.writeInt32LE(n,4*i));
  return Buffer.concat([branch(loop,Number(m[2])),words]);
}
// Data only. Reject invalid stack plans before considering any output.
// The probe never accepts a plan, displacement or address as input.
function validate(record,base,loop) {
  const actions = [0,loop ? 24389253 : 550,9,9,loop ? 24389253 : 550,0];
  if (!loop) actions.push(14,14);
  assert.equal(record.length,18+24*actions.length);
  const stack = [];
  for (const [i,slot] of actions.entries()) {
    const offset = 18+24*i;
    const depth = record.readInt32LE(offset);
    assert.equal(record.readInt32LE(offset+4),slot);
    if (depth === base+stack.length+1) {
      assert(depth <= 128);
      stack.push(slot);
    } else {
      assert(stack.length && depth === base+stack.length-1);
      assert.equal(stack.pop(),slot);
    }
  }
  assert.equal(stack.length,0);
  assert.equal(record.readInt32LE(9)+13,18);
  assert.equal(record.readInt32LE(14)+18,loop ? 0 : 18);
}
function controls(record,loop) {
  const bad = [record.subarray(0,-24),Buffer.concat([record,record.subarray(-24)])];
  for (const [offset,n] of [[18,-1],[18,129],[46,0],[70,14],[90,4],[94,0],
                           [118,9],[9,4],[14,2147483647]]) {
    const copy = Buffer.from(record);
    copy.writeInt32LE(n,offset);
    bad.push(copy);
  }
  for (const copy of bad) assert.throws(()=>validate(copy,0,loop),assert.AssertionError);
  return bad.length;
}
function prepare(compiler,compilerBytes) {
  const lines = compiler.toString().split('\n');
  const suffix = fs.readFileSync(join(__dirname,'mixed-probe.inc'));
  const source = Buffer.from([...lines.slice(0,109),...lines.slice(178,186),
    ...lines.slice(263,271),suffix.toString()].join('\n'));
  assert.equal(hash(source),'8577de3e65b357d1ee13c03ac0a4ae4895e68ac26ae4fd7d95de60c0ac965d45');
  const {bytes,status} = decode(compilerBytes,true)(source);
  assert.equal(status,0);
  assert.equal(hash(bytes),'94118b5174e5f5f76cff9e62dcc38935668ff4e3ed20fe9f3c784636887d6cc5');
  require('./stack-check').checkAssembly(source,bytes,branch);
  const interpret = decode(bytes,true);
  const rows = [];
  function frame(text,base=0,cap=18,error=false) {
    const input = Buffer.alloc(8210);
    input.set([base,cap,82,78,83,66,1,1,error ? 3 : 0]);
    input.writeUInt16LE(text.length,10);
    input.write(text,14,'latin1');
    return input;
  }
  const reject = (input,status=2)=>rows.push({input,expected:{status,bytes:Buffer.alloc(0)}});
  const good = ['while 0{}}','if -1{}else{}}',' \twhile -2147483648 { } }',
    'if 2147483647 { } else\n{ } }','while 0001{\t} }','if -0{}else{}}'];
  // Maximum ordinary payload with EOF as the final lookahead.
  for (const t of [...good,good[0].padStart(8193),good[1].padStart(8193)]) {
    const value = interpret(Buffer.from(t));
    assert.equal(value.status,0);
    for (const base of [0,1,125]) {
      const output = reference(t,base);
      assert.deepEqual(output.subarray(0,18),value.bytes);
      rows.push({input:frame(t,base),expected:{status:0,bytes:output}});
    }
  }
  const successes = rows.length;
  const rejected = controls(rows[0].expected.bytes,true)+controls(rows[3].expected.bytes,false);
  assert.equal(rejected,22);
  console.log(rejected,'malformed mixed plans rejected without execution');
  for (const t of good.slice(0,2)) {
    for (const base of [126,127,128,129]) reject(frame(t,base));
    for (let cap=0;cap<=19;cap++) if (cap!==18) reject(frame(t,125,cap));
    for (let i=0;i<t.length;i++) reject(frame(t.slice(0,i)));
    reject(frame(t,0,18,true),3);
    reject(frame(t,0,0,true)); // capacity fails before the terminal read
  }
  for (const t of ['while 1{1}}','if 1{}}','if 1{}else{1}}','if 1{}else{}else{}}',
    'while 1{}else{}}','while 1{}}x','while -{}}','if 2147483648{}else{}}',
    'while -2147483649{}}','while 1{return}}','while 1{while 0{}}}','x 1{}}']) {
    assert.deepEqual(interpret(Buffer.from(t)),{status:2,bytes:Buffer.alloc(0)});
    reject(frame(t));
  }
  for (const i of [2,6,7,8,9,10,11,12,13,8209]) {
    const data = frame(good[0]);
    data[i] ^= 128;
    reject(data);
  }
  reject(frame(good[0]).subarray(1));
  reject(Buffer.concat([frame(good[0]),Buffer.alloc(1)]));
  reject(frame(' '.repeat(8193)));
  reject(frame(' '.repeat(8193),0,18,true),3);
  for (const t of good.slice(0,2)) {
    reject(frame(t.padStart(8193),125,18,true),3);
    reject(frame(t.padStart(8194),125,18,true)); // framing before terminal fault
  }
  const failures = rows.length-successes;
  rows.push(...rows.slice(0,successes));
  return {source,bytes,rows,successes:2*successes,failures};
}
module.exports = {prepare,validate};
