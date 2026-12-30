'use strict';

const fs = require('node:fs');
const { Fault, rejectPermissions } = require('../../runelle/check');
const { tokenizePure } = require('../../runelle/strings');
const {
  bitsToFloat, floatToBits, checkedFloatAdd, checkedFloatMul, FLOAT_POLICIES,
} = require('../../runelle/types');

const type = 'Float32';
const policy = FLOAT_POLICIES.REJECT;
const reserved = new Set(['true','false','if','else','repeat','add','sub','mul','div','lt','eq','not']);

// A single library export, with no imports, caller-provided IR or dynamic lookup.
function resolve(source) {
  const { tokens, line } = tokenizePure(source);
  let p = 0;
  const word = () => tokens[p]?.word;
  const here = () => tokens[p]?.line ?? line;
  function expect(ok, code = 'Syntax') {
    if (!ok) throw new Fault(code, here());
  }
  function take(name) {
    expect(word() === name);
    ++p;
  }
  const themed = word() === 'domain';
  if (themed) rejectPermissions(tokens);
  function identifier() {
    expect(/^[A-Za-z_]\w*$/.test(word() ?? ''));
    expect(!reserved.has(word()) && !(themed && word() === 'generate'), 'Reserved');
    return tokens[p++].word;
  }
  function readType() {
    expect(word() === type, 'UnsupportedType');
    ++p;
  }

  take(themed ? 'domain' : 'module');
  const moduleName = identifier();
  take('export');
  take(themed && word() === 'art' ? 'art' : 'fn');
  const name = identifier();
  take('(');
  const params = new Map();
  for (;;) {
    expect(params.size < 16, 'Limit');
    expect(!params.has(word()), 'Duplicate');
    const key = identifier();
    take(':');
    readType();
    params.set(key, params.size);
    if (word() !== ',') break;
    ++p;
  }
  take(')');
  take('->');
  readType();
  take('{');
  take('return');

  // Postorder indices bind both operands before the operation. Every slot is Float32.
  const code = [];
  function expression(depth) {
    expect(depth <= 32, 'Limit');
    const op = word(), at = here();
    if (params.has(op)) {
      ++p;
      return params.get(op);
    }
    expect(op === 'add' || op === 'mul', 'UnsupportedExpression');
    ++p;
    take('(');
    const left = expression(depth + 1);
    take(',');
    const right = expression(depth + 1);
    take(')');
    expect(code.length < 256, 'Limit');
    code.push({ op, left, right, at });
    return params.size + code.length - 1;
  }
  const result = expression(1);
  take('}');
  expect(p === tokens.length, 'TrailingSource');

  function invoke(words) {
    if (!Array.isArray(words) || words.length !== params.size) throw new Fault('Arity');
    const values = [];
    for (let i = 0; i < params.size; ++i) {
      const hex = words[i];
      if (typeof hex !== 'string' || !/^[a-fA-F0-9]{8}$/.test(hex)) throw new Fault('InvalidBits');
      values.push(bitsToFloat(type, Number.parseInt(hex, 16), policy));
    }
    for (const { op, left, right, at } of code) {
      const arithmetic = op === 'add' ? checkedFloatAdd : checkedFloatMul;
      try {
        values.push(arithmetic(type, values[left], values[right], policy));
      } catch (error) {
        if (error instanceof Fault) throw new Fault(error.detail.code, at);
        throw error;
      }
    }
    return floatToBits(type, values[result], policy);
  }
  return Object.freeze({ moduleName, name, arity: params.size, invoke });
}

function readSource(file) {
  const fd = fs.openSync(file, 'r');
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Fault('Source');
    const bytes = Buffer.alloc(8193);
    let n = 0;
    while (n < bytes.length) {
      const count = fs.readSync(fd, bytes, n, bytes.length - n, null);
      if (!count) break;
      n += count;
    }
    if (n === bytes.length) throw new Fault('Source');
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, n)); }
    catch { throw new Fault('Source'); }
  } finally {
    fs.closeSync(fd);
  }
}

function main([mode, file, ...words]) {
  if (!file || !(mode === 'run' || (mode === 'check' && !words.length))) throw new Fault('Usage');
  const fn = resolve(readSource(file));
  if (mode === 'check') return console.log('OK');
  console.log(fn.invoke(words).toString(16).padStart(8, '0'));
}

module.exports = { resolve };
if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    const { code = error.code || 'Internal', line } = error.detail ?? {};
    console.error(line ? code + ' line ' + line : code);
    process.exitCode = 1;
  }
}
