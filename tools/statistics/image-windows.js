'use strict';

// Installed only by --windows-image as the fixed Windows statistics adapter.
// The SHA-256 is derived independently from two verified #225 builds.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

function verify(image) {
  if (createHash('sha256').update(image).digest('hex') !==
      '942e8daf41dacd97fbefb371c7d65b2124fe56386ec97884910d3ccbe220f183')
    throw Error('NativeVerification');
}

function readImage() {
  const name = path.join(__dirname,'statistics-windows.bin');
  try {
    const info = fs.lstatSync(name);
    if (!info.isFile() || info.size < 512 || info.size > 65536) throw Error('NativeVerification');
    const fd = fs.openSync(name,'r');
    try {
      const data = Buffer.alloc(info.size);
      const current = fs.fstatSync(fd);
      if (!current.isFile() || current.size !== data.length ||
          fs.readSync(fd,data,0,data.length,0) !== data.length) throw Error('NativeVerification');
      verify(data);
      return data;
    } finally { fs.closeSync(fd); }
  } catch { throw Error('NativeVerification'); }
}

function runStatistics(sources,input) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('UnsupportedTarget');
  const { prepare, result } = require('./statistics-windows-source');
  const plan = prepare(sources,input);
  if (process.env.RUNELLE_LINK || process.env.RUNELLE_KERNEL32) throw Error('UnsupportedToolchainOverride');
  const root = process.env.SystemRoot;
  if (!root || !/^[A-Za-z]:\\Windows$/i.test(root)) throw Error('UnsupportedWindowsInstallation');
  const pe = readImage();
  // Both pinned COFF leaves must occur in the exact prequalified PE.
  for (const code of plan.codes) {
    if (pe.indexOf(code) < 0 || pe.indexOf(code) !== pe.lastIndexOf(code))
      throw Error('NativeVerification');
  }
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(),'runelle-statistics-'));
  try {
    const app = path.join(cwd,'app.exe');
    const frame = path.join(cwd,'input.bin');
    fs.writeFileSync(app,pe,{flag:'wx'});
    fs.writeFileSync(frame,plan.frame,{flag:'wx'});
    const fd = fs.openSync(frame,'r');
    let record;
    try {
      verify(fs.readFileSync(app));
      const env = {SystemRoot:root,WINDIR:root,PATH:path.join(root,'System32'),TEMP:cwd,TMP:cwd};
      try {
        record = execFileSync(app,[],{cwd,env,stdio:[fd,'pipe','pipe'],windowsHide:true,
          timeout:20000,maxBuffer:1024});
      } catch { throw Error('NativeExecution'); }
    } finally { fs.closeSync(fd); }
    try { return result(record,plan); }
    catch { throw Error('NativeResult'); }
  } finally { fs.rmSync(cwd,{recursive:true,force:true,maxRetries:3}); }
}
module.exports = { verify, runStatistics };
