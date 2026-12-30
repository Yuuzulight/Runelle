'use strict';
const assert=require('node:assert/strict');
const {validateMachoArm64}=require('../../../bootstrap/prelink-validate');

function code(b,assembly){
  const {sections,symtab}=validateMachoArm64(b);
  assert.equal(sections.length,1);
  const [s]=sections;
  assert.deepEqual([s.segname,s.sectname,s.align,s.nreloc,s.addr],['__TEXT','__text',2,0,0n]);
  assert.equal(Number(s.size),assembly.split('\n').filter(l=>/^[a-z]/.test(l)).length*4);
  const external=symtab.symbols.filter(x=>x.type&1);
  assert.equal(external.length,1);
  const [fn]=external;
  assert.deepEqual([fn.name,fn.type,fn.sect,fn.value],['_runelle_leaf',15,1,0n]);
  return b.subarray(s.offset,s.offset+Number(s.size));
}

// Reuse the pinned Darwin bridge verification from 0aa2da6,
// experiments/darwin-leaf/leaf.test.js, with its unchanged bridge.s.
function checkBridge(b) {
  const {sections, symtab} = validateMachoArm64(b);
  assert.equal(sections.length, 1);
  const [s] = sections;
  assert.deepEqual([s.segname,s.sectname,s.align,s.nreloc,Number(s.size)],
    ['__TEXT','__text',2,1,80]);
  assert.ok(symtab.symbols.some(x => x.name === '_probe' && x.type === 15 &&
    x.sect === 1 && x.value === 0n));
  const at = b.readUInt32LE(s.reloff);
  const info = b.readUInt32LE(s.reloff + 4);
  assert.equal(at, 20);
  assert.equal(info >>> 24, 0x2d); // ARM64_RELOC_BRANCH26, external, 4 bytes, PC-relative
  const target = symtab.symbols[info & 0xffffff];
  assert.deepEqual([target?.name,target?.type,target?.sect], ['_runelle_leaf',1,0]);
  assert.equal(b.subarray(s.offset, s.offset + 80).toString('hex'),
    'fd7bbfa9fd030091f353bfa9530180927401809200000094e94300913f011deb' +
    '610100547f2e00b1210100549f3200b1e1000054f353c1a85f00007121009f1a' +
    '008002aafd7bc1a8c0035fd6000020d4');
  return Buffer.from(b.subarray(s.offset,s.offset + 80));
}

// Resolve the adapter's single external relocation independently. No
// stubs or veneers are needed for the two adjacent small functions.
function checkProgram(program, leafAddress, text, probeAddress, bridge) {
  assert.ok(probeAddress + 80n <= leafAddress || leafAddress + BigInt(text.length) <= probeAddress);
  const delta = leafAddress - (probeAddress + 20n);
  assert.ok(delta % 4n === 0n && delta >= -(1n << 27n) && delta < (1n << 27n));
  const expected = Buffer.from(bridge);
  expected.writeUInt32LE(0x94000000 + Number(BigInt.asUintN(26,delta / 4n)),20);
  checkLinked(program,leafAddress,text);
  checkLinked(program,probeAddress,expected);
}

function checkLinked(b, address, text) {
  const u32 = off => b.readUInt32LE(off);
  assert.deepEqual([u32(0), u32(4), u32(12)], [0xfeedfacf, 0x100000c, 2]);
  const end = 32 + u32(20);
  assert.ok(end <= b.length);
  let p = 32, found = 0;
  const name = off => b.toString('ascii', off, off + 16).replace(/\0+$/, '');
  for (let i = 0; i < u32(16); i++) {
    const size = u32(p + 4);
    assert.ok(size >= 8 && size % 8 === 0 && p + size <= end);
    if (u32(p) === 0x19 && name(p + 8) === '__TEXT') {
      assert.equal(size, 72 + 80 * u32(p + 64));
      assert.equal(u32(p + 60), 5); // initial protection RX
      for (let s = p + 72; s < p + size; s += 80) {
        if (name(s) !== '__text' || name(s + 16) !== '__TEXT') continue;
        const delta = address - b.readBigUInt64LE(s + 32);
        const length = b.readBigUInt64LE(s + 40);
        assert.ok(delta >= 0n && delta % 4n === 0n && delta + BigInt(text.length) <= length);
        assert.ok(BigInt(u32(s + 48)) + length <= BigInt(b.length));
        const start = u32(s + 48) + Number(delta);
        assert.deepEqual(b.subarray(start, start + text.length), text);
        found++;
      }
    }
    p += size;
  }
  assert.equal(p, end);
  assert.equal(found, 1);
}

module.exports={checkLinked,code,checkBridge,checkProgram};
