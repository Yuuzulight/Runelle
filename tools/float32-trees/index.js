'use strict';

const fs = require('node:fs');
const { Fault } = require('../../runelle/check');
const { tokenizePure } = require('../../runelle/strings');
const { resolve } = require('../float32-source');
const { emit } = require('./emit');
const { verify } = require('./verify');

function lower(source) {
  if (typeof source !== 'string' || Buffer.byteLength(source)>8192) throw new Fault('Source');
  const { arity } = resolve(source);
  const { tokens } = tokenizePure(source);
  // Every binary call has one closing parenthesis after the opening brace.
  let count = 0;
  for (const token of tokens.slice(tokens.findIndex(t=>t.word === '{')))
    if (token.word === ')' && ++count>62) throw new Fault('TreeLimit',token.line);
  const bytes = emit(tokens,arity);
  const meta = verify(bytes,source);
  if (!WebAssembly.validate(bytes)) throw Error('InvalidWasm');
  return {bytes,...meta};
}

function compile(source) {
  const { bytes, arity, lines } = lower(source);
  const module = new WebAssembly.Module(bytes);
  if (WebAssembly.Module.imports(module).length) throw Error('UnexpectedImport');
  const { run } = new WebAssembly.Instance(module).exports;
  return function invoke(words) {
    if (!Array.isArray(words) || words.length !== arity) throw new Fault('Arity');
    const bits = [];
    for (let i = 0; i < arity; ++i) {
      const word = words[i];
      if (typeof word !== 'string' || !/^[0-9a-fA-F]{8}$/.test(word)) throw new Fault('InvalidBits');
      bits.push(Number.parseInt(word,16));
    }
    const result = run(...bits);
    if (result === -1n) throw new Fault('FloatNaN');
    if (result === -2n) throw new Fault('FloatInfinity');
    if (result <= -3n && result >= -2n-BigInt(lines.length))
      throw new Fault('FloatInfinity',lines[Number(-result-3n)]);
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
