'use strict';

// Emit only a single (i32,i32,i32)->i64 function. Inputs and output carry bits.
function leb(value) {
  const bytes = [];
  do {
    const part = value & 127;
    value >>>= 7;
    bytes.push(value ? part | 128 : part);
  } while (value);
  return bytes;
}
function section(id, payload) { return [id, ...leb(payload.length), ...payload]; }

function emit(inner, outer) {
  const body = [0]; // No extra locals. Reuse argument 0 for each rounded result.
  const get = i => body.push(0x20,i);
  const set = i => body.push(0x21,i);
  const magnitude = i => {
    get(i);
    body.push(0x41,...leb(0x7fffffff),0x71); // i32.and
  };
  function failIf(status) {
    // if (void), i64.const (small negative signed LEB), return, end
    body.push(0x04,0x40,0x42,128-status,0x0f,0x0b);
  }
  function guard(i, step) {
    if (!step) {
      magnitude(i);
      body.push(0x41,...leb(0x7f800000),0x4b); // unsigned > infinity
      failIf(1);
    }
    magnitude(i);
    body.push(0x41,...leb(0x7f800000),0x4f); // unsigned >= infinity
    failIf(2+step);
    magnitude(i);
    body.push(0x45,0x04,0x40,0x41,0); // magnitude == 0 -> store positive zero
    set(i);
    body.push(0x0b);
  }
  for (let i=0; i<3; ++i) guard(i,0);
  for (const [i,op] of [inner,outer].entries()) {
    if (op !== 'add' && op !== 'mul') throw Error('UnsupportedOperation');
    get(0);
    body.push(0xbe); // f32.reinterpret_i32
    get(i+1);
    body.push(0xbe,op === 'add' ? 0x92 : 0x94,0xbc); // rounded op, i32.reinterpret_f32
    set(0);
    guard(0,i+1);
  }
  get(0);
  body.push(0xad,0x0b); // i64.extend_i32_u, end
  return Buffer.from([
    0,97,115,109,1,0,0,0,
    ...section(1,[1,0x60,3,0x7f,0x7f,0x7f,1,0x7e]),
    ...section(3,[1,0]),
    ...section(7,[1,3,114,117,110,0,0]), // run
    ...section(10,[1,...leb(body.length),...body]),
  ]);
}
module.exports = { emit };
