'use strict';

// No linker or ELF data is consulted when constructing the expected image.
// Reuse the independent bridge encoder for the non-tracing driver's two
// calls, stack checks, result stores and single write and exit sequence.
const snapshot=require('../bridge/snapshot-elf');

function expectedImage(code) {
  if(!Buffer.isBuffer(code)||code.length===0||code.length>65536)throw Error('Invalid reference');
  const driver=snapshot(0,Buffer.alloc(288),true).subarray(4096,4096+83);
  // At +83 load EDI=10000 and tail-jump from +88 to +96, over three NOPs.
  const prefix=Buffer.concat([driver,Buffer.from('bf10270000e903000000909090','hex')]);
  const bytes=prefix.length+code.length;
  const names=4096+bytes;
  const sections=Math.ceil((names+17)/8)*8;
  const out=Buffer.alloc(sections+3*64);
  function words(p,...fields) {
    for(const value of fields) {out.writeUInt32LE(value,p);p+=4;}
  }
  // ELF64 ET_EXEC, two program headers, three section headers.
  words(0,0x464c457f,0x10102,0,0,0x3e0002,1,0x401000,0,64,0,sections,0,
    0,0x380040,0x400002,0x20003);
  words(64,1,5,4096,0,0x401000,0,0x401000,0,bytes,0,bytes,0,4096,0);
  words(120,0x6474e551,6,0,0,0,0,0,0,0,0,0,0,8,0);
  prefix.copy(out,4096);
  code.copy(out,4192);
  out.write('\0.shstrtab\0.text\0',names);
  words(sections+64,11,1,6,0,0x401000,0,4096,0,bytes,0,0,0,16,0,0,0);
  words(sections+128,1,3,0,0,0,0,names,0,17,0,0,0,1,0,0,0);
  return out;
}

function exact(image,expected) {
  if(!Buffer.isBuffer(image)||!image.equals(expected))throw Error('Linked image mismatch');
}
module.exports={expectedImage,exact};
