'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { Fault } = require('../../runelle/check');
const { profile, build } = require('./verify');

function withNative(source, callback) {
  const plan = profile(source);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-f32-'));
  let fd;
  try {
    const {image:verified,lines} = build(dir, source);
    const file = path.join(dir,'proof');
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    fs.unlinkSync(file);
    if (!fs.readFileSync(fd).equals(verified)) throw Error('ImageMismatch');
    function execute(input) {
      if (fd === undefined) throw Error('ClosedExecutable');
      if (!Buffer.isBuffer(input) || input.length > 4*plan.fn.arity+1) throw new Fault('FrameLengthOrIO');
      const r = spawnSync('/proc/self/fd/3', [], {
        stdio: ['pipe','pipe','pipe',fd], env: {}, input, timeout: 3000, maxBuffer: 64,
      });
      if (r.error || r.signal || r.stderr.length || r.stdout.length !== (r.status === 0 ? 4 : 0))
        throw Error('NativeProtocol');
      if (r.status === 0) return r.stdout.readUInt32LE();
      if (r.status === 1) throw new Fault('FrameLengthOrIO');
      if (r.status === 2) throw new Fault('FloatNaN');
      if (r.status === 3) throw new Fault('FloatInfinity');
      if (r.status >= 4 && r.status < 4+lines.length) throw new Fault('FloatInfinity', lines[r.status-4]);
      throw Error('NativeProtocol');
    }
    return callback(execute, plan.fn, createHash('sha256').update(verified).digest('hex'));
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
  if (mode !== 'run' || !file) throw new Fault('Usage');
  const source = readSource(file);
  if (words.length !== profile(source).fn.arity) throw new Fault('Arity');
  if (!words.every(word => /^[0-9a-fA-F]{8}$/.test(word))) throw new Fault('InvalidBits');
  const input = Buffer.alloc(4*words.length);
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
