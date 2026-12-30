'use strict';
const { resolve } = require('../float32-source');
const { tokenizePure } = require('../../runelle/strings');

// Independent recursive source walk. No emitter plan or supplied IR is trusted.
function verify(bytes, source) {
  if (typeof source !== "string" || Buffer.byteLength(source)>8192) throw Error("WasmProfileMismatch");
  const { arity } = resolve(source);
  const { tokens } = tokenizePure(source);
  const first = tokens.findIndex(t => t.word === '(') + 1;
  const names = Array.from({length:arity},(_,i)=>tokens[first+4*i].word);
  let cursor = tokens.findIndex(t=>t.word === '{') + 2;
  const lines = [];
  let p = 0;
  function requireMatch(ok) {
    if (!ok) throw Error('WasmProfileMismatch');
  }
  function take(...pattern) {
    for (const byte of pattern) requireMatch(bytes[p++] === byte);
  }
  function integer(signed) {
    let value = 0, scale = 1, previous;
    for (let n = 0; n < 5; ++n) {
      const byte = bytes[p++];
      requireMatch(byte !== undefined);
      const low = byte & 127;
      value += low * scale;
      scale *= 128;
      if (byte < 128) {
        if (n > 0) {
          requireMatch(low !== 0 || (signed && (previous & 64)));
          requireMatch(!signed || low !== 127 || !(previous & 64));
        }
        return signed && (byte & 64) ? value - scale : value;
      }
      previous = byte;
    }
    throw Error('WasmProfileMismatch');
  }
  function endOfBlock() {
    const size = integer(false);
    requireMatch(size <= bytes.length - p);
    return p + size;
  }
  function magnitude(i) {
    take(0x20,i,0x41);
    requireMatch(integer(true) === 2147483647);
    take(0x71);
  }
  function refusal(i, comparison, negativeCode) {
    magnitude(i);
    take(0x41);
    requireMatch(integer(true) === 2139095040);
    take(comparison,0x04,0x40,0x42);
    requireMatch(integer(true) === negativeCode);
    take(0x0f,0x0b);
  }
  function zero(i) {
    magnitude(i);
    take(0x45,0x04,0x40,0x41,0,0x21,i,0x0b);
  }
  function expression() {
    const {word,line} = tokens[cursor++];
    const leaf = names.indexOf(word);
    if (leaf >= 0) return leaf;
    requireMatch(word === 'mul' || word === 'add');
    requireMatch(tokens[cursor++].word === '(');
    const left = expression();
    requireMatch(tokens[cursor++].word === ',');
    const right = expression();
    requireMatch(tokens[cursor++].word === ')');
    const target = arity + lines.length;
    take(32,left,190,32,right,190,word === 'mul' ? 148 : 146,188,33,target);
    lines.push(line);
    refusal(target,79,-2-lines.length);
    zero(target);
    return target;
  }
  requireMatch(Buffer.isBuffer(bytes) && bytes.length <= 5120);
  take(0,97,115,109,1,0,0,0);
  take(1,5+arity,1,96,arity);
  for (let i=0;i<arity;i++) take(127);
  take(1,126,3,2,1,0,7,7,1,3,114,117,110,0,0,10);
  const codeEnd = endOfBlock();
  take(1);
  const bodyEnd = endOfBlock();
  const groups = bytes[p++];
  let count = 0;
  if (groups === 1) {
    count = integer(false);
    requireMatch(count >= 1 && count <= 62);
    take(127);
  } else requireMatch(groups === 0);
  for (let i=0;i<arity;i++) {
    refusal(i,75,-1);
    refusal(i,79,-2);
    zero(i);
  }
  const result = expression();
  take(32,result,173,11);
  requireMatch(lines.length === count && cursor === tokens.length-1);
  requireMatch(p === bodyEnd && p === codeEnd && p === bytes.length);
  return {arity,lines};
}
module.exports = { verify };
