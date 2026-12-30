'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tokenizePure } = require('../../runelle/strings');
const { Fault } = require('../../runelle/check');
const { resolve } = require('../float32-source');
const { build } = require('./verify');

function profile(source) {
  const fn = resolve(source);
  const { tokens } = tokenizePure(source);
  // Resolve first, then require exactly outer(inner(param0,param1),param2).
  // Never interpolate names or argument data in assembly.
  const start = tokens.findIndex(t => t.word === '(');
  const args = [0,1,2].map(i => tokens[start + 1 + 4*i]?.word);
  const body = tokens.slice(tokens.findIndex(t => t.word === '{') + 2);
  const outer = body[0], inner = body[2];
  const expected = [outer?.word,'(',inner?.word,'(',args[0],',',args[1],')',',',args[2],')','}'];
  if (fn.arity !== 3 || ![outer,inner].every(t => ['add','mul'].includes(t?.word)) ||
      body.length !== expected.length || body.some((t,i) => t.word !== expected[i])) {
    throw new Fault('UnsupportedWin64Shape');
  }
  return { fn, ops: [inner.word,outer.word], lines: [inner.line,outer.line] };
}

function withNative(source, callback) {
  const plan = profile(source);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-f32-'));
  let fd;
  try {
    const {image:verified} = build(dir, plan.ops);
    const file = path.join(dir,'proof');
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    fs.unlinkSync(file);
    if (!fs.readFileSync(fd).equals(verified)) throw Error('ImageMismatch');
    function execute(input) {
      if (fd === undefined) throw Error('ClosedExecutable');
      if (!Buffer.isBuffer(input) || input.length > 13) throw new Fault('FrameLengthOrIO');
      const r = spawnSync('/proc/self/fd/3', [], {
        stdio: ['pipe','pipe','pipe',fd], env: {}, input, timeout: 3000, maxBuffer: 64,
      });
      if (r.error || r.signal || r.stderr.length || r.stdout.length !== (r.status === 0 ? 4 : 0))
        throw Error('NativeProtocol');
      if (r.status === 0) return r.stdout.readUInt32LE();
      if (r.status === 1) throw new Fault('FrameLengthOrIO');
      if (r.status === 2) throw new Fault('FloatNaN');
      if (r.status === 3) throw new Fault('FloatInfinity');
      if (r.status === 4 || r.status === 5) throw new Fault('FloatInfinity', plan.lines[r.status-4]);
      throw Error('NativeProtocol');
    }
    return callback(execute, plan.fn);
  } finally {
    const opened = fd;
    fd = undefined;
    if (opened !== undefined) fs.closeSync(opened);
    fs.rmSync(dir,{recursive:true,force:true});
  }
}

function readSource(file) {
  const fd = fs.openSync(file,fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Fault('Source');
    const data = Buffer.alloc(8193);
    let size = 0;
    while (size < data.length) {
      const n = fs.readSync(fd,data,size,data.length-size,null);
      if (!n) break;
      size += n;
    }
    if (size === data.length) throw new Fault('Source');
    try { return new TextDecoder('utf-8',{fatal:true}).decode(data.subarray(0,size)); }
    catch { throw new Fault('Source'); }
  } finally { fs.closeSync(fd); }
}

function main([mode,file,...words]) {
  if (mode === "emit" && file && !words.length) {
    const plan = profile(readSource(file));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),"runelle-win64-"));
    try { return process.stdout.write(build(dir,plan.ops).pe); }
    finally { fs.rmSync(dir,{recursive:true,force:true}); }
  }
  if (mode !== 'probe' || !file) throw new Fault('Usage');
  if (words.length !== 3) throw new Fault('Arity');
  if (!words.every(word => /^[0-9a-fA-F]{8}$/.test(word))) throw new Fault('InvalidBits');
  const source = readSource(file);
  const input = Buffer.alloc(12);
  words.forEach((word,i) => input.writeUInt32LE(Number.parseInt(word,16),4*i));
  const result = withNative(source, execute => execute(input));
  console.log(result.toString(16).padStart(8,'0'));
}
module.exports = { withNative };
if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    const code = error.detail?.code || error.code || error.message;
    const line = error.detail?.line;
    console.error(line ? code+' line '+line : code);
    process.exitCode = 1;
  }
}
