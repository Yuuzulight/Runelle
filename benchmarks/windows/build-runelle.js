'use strict';
// Trusted repository fixture only. Emit and link using the same scalar
// native path as compiler/native.js, but retain the PE for standalone timing.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { lower } = require('../../compiler/scalar');
const { object } = require('../../compiler/x64');
const { emitPure } = require('../../compiler/pure');

const [mode, sourcePath, outPath] = process.argv.slice(2);
if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Requires Windows x64');
if (!['native', 'wasm'].includes(mode) || !sourcePath || !outPath) throw new Error('Usage: node build-runelle.js native|wasm INPUT OUTPUT');
const source = fs.readFileSync(sourcePath, 'utf8');
const output = path.resolve(outPath);
const cwd = path.dirname(output);
const options = { cwd, windowsHide: true, timeout: 30000, stdio: 'inherit' };
if (mode === 'native') {
  if (!process.env.RUNELLE_LINK || !process.env.RUNELLE_KERNEL32) throw new Error('Resolve RUNELLE_LINK and RUNELLE_KERNEL32 first');
  fs.writeFileSync(path.join(cwd, 'main.obj'), object(lower(source)));
  execFileSync(process.env.RUNELLE_LINK, ['/nologo','/nodefaultlib','/entry:start','/subsystem:console',
    '/machine:x64','/incremental:no','/Brepro','/WX','/out:' + output,'main.obj',process.env.RUNELLE_KERNEL32], options);
} else {
  const rs = path.join(cwd, 'pure.rs');
  fs.writeFileSync(rs, emitPure(source));
  execFileSync('rustc', ['--edition=2021','-Dwarnings','-Ccodegen-units=1','-Copt-level=3',
    '--target=wasm32-unknown-unknown','--crate-type=cdylib','-Clink-arg=--threads=1','-Cpanic=abort',
    '-o',output,rs], options);
}
