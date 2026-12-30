'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { verifyFile } = require('../float32-win64/verify');
const { resolve } = require('../float32-source');
const { score } = require('../float32-source/reference');

const one = '3f800000', zero = '00000000';
const hex = n => n.toString(16).padStart(8,'0');
let state = 37109;
const next = () => hex(state = (Math.imul(state,1664525)+1013904223) >>> 0);
const vectors = [
  ['80000000',one,'80000000'], ['80000001','3f000000',zero],
  ['00000003','3f000000',zero], ['00ffffff','3f000000',zero],
  ['3f800001','3f7ffffe','bf800000'], [one,one,'33800000'],
  ['3f800001',one,'33800000'], ['7f7fffff',one,'72ffffff'],
  ['7f7fffff',one,'73000000'], ['7f7fffff','40000000','ff7fffff'],
  ['ff7fffff','40000000','7f7fffff'], ['7f7fffff','40000000','7fc00000'],
  ['ff800001',zero,one], ['ff800000','7fc00000',one],
  ...Array.from({length:256},()=>[next(),next(),next()]),
];

// Exact sparse snapshot of #335's mul/add cross-link, with no external input.
// The four files differ only in two scalar instructions and the PE checksum.
function snapshot(inner, outer) {
  const b = Buffer.alloc(3072);
  b.write('4d5a90000300000004000000ffff0000b8000000000000004000000000000000',0x0,'hex');
  b.write('0000000000000000000000000000000000000000000000000000000080000000',0x20,'hex');
  b.write('0e1fba0e00b409cd21b8014ccd21546869732070726f6772616d2063616e6e6f',0x40,'hex');
  b.write('742062652072756e20696e20444f53206d6f64652e0d0d0a2400000000000000',0x60,'hex');
  b.write('5045000064860400000000000000000000000000f0002e220b02022c00020000',0x80,'hex');
  b.write('0004000000000000000000000010000000000080010000000010000000020000',0xa0,'hex');
  b.write('040000000000000005000200000000000050000000040000d72e000003006001',0xc0,'hex');
  b.write('0000200000000000001000000000000000001000000000000010000000000000',0xe0,'hex');
  b.write('0000000010000000003000004400000000400000180000000000000000000000',0x100,'hex');
  b.write('00000000000000002e74657874000000e8000000001000000002000000040000',0x180,'hex');
  b.write('000000000000000000000000200000602e726461746100002000000000200000',0x1a0,'hex');
  b.write('0002000000060000000000000000000000000000400000402e65646174610000',0x1c0,'hex');
  b.write('4400000000300000000200000008000000000000000000000000000040000040',0x1e0,'hex');
  b.write('2e69646174610000180000000040000000020000000a00000000000000000000',0x200,'hex');
  b.write('0000000040000040000000000000000000000000000000000000000000000000',0x220,'hex');
  b.write('89c825ffffff7f3d0000807f0f87c00000000f84c200000085c00f44c889d025',0x400,'hex');
  b.write('ffffff7f3d0000807f0f87a30000000f84a500000085c00f44d04489c025ffff',0x420,'hex');
  b.write('ff7f3d0000807f0f87850000000f848700000085c0440f44c00fae5c2408c744',0x440,'hex');
  b.write('240c801f00000fae54240c660f6ec1660f6ecaf30f59c1660f7ec089c181e1ff',0x460,'hex');
  b.write('ffff7f81f90000807f733585c90f44c1660f6ec066410f6ec8f30f58c1660f7e',0x480,'hex');
  b.write('c089c181e1ffffff7f81f90000807f731885c90f44c1660f6ec00fae542408c3',0x4a0,'hex');
  b.write('48c7c0fdffffffebf148c7c0fcffffffebe848c7c0ffffffffc348c7c0feffff',0x4c0,'hex');
  b.write('ffc3660f1f440000000000000000000000000000000000000000000000000000',0x4e0,'hex');
  b.write('ffffffffffffffff0000000000000000ffffffffffffffff0000000000000000',0x600,'hex');
  b.write('0000000000000000000000003230000001000000010000000100000028300000',0x800,'hex');
  b.write('2c30000030300000001000003b3000000000756e69742e646c6c006576616c75',0x820,'hex');
  b.write('6174650000000000000000000000000000000000000000000000000000000000',0x840,'hex');
  b[0x475] = inner === 'mul' ? 0x59 : 0x58;
  b[0x49b] = outer === 'mul' ? 0x59 : 0x58;
  b.writeUInt32LE(0,0xd8);
  let sum = 0;
  for (let i=0; i<b.length; i+=2) {
    sum += b.readUInt16LE(i);
    sum = (sum & 65535) + (sum >>> 16);
  }
  b.writeUInt32LE(sum+b.length,0xd8);
  verifyFile(b,'unit.dll',[inner,outer]); // full SHA-256 and both opcodes
  return b;
}

function expected(words,inner,outer) {
  for (const word of words) {
    try { score([word,one,zero]); }
    catch (e) {
      if (e.message === 'FloatNaN') return -1;
      if (e.message === 'FloatInfinity') return -2;
      throw e;
    }
  }
  const op = (kind,a,b) => kind === 'mul' ? score([a,b,zero]) : score([a,one,b]);
  let stage = -3;
  try {
    const first = op(inner,words[0],words[1]);
    stage = -4;
    return op(outer,hex(first),words[2]);
  } catch (e) {
    assert.equal(e.message,'FloatInfinity');
    return stage;
  }
}

const source = fs.readFileSync('../float32-source/projection.runelle','utf8');
const check = spawnSync(process.execPath,['../../cli.js','check-modules',
  '../float32-source/import.runelle','../float32-source/projection.runelle'],{encoding:'utf8'});
assert.equal(check.status,1);
assert.equal(check.stdout,'');
assert.equal(check.stderr.trim(),'Type projection line 2');
console.log('Default refusal:',check.stderr.trim());
assert.equal(vectors.length,270);
const rows = [], images = [];
for (const inner of ['mul','add']) for (const outer of ['add','mul']) {
  const text = source.replace('add(mul(',outer+'('+inner+'(');
  const fn = resolve(text.replace(inner+'(x','\n'+inner+'(x'));
  const b = snapshot(inner,outer);
  if (process.platform === 'linux') {
    const { build } = require('../float32-win64/verify');
    const dir = fs.mkdtempSync('cross-');
    try { assert.deepEqual(build(dir,[inner,outer]).pe,b); }
    finally { fs.rmSync(dir,{recursive:true,force:true}); }
  }
  const counts = [0,0,0,0,0];
  for (const words of vectors) {
    const value = expected(words,inner,outer);
    if (value >= 0) assert.equal(fn.invoke(words),value);
    else assert.throws(()=>fn.invoke(words), e =>
      e.detail.code === (value === -1 ? 'FloatNaN':'FloatInfinity') &&
      (value > -3 || e.detail.line === (value === -3 ? 4 : 3)));
    counts[value < 0 ? -value : 0]++;
    rows.push('{'+words.map(w=>'0x'+w+'u').join(',')+','+value+'LL}');
  }
  console.log(inner,outer,createHash('sha256').update(b).digest('hex'),counts);
  images.push('{'+Array.from(b).join(',')+'}');
}
assert.equal(rows.length,1080);
if (process.platform === 'win32') {
  fs.writeFileSync('fixtures.h','static const unsigned char images[4][3072] = {\n'+
    images.join(',\n')+'\n};\nstatic const Vector rows[1080] = {\n'+rows.join(',\n')+'\n};\n',
    {flag:'wx'});
}
