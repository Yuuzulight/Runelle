'use strict';

// Installed only by stage.js --linux-image as the Linux statistics adapter.
// Exact #221 ELF, independently reproduced with GNU binutils 2.44.
// Never take an executable path, digest or build options from the caller.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const size = 15376;
function verify(image) {
  if (image.length !== size || createHash('sha256').update(image).digest('hex') !==
      'c1939e10fabfa5881a97bed67b14f0036802dfe73ecc842ec6826cee3e3071a1')
    throw Error('NativeVerification');
}

function readImage() {
  // Open a single regular file without following a final symlink or blocking
  // on a FIFO. Retain only a bounded private copy, never execute this path.
  const file = path.join(__dirname,'statistics-linux.bin');
  const image = Buffer.alloc(size);
  let fd;
  try {
    fd = fs.openSync(file,fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.size !== size ||
        fs.readSync(fd,image,0,size,0) !== size) throw Error('NativeVerification');
    verify(image);
    return image;
  } catch { throw Error('NativeVerification'); }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

function runStatistics(sources,input) {
  if (process.platform !== 'linux' || process.arch !== 'x64') throw Error('UnsupportedTarget');
  if (process.env.RUNELLE_LINK || process.env.RUNELLE_KERNEL32) throw Error('UnsupportedToolchainOverride');
  // The unmodified source backend is staged next to this adapter. Its
  // preparation and complete result check do not invoke the build tools.
  const { prepare, result } = require('./statistics-linux-source');
  const { object, owned, expected } = prepare(sources,input);
  const image = readImage();
  const offset = 4096 + 0x5e0;
  const code = image.subarray(offset,4096+10350);
  require('./form-object-check').validate(object,code);
  const cwd = fs.mkdtempSync('/tmp/runelle-statistics-');
  try {
    const app = path.join(cwd,'app');
    fs.writeFileSync(app,image,{flag:'wx',mode:0o500});
    verify(fs.readFileSync(app));
    let record;
    try {
      record = execFileSync(app,[],{cwd,env:{},input:owned,timeout:5000,maxBuffer:1024,
        stdio:['pipe','pipe','pipe']});
    } catch { throw Error('NativeExecution'); }
    return result(record,expected);
  } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
}
module.exports = { verify, runStatistics };
