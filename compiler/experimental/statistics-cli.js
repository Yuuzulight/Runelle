'use strict';

// Checkout-only. The runner accepts source text and bounded data, never
// an object, link option, caller, executable, target or toolchain path.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { objectText, masmText, linked } = require('./form-win64-proof');
const { moduleText } = require('./form-ir');
const { encode, decode } = require('./form-input');
const { statisticsCaller } = require('./form-win64-host');
const { compileWordStatistics } = require('./form-win64');
const { resolveWindowsToolchain } = require('../windows-toolchain');

function requireMatch(ok) {
  if (!ok) throw Error('NativeVerification');
}
function pin(bytes, digest) {
  requireMatch(createHash('sha256').update(bytes).digest('hex') === digest);
}

function prepare(sources, input) {
  // form-module-cases also checks the three independent source hashes.
  const { statistics, ascii, bounds, pack } = require('./form-module-cases');
  if (!Array.isArray(sources) || sources.length !== 3 ||
      ![statistics, ascii, bounds].every((s,i) => typeof sources[i] === 'string' &&
        s === sources[i].replace(/\r\n/g, '\n'))) throw Error('UnsupportedStatisticsSource');
  const source = pack(statistics, ascii, bounds);
  const frame = Buffer.from(encode(input));
  decode(frame);
  const wire = moduleText.lower(source);
  const { object, foldObject, template } = compileWordStatistics(source, wire, 'windows-x64');
  pin(object, 'ac477a3bf6895ff5889f4000265c9711446d415866e8ac2d08fb3fa6ab7cc66e');
  pin(foldObject, 'ef5d2f491878086a07ab050490c44345bdfd29dd64c61846362952ed61a86335');
  pin(template, 'c2261e75a7a21b17954b363141bc9e5225a6c35b09d83c86fa2d50457ada29d0');
  const host = statisticsCaller(template);
  pin(host, 'eb7dbdb673af9572fef7cd778c59a1410742fd414e6caf6c8676266d500b85d0');
  const { scanReference, schedule } = require('./form-win64-scan');
  const { textReference } = require('./form-win64-text');
  const witness = [scanReference({ field:'count', text:true, fused:true, words:true }), textReference({})];
  const codes = [objectText(object), objectText(foldObject, true)];
  const model = moduleText.prepare(source, wire, frame);
  const { checkpoints } = schedule(Buffer.from(frame.subarray(8,8 + frame.readUInt32LE(4))));
  return { frame, object, foldObject, host, witness, codes, model, checkpoints };
}

// Verify both leaf ranges in the executable and the fixed caller entry.
// Trust the installed Microsoft tools and the local checkout.
function verifyImage(pe, map, codes) {
  const [a,b] = codes.map((code,i) => linked(pe, map, code, i === 1));
  requireMatch(a + codes[0].length <= b || b + codes[1].length <= a);
  const start = [...map.matchAll(/^\s*([\da-f]{4}):([\da-f]{8})\s+start\s+([\da-f]{16})\s+/gim)];
  requireMatch(start.length === 1);
  const header = pe.readUInt32LE(60), opt = header + 24;
  const entry = pe.readUInt32LE(opt + 16), base = pe.readBigUInt64LE(opt + 24);
  requireMatch(base + BigInt(entry) === BigInt('0x' + start[0][3]));
  const index = parseInt(start[0][1],16) - 1;
  requireMatch(index >= 0 && index < pe.readUInt16LE(header + 6));
  const sec = opt + pe.readUInt16LE(header + 20) + 40 * index;
  const delta = entry - pe.readUInt32LE(sec + 12);
  requireMatch(delta === parseInt(start[0][2],16) &&
    delta < Math.min(pe.readUInt32LE(sec + 8),pe.readUInt32LE(sec + 16)) &&
    pe.toString('hex',sec,sec + 8) === '2e74657874000000' &&
    (pe.readUInt32LE(sec + 36) & 0xe0000020) === 0x60000020);
  const offset = pe.readUInt32LE(sec + 20) + delta;
  requireMatch(offset >= Math.max(a + codes[0].length,b + codes[1].length) &&
    pe.toString('hex',offset,offset + 4) === '4883e4f0'); // and rsp,-16
}

