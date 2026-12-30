'use strict';
const assert = require('node:assert/strict');

// Independent spellings and source positions for positive fixtures only.
// Resolve before insertion. Never read memory at the modeled displacement.
function token(s) {
  if (s==='}') return 125;
  let t = 0;
  for (const ch of s) t = t*32+ch.charCodeAt(0)-96;
  return t+256;
}
function reference(text,base) {
  const words = [...text.matchAll(/[a-z]+|-?\d+|[{}=]/g)];
  const names = [], data = [], events = [], life = [], slots = [], stack = [];
  let i = 1;
  function mark(name,look,pos,push) {
    if (push) stack.push(name);
    else assert.equal(stack.pop(),name);
    assert(stack.length+base<=128);
    events.push(base+stack.length,token(name),data.length,token(look),text.charCodeAt(pos)||-1,pos+1);
  }
  function pop(name) {
    const next = words[i];
    mark(name,next[0],next.index+next[0].length,false);
  }
  function value() {
    const m = words[i++], name = m[0];
    mark(name,name,m.index+name.length,true);
    const index = names.lastIndexOf(name)+1;
    assert(index>=1 && index<=16);
    slots.push(index);
    data.push(0x8b,0x45,(-8*index)&255);
    pop(name);
  }
  while (words[i][0]==='bind') {
    i++;
    const name = words[i++][0];
    assert(!names.includes(name));
    const equals = words[i++];
    assert.equal(equals[0],'=');
    mark(name,name,equals.index,true);
    if (/^-?\d+$/.test(words[i][0])) {
      const imm = Buffer.alloc(4);
      imm.writeInt32LE(Number(words[i++][0]));
      data.push(184,...imm);
    } else value();
    if (!names.length) data.push(85,72,137,229);
    data.push(80);
    pop(name);
    names.push(name);
    life.push(names.length,data.length);
  }
  value();
  assert.equal(words[i][0],'}');
  assert.equal(stack.length,0);
  while (names.length) {
    data.push(89);
    names.pop();
    life.push(names.length,data.length);
  }
  data.push(93);
  const record = Buffer.alloc(1976);
  record.set(data);
  for (const [at,values] of [[120,events],[1656,life],[1912,slots]])
    values.forEach((n,j)=>record.writeInt32LE(n,at+j*4));
  return {bytes:Buffer.from(data),record};
}

// Check stack discipline independently of expected-byte equality. Invalid
// traces are diagnostic data only, never inputs to the specialized probe.
function validate(record,base) {
  assert.equal(record.length,1976);
  const stack = [];
  let count = 0, lastPC = 0;
  for (let at=120;at<1656;at+=24) {
    const name = record.readInt32LE(at+4);
    if (!name) break;
    const next = record.readInt32LE(at)-base;
    assert(next>=0 && next<=2 && next+base<=128);
    if (next===stack.length+1) stack.push(name);
    else {
      assert.equal(next,stack.length-1);
      assert.equal(stack.pop(),name);
    }
    count++;
  }
  assert(count>=4 && !stack.length);
  let active = 0, releasing = false, n = 0;
  for (let at=1656;at<1912;at+=8) {
    const next = record.readInt32LE(at), pc = record.readInt32LE(at+4);
    if (!pc) break;
    assert(pc>lastPC && pc<120 && next>=0 && next<=16);
    lastPC=pc;
    if (next<active) releasing=true;
    assert.equal(next,active+(releasing ? -1 : 1));
    if (!releasing) n++;
    active=next;
  }
  assert(n && !active && releasing);
  let reads = 0;
  for (let at=1912;at<1976;at+=4) {
    const slot = record.readInt32LE(at);
    if (!slot) break;
    assert(slot>=1 && slot<=n);
    reads++;
  }
  assert(reads && count===2*(n+reads));
}

