'use strict';

// Closed-profile decoder. Deliberately independent of the emitter and V8.
// One exact section layout and one instruction sequence per operator pair.
function verify(bytes, inner, outer) {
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
  function arithmetic(i, expected) {
    take(0x20,0,0xbe,0x20,i,0xbe);
    const opcode = bytes[p++];
    requireMatch((opcode === 148 && expected === 'mul') || (opcode === 146 && expected === 'add'));
    take(0xbc,0x21,0);
  }
  requireMatch(Buffer.isBuffer(bytes) && bytes.length === 323);
  take(0,97,115,109,1,0,0,0);
  take(1,8,1,96,3,127,127,127,1,126); // one (i32,i32,i32)->i64
  take(3,2,1,0);                      // one function, type 0
  take(7,7,1,3,114,117,110,0,0);       // only export run, function 0
  take(10);
  const codeEnd = endOfBlock();
  take(1);
  const bodyEnd = endOfBlock();
  take(0); // local declarations
  for (let i = 0; i < 3; ++i) {
    refusal(i,75,-1);
    refusal(i,79,-2);
    zero(i);
  }
  arithmetic(1,inner);
  refusal(0,79,-3);
  zero(0);
  arithmetic(2,outer);
  refusal(0,79,-4);
  zero(0);
  take(32,0,173,11);
  requireMatch(p === bodyEnd && p === codeEnd && p === bytes.length);
}
module.exports = { verify };