function result(record, plan) {
  const { decode:decodeText } = require('./form-text');
  const { checkText } = require('./form-win64-text');
  const input = plan.frame.subarray(8,8 + plan.frame.readUInt32LE(4));
  const digits = input.filter(x => x >= 48 && x <= 57);
  const value = 'bytes=' + input.length + ' digits=' + digits.length +
    ' digitSum=' + digits.reduce((n,x) => n + x - 48,0);
  const before = plan.checkpoints.at(-1).spent + 11;
  requireMatch(record.length === 240);
  checkText({ input, field:'count', checkpoints:plan.checkpoints, value, before,
    spent:before + Buffer.byteLength(value) }, record, 10000, plan.model);
  const answer = decodeText(record.subarray(160), 'String', 10000);
  requireMatch(answer.value === value);
  return answer.value;
}

function tools() {
  if (process.env.RUNELLE_LINK || process.env.RUNELLE_KERNEL32) throw Error('UnsupportedToolchainOverride');
  const root = process.env.SystemRoot;
  if (!root || !/^[A-Za-z]:\\Windows$/i.test(root)) throw Error('UnsupportedWindowsInstallation');
  const drive = path.parse(root).root;
  // Limit discovery to standard, trusted local installation directories.
  const roots = ['Program Files','Program Files (x86)'].map(d => path.join(drive,d));
  try {
    const { link, lib } = resolveWindowsToolchain({
      ProgramFiles:roots[0], 'ProgramFiles(x86)':roots[1]
    }, () => undefined);
    const ml = path.join(path.dirname(link),'ml64.exe');
    for (const p of [link,lib,ml]) {
      if (!fs.statSync(p).isFile() || !roots.some(r =>
        fs.realpathSync(p).toLowerCase().startsWith(r.toLowerCase() + path.sep))) throw Error();
    }
    return { root, link, lib, ml };
  } catch { throw Error('MissingWindowsToolchain'); }
}

function compileStatistics(sources, input, buildOnly) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('UnsupportedTarget');
  const plan = prepare(sources, input);
  const { root, link, lib, ml } = tools();
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(),'runelle-statistics-'));
  const file = n => path.join(cwd,n);
  const write = (n,data) => fs.writeFileSync(file(n), data, { flag:'wx' });
  const read = n => fs.readFileSync(file(n));
  const env = { SystemRoot:root, WINDIR:root, PATH:path.join(root,'System32'), TEMP:cwd, TMP:cwd };
  function tool(exe, args, fd = 'ignore') {
    return execFileSync(exe,args,{ cwd, env, stdio:[fd,'pipe','pipe'], windowsHide:true,
      timeout:20000, maxBuffer:1024*1024 });
  }
  function assemble(name, source) {
    write(name+'.asm',source);
    tool(ml,['/nologo','/c','/Fo'+name+'.obj',name+'.asm']);
  }
  let stage = 'NativeAssembly';
  try {
    for (const [i,ref] of plan.witness.entries()) {
      assemble('ref'+i,ref);
      requireMatch(masmText(read('ref'+i+'.obj')).equals(plan.codes[i]));
    }
    assemble('host',plan.host);
    write('scan.obj',plan.object);
    write('text.obj',plan.foldObject);
    stage = 'NativeLink';
    tool(link,['/nologo','/nodefaultlib','/entry:start','/subsystem:console','/machine:x64',
      '/incremental:no','/Brepro','/WX','/map:app.map','/out:app.exe','scan.obj','text.obj','host.obj',lib]);
    stage = 'NativeVerification';
    const pe = read('app.exe');
    verifyImage(pe, read('app.map').toString('utf8'), plan.codes);
    if (buildOnly) return pe;
    // A fresh, fixed-size file handle supplies data only after verification.
    write('input.bin',plan.frame);
    const fd = fs.openSync(file('input.bin'),'r');
    let record;
    try {
      requireMatch(read('app.exe').equals(pe));
      stage = 'NativeExecution';
      record = tool(file('app.exe'),[],fd);
    } finally { fs.closeSync(fd); }
    stage = 'NativeResult';
    return result(record,plan);
  } catch (error) {
    throw Error(error.message === 'NativeVerification' ? error.message : stage);
  } finally { fs.rmSync(cwd,{ recursive:true, force:true, maxRetries:3 }); }
}

// The staging entry point builds only from the pinned sources and never runs the PE.
function buildImage(sources,input) { return compileStatistics(sources,input,true); }
function runStatistics(sources,input) { return compileStatistics(sources,input,false); }
module.exports = { runStatistics, prepare, verifyImage, result, buildImage };
