'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { lower, lowerConstants, lowerModules } = require('./scalar');
const { object } = require('./x64');
const { Fault } = require('../runelle/check');
const { resolveWindowsToolchain } = require('./windows-toolchain');

function nativeIR(ir, observe) {
  const bytes = object(ir);
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Requires Windows x64');
  const { link, lib } = resolveWindowsToolchain();
  const cwd = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'runelle-x64-'));
  try {
    const opts = { cwd, windowsHide:true, timeout:30000 };
    fs.writeFileSync(path.join(cwd,'main.obj'),bytes);
    execFileSync(link,['/nologo','/nodefaultlib','/entry:start','/subsystem:console',
      '/machine:x64','/incremental:no','/Brepro','/WX','/out:main.exe','main.obj',lib],opts);
    if (observe) observe(bytes, fs.readFileSync(path.join(cwd,'main.exe')));
    const out = execFileSync(path.join(cwd,'main.exe'),[],opts);
    if (out.length !== 8) throw new Error('Native output');
    const n = Number(out.readBigInt64LE());
    const error = ['Overflow','Division','Limit'][n-2147483648];
    if (error) throw new Fault(error);
    if ((n|0) !== n) throw new Error('Native range');
    return ir.at(-1)[1] === 'Bool' ? Boolean(n) : n;
  } finally {
    fs.rmSync(cwd,{recursive:true,force:true});
  }
}

function native(source, observe) { return nativeIR(lower(source), observe); }
function nativeConstants(source, observe) { return nativeIR(lowerConstants(source), observe); }
function nativeModules(source, sources, observe) { return nativeIR(lowerModules(source,sources), observe); }
module.exports = { native, nativeConstants, nativeModules };
