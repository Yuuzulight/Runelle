'use strict';

const fs = require('node:fs');
const { Fault } = require('../../runelle/check');
const { tokenizePure } = require('../../runelle/strings');
const { resolve } = require('../float32-source');
const { emit } = require('./emit');
const { verify } = require('./verify');

function lower(source) {
  const fn = resolve(source);
  const { tokens } = tokenizePure(source);
  // The resolver already checked all names, types, syntax and trailing tokens.
  const params = tokens.filter((_,i) => tokens[i+1]?.word === ':').map(t => t.word);
  const body = tokens.slice(tokens.findIndex(t => t.word === '{') + 2);
  const outer = body[0], inner = body[2];
  const expected = [outer?.word,'(',inner?.word,'(',params[0],',',params[1],')',',',params[2],')','}'];
  if (fn.arity !== 3 || ![inner,outer].every(t => ['add','mul'].includes(t?.word)) ||
      body.length !== expected.length || body.some((t,i) => t.word !== expected[i])) {
    throw new Fault('UnsupportedWasmShape');
  }
  const bytes = emit(inner.word,outer.word);
  verify(bytes,inner.word,outer.word);
  if (!WebAssembly.validate(bytes)) throw Error('InvalidWasm');
  return { bytes, innerLine:inner.line, outerLine:outer.line };
}

function compile(source) {
  const { bytes, innerLine, outerLine } = lower(source);
  const module = new WebAssembly.Module(bytes);
  if (WebAssembly.Module.imports(module).length) throw Error('UnexpectedImport');
  const { run } = new WebAssembly.Instance(module).exports;
  return function invoke(words) {
    if (!Array.isArray(words) || words.length !== 3) throw new Fault('Arity');
    const bits = [];
    for (let i = 0; i < 3; ++i) {
      const word = words[i];
      if (typeof word !== 'string' || !/^[0-9a-fA-F]{8}$/.test(word)) throw new Fault('InvalidBits');
      bits.push(Number.parseInt(word,16));
    }
    const result = run(...bits);
    if (result === -1n) throw new Fault('FloatNaN');
    if (result === -2n) throw new Fault('FloatInfinity');
    if (result === -3n) throw new Fault('FloatInfinity',innerLine);
    if (result === -4n) throw new Fault('FloatInfinity',outerLine);
    if (result < 0n || result > 0xffffffffn) throw Error('InvalidResult');
    return Number(result);
  };
}

function readSource(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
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
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0,n)); }
    catch { throw new Fault('Source'); }
  } finally {
    fs.closeSync(fd);
  }
}

function main([mode,file,...words]) {
  if (!file || !(mode === 'run' || (mode === 'emit' && words.length === 0))) throw new Fault('Usage');
  const source = readSource(file);
  if (mode === 'emit') return process.stdout.write(lower(source).bytes);
  const result = compile(source)(words);
  console.log(result.toString(16).padStart(8,'0'));
}
module.exports = { compile, lower };
if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    const { code = error.code || error.message, line } = error.detail ?? {};
    console.error(line ? code+' line '+line : code);
    process.exitCode = 1;
  }
}
