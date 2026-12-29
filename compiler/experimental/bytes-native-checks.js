'use strict';
const assert = require('node:assert/strict');
const {encodeFrame} = require('./bytes-frame-v1');

// Decode every field as little-endian words, including zero padding and
// high halves. No extra sections, symbols, data, relocations or trailing bytes.
function validate(obj,code) {
  const n = code.length;
  assert(n > 0 && n <= 65536 && obj.length === 480+n);
  const words = Array.from({ length:108 },(_,i) => obj.readUInt32LE(4*i));
  assert.deepEqual(words,[
    0x464c457f,0x10102,0,0,0x3e0001,1,0,0,0,0,64,0,0,64,64<<16,0x30005,
    ...Array(16).fill(0),
    1,1,6,0,0,0,480,0,n,0,0,0,16,0,0,0,
    7,2,0,0,0,0,384,0,48,0,3,1,8,0,24,0,
    15,3,0,0,0,0,432,0,47,0,0,0,1,0,0,0,
    23,1,0,0,0,0,480,0,0,0,0,0,1,0,0,0,
    0,0,0,0,0,0,39,0x10212,0,0,n,0,
  ]);
  assert.equal(obj.toString('latin1',432,480),'\0.text\0.symtab\0.strtab\0.note.GNU-stack\0extract\0\0');
  assert(obj.subarray(480).equals(code),'instruction or branch mismatch');
}

function linked(exe,symbols,sections,code,name='extract') {
  assert(['extract','classic','special'].includes(name));
  const matches = symbols.split('\n').filter(line=>line.endsWith(' '+name));
  assert.equal(matches.length,1);
  const sym = matches[0].slice(0,-name.length).match(/^\s*\d+: ([0-9a-f]+)\s+(\d+) FUNC\s+(?:GLOBAL HIDDEN|LOCAL  DEFAULT)\s+(\d+) $/);
  const text = sections.match(/^\s*\[\s*(\d+)\] \.text\s+PROGBITS\s+(\w+) (\w+) (\w+) 00\s+AX\s/m);
  assert(sym && text && sym[3] === text[1] && Number(sym[2]) === code.length,matches[0]);
  const delta = parseInt(sym[1],16)-parseInt(text[2],16);
  assert(delta >= 0 && delta+code.length <= parseInt(text[4],16));
  const offset = parseInt(text[3],16)+delta;
  assert(exe.subarray(offset,offset+code.length).equals(code));
  return offset;
}
function malformed() {
  const good = Buffer.from(encodeFrame(Buffer.alloc(0)));
  const frames = [Buffer.alloc(0),good.subarray(0,263),Buffer.concat([good,Buffer.alloc(1)])];
  for (const [version,n,at] of [[0,0],[2,0],[0xffffffff,0],[1,-2],[1,257],
    [1,-2147483648],[1,2147483647],[1,-1,8],[1,0,263],[1,1,9],[1,255,263]]) {
    const b = Buffer.alloc(264);
    b.writeUInt32LE(version); b.writeInt32LE(n,4);
    if (at) b[at]=1;
    frames.push(b);
  }
  return frames;
}

function pcmInputs() {
  const inputs = [undefined];
  for (let n=0;n<=256;n++) inputs.push(Buffer.alloc(n));
  for (const n of [1,2,3,16,31,64,127,128])
    for (const at of new Set([0,Math.floor(n/2),n-1]))
      for (const x of [-32768,-32767,-256,-129,-128,-2,-1,0,1,2,127,128,255,256,32767]) {
        const b = Buffer.alloc(n*2);
        for (let i=0;i<n;i++) b.writeInt16LE(i===at ? x : i%3-1,i*2);
        inputs.push(b);
      }
  inputs.push(Buffer.alloc(256,255),Buffer.alloc(255,255));
  for (const at of [0,254]) {
    const b = Buffer.alloc(256);
    b.writeInt16LE(2,at);
    inputs.push(b);
  }
  return inputs;
}

// Independent signed sample oracle. Repeat still visits the false arm
// after the first loud sample. No further loads are allowed on that path.
function pcmOracle(input) {
  if (input===undefined) return 'MissingInput';
  if (!input.length || input.length%2)
    return {value:false,fuel:input.length ? 16 : 8,byteReads:0};
  let value=true, fuel=20, byteReads=0;
  for (let i=0;i<input.length;i+=2) {
    if (!value) { fuel+=3; continue; }
    const sample=input.readInt16LE(i);
    byteReads+=2;
    fuel+=sample===-1 ? 34 : 32;
    value=Math.abs(sample)<=1;
  }
  return {value,fuel,byteReads};
}

module.exports = {validate,linked,malformed,pcmInputs,pcmOracle};
