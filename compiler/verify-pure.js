'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { run } = require('../runelle/pure');
const { emitPure } = require('./pure');

const direct = process.argv.includes('--native') ? [require('./native').native] : [];
const { cases, invalid } = require('./scalar-cases');
for (const [bad,code] of invalid) {
  for (const target of [run,emitPure,...direct])
    assert.throws(() => target('program ' + bad), e => e.detail?.code === code && e.detail.line === 1);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(),'runelle-pure-'));
try {
  const invoke = (cmd,args) => execFileSync(cmd,args,{ cwd:dir, timeout:30000, windowsHide:true });
  const flags = ['--edition=2021','-Dwarnings','-Ccodegen-units=1','pure.rs'];
  for (const [text,expected] of cases) {
    const source = text.startsWith('program') ? text : 'program ' + text;
    for (const target of [run,...direct]) {
      if (typeof expected === 'string') assert.throws(() => target(source), e => e.detail?.code === expected);
      else assert.equal(target(source),expected);
    }
    const raw = BigInt(({Overflow:2147483648,Division:2147483649,Limit:2147483650})[expected] ?? expected);
    const rust = emitPure(source);
    assert.equal(emitPure(source),rust);
    fs.writeFileSync(path.join(dir,'pure.rs'),rust);
    invoke('rustc',[...flags,'-o','pure.exe']);
    assert.equal(BigInt(invoke(path.join(dir,'pure.exe'),[]).toString().trim()),raw);
    invoke('rustc',[...flags,'--target=wasm32-unknown-unknown','--crate-type=cdylib',
      '-Clink-arg=--threads=1','-Cpanic=abort','-o','pure.wasm']);
    const mod = new WebAssembly.Module(fs.readFileSync(path.join(dir,'pure.wasm')));
    assert.deepEqual(WebAssembly.Module.imports(mod),[]);
    const instance = new WebAssembly.Instance(mod);
    assert.equal(instance.exports.execute(),raw);
    assert.equal(instance.exports.execute(),raw);
  }
  console.log('Pure parity passed', cases.length);
} finally {
  fs.rmSync(dir,{recursive:true,force:true});
}