module.exports = function fixtures(compile,interpret) {
  const rows = [];
  function frame(text,base=0,cap=120,error=false) {
    const wire = Buffer.alloc(8210);
    wire.set([base,cap,82,78,83,66,1,1,error ? 3 : 0]);
    wire.writeUInt16LE(text.length,10);
    wire.write(text,14,'ascii');
    return wire;
  }
  const reject = (input,status=2)=>rows.push({input,status,bytes:Buffer.alloc(0)});
  const names = [...'abcdefghijklmnop'];
  const series = chain=>names.map((x,i)=>'bind '+x+'='+(chain && i ? names[i-1] : i)).join(' ');
  const one = '{bind x=1 x}', pair = '{bind x=1 bind y=x y}';
  const max = '{'+series(false)+' p}';
  const good = [one,pair,'{ bind aa=-2147483648 bind a=2147483647 bind b=aa a }',
    '{bind x=2 bind y=x bind z=x y}',one.padStart(8193),'{'+series(true)+' p}',
    ...names.map(x=>'{'+series(false)+' '+x+'}')];
  for (const text of good) {
    const {bytes} = reference(text,0);
    assert.deepEqual(interpret(Buffer.from(text)),{status:0,bytes});
    const full = compile(Buffer.from('system art main()->Int { while 0 '+text+' return 0 }'));
    const expected = Buffer.concat([Buffer.from('41be00020000e900000000b80000000085c00f8400000000','hex'),
      bytes,Buffer.from('e900000000b800000000c3','hex')]);
    expected.writeInt32LE(bytes.length+5,20);
    expected.writeInt32LE(-18-bytes.length,25+bytes.length);
    assert.deepEqual(full,{status:0,bytes:expected});
    for (const base of [0,126]) {
      const {record} = reference(text,base);
      validate(record,base);
      rows.push({input:frame(text,base,bytes.length),status:0,bytes:record});
    }
  }
  const n=rows.length;
  for (const [at,bad] of [[120,-1],[120,0],[120,129],[148,999],[1656,0],[1664,-1],[1912,2],[1912,0]]) {
    const invalid = Buffer.from(rows[0].bytes);
    invalid.writeInt32LE(bad,at);
    assert.throws(()=>validate(invalid,0),assert.AssertionError);
  }
  for (const text of ['{bind x=x x}','{bind x=y bind y=1 x}','{bind x=1 bind x=x x}',
    '{bind x=1 y}','{bind x=1 bind y=z x}','{bind x=1 X}','{bind x=1 x()}',
    '{bind a=1 a.z}','{bind x=1 x} x','{bind x=1 x}{bind y=x y}','{bind x=1}',
    '{bind if=1 if}','{bind x=1 x_}','{bind x=1 x2}','{bind x=1 x x}',
    '{bind a=2147483648 a}','{bind a=-2147483649 a}','{'+series(false)+' bind q=a q}']) {
    assert.deepEqual(interpret(Buffer.from(text)),{status:2,bytes:Buffer.alloc(0)},text);
    reject(frame(text));
  }
  // Full bootstrap checks actual lexical rejection beyond the probe's
  // single block. No rejected output can enter any native input path.
  for (const body of ['while 0 '+one+' return x','bind x=1 while 0 '+one+' return x',
    'while 0 {bind x=x x} return 0','while 0 {bind x=y bind y=1 x} return 0'])
    assert.deepEqual(compile(Buffer.from('system art main()->Int { '+body+' }')),{status:2,bytes:Buffer.alloc(0)});
  for (let cap=0;cap<120;cap++) reject(frame(max,126,cap));
  for (let i=0;i<pair.length;i++) reject(frame(pair.slice(0,i)));
  reject(frame(pair,127)); // second temporary cannot fit
  reject(frame(one,128));
  reject(frame(one,129));
  reject(frame(one,0,121));
  reject(frame('{bind x=1 y}',0,120,true),3); // scan past name before lookup
  reject(frame('{bind x=1 y} ',0,120,true)); // unknown before trailing scan
  reject(frame('{bind x=1 bind x=',0,120,true));
  reject(frame('{bind x=1 bind y=x',127,120,true),3); // scanner needs lookahead
  reject(frame('{bind x=1 bind y=x ',127,120,true)); // push before next scan
  reject(frame(one.padStart(8194)));
  const failures=rows.length-n;
  rows.push(...rows.slice(0,n));
  return {rows,successes:n*2,failures,validate};
};
