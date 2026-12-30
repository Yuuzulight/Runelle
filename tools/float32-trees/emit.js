'use strict';

// Emit only a single (i32...)->i64 function. Inputs and output carry bits.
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

// The caller has resolved the entire declaration. Reduce completed calls
// at closing parentheses, assigning a fresh local to each rounded value.
function emit(tokens, arity) {
  const params = new Map();
  const start = tokens.findIndex(t => t.word === '{');
  for (let i=0; i<start; i++)
    if (tokens[i+1].word === ':') params.set(tokens[i].word,params.size);
  const code = [], stack = [];
  for (const {word} of tokens.slice(start+2,-1)) {
    if (word === '(' || word === ',') continue;
    if (word === ')') {
      const right = stack.pop(), left = stack.pop(), op = stack.pop();
      code.push({op,left,right});
      stack.push(arity+code.length-1);
    } else stack.push(params.get(word) ?? word);
  }
  if (stack.length !== 1 || code.length > 62) throw Error('TreeMismatch');
  const body = code.length ? [1,code.length,0x7f] : [0];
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
  for (let i=0; i<arity; ++i) guard(i,0);
  for (const [i,{op,left,right}] of code.entries()) {
    if (op !== 'add' && op !== 'mul') throw Error('UnsupportedOperation');
    get(left);
    body.push(0xbe);
    get(right);
    body.push(0xbe,op === 'add' ? 0x92 : 0x94,0xbc);
    set(arity+i);
    guard(arity+i,i+1);
  }
  get(stack[0]);
  body.push(0xad,0x0b);
  return Buffer.from([
    0,97,115,109,1,0,0,0,
    ...section(1,[1,0x60,arity,...Array(arity).fill(0x7f),1,0x7e]),
    ...section(3,[1,0]),
    ...section(7,[1,3,114,117,110,0,0]),
    ...section(10,[1,...leb(body.length),...body]),
  ]);
}
module.exports = { emit };
