'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { run } = require('../runelle/pure');
const { emitPure } = require('./pure');

const step = 'fn step(x:Int,i:Int)->Int{return x} return repeat(';
const cases = [
  [fs.readFileSync('sum.runelle','utf8'), 10],
  ['return if not(false) { eq(div(-7,2),-3) } else { eq(div(1,0),0) }', true],
  ['return sub(-2147483648,0)', -2147483648],
  ['return add(2147483647,1)', 'Overflow'],
  ['return mul(65536,65536)', 'Overflow'],
  ['return div(-2147483648,-1)', 'Overflow'],
  ['return add(div(0,0),add(2147483647,1))', 'Division'],
  [step + '9997,42,step)', 42],
  [step + '9998,42,step)', 'Limit'],
  [step + '-1,42,step)', 'Limit'],
  [step + '10000,42,step)', 'Limit'],
  [step + '10001,div(1,0),step)', 'Division'],
];
for (const [bad,code] of [
  ['return if true { 1 } else { false }','Type'],
  ['return 2147483648','Range'],
  ['fn f(x:Int,x:Int)->Int{return x} return 1','Duplicate'],
  ['fn f()->Int{return f()} return 1','Unknown'],
  ['fn f(x:Int)->Int{return x} return f()','Type'],
  [step + '2,true,step)','Type'],
  ['return add(true,2)','Type'],
  ['return 0 job','Syntax'],
]) {
  for (const target of [run,emitPure])
    assert.throws(() => target('program ' + bad), e => e.detail?.code === code && e.detail.line === 1);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(),'runelle-pure-'));
try {
  const invoke = (cmd,args) => execFileSync(cmd,args,{ cwd:dir, timeout:30000, windowsHide:true });
  const flags = ['--edition=2021','-Dwarnings','-Ccodegen-units=1','pure.rs'];
  for (const [text,expected] of cases) {
    const source = text.startsWith('program') ? text : 'program ' + text;
    if (typeof expected === 'string') assert.throws(() => run(source), e => e.detail?.code === expected);
    else assert.equal(run(source),expected);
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
