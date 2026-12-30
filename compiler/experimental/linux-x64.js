'use strict';

const { lower, lowerModulesWithConstants } = require('../scalar');
const { sysvText } = require('../x64');

// Closed ET_REL: all rel32 references resolve inside .text in the encoder.
// Section headers follow the ELF header, then symbols, strings and code.
function compile(source, target) {
  if (target !== 'linux-x64') throw new Error('Unsupported target');
  if (typeof source !== 'string' || Buffer.byteLength(source) > 65536)
    throw new Error('Invalid source');
  return encode(lower(source));
}

// Separate entry point. Only the checked source linker can supply the IR.
function compileModulesWithConstants(source, sources, target) {
  if (target !== 'linux-x64') throw new Error('Unsupported target');
  if (typeof source !== 'string' || !Array.isArray(sources) || !sources.length)
    throw new Error('Invalid module sources');
  return encode(lowerModulesWithConstants(source, sources));
}

function encode(ir) {
  const text = sysvText(ir); // verifies before encoding
  if (!text.length || text.length > 2 ** 22) throw new Error('Invalid text size');
  const names = '\0.text\0.symtab\0.strtab\0.note.GNU-stack\0execute\0';
  const symbols = 64 + 5 * 64;
  const strings = symbols + 2 * 24;
  const start = Math.ceil((strings + names.length) / 16) * 16;
  const object = Buffer.alloc(start + text.length);
  const half = (at,n) => object.writeUInt16LE(n,at);
  const word = (at,n) => object.writeUInt32LE(n,at);
  const wide = (at,n) => object.writeBigUInt64LE(BigInt(n),at);
  object.write('\x7fELF\x02\x01\x01',0);
  half(16,1); half(18,62); word(20,1); wide(40,64);
  half(52,64); half(58,64); half(60,5); half(62,3);

  function section(i,name,type,flags,offset,size,align) {
    const p = 64 + i * 64;
    word(p,names.indexOf(name)); word(p+4,type); wide(p+8,flags);
    wide(p+24,offset); wide(p+32,size); wide(p+48,align);
  }
  section(1,'.text',1,6,start,text.length,16);
  section(2,'.symtab',2,0,symbols,48,8);
  word(232,3); word(236,1); wide(248,24); // string table, first global, stride
  section(3,'.strtab',3,0,strings,names.length,1);
  section(4,'.note.GNU-stack',1,0,start,0,1);
  word(symbols+24,names.indexOf('execute'));
  object[symbols+28] = 0x12; // global function
  half(symbols+30,1); wide(symbols+40,text.length);
  object.write(names,strings);
  text.copy(object,start);
  return { object, type:ir.at(-1)[1] };
}

module.exports = { compile, compileModulesWithConstants };
