'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { run } = require('../runelle/pure');
const { emitPure, emitPureConstants, emitPureModules } = require('./pure');
const { nativeConstants, nativeModules } = require('./native');
const constantCases = require('../examples/constants/compiled-cases');
const moduleCases = require('../examples/modules/compiled-cases');

const direct = process.argv.includes('--native') ? [require('./native').native] : [];
const useWasmtime = process.argv.includes('--wasmtime');
const { cases, invalid } = require('./scalar-cases');
const spellCases = require('../examples/system/spell-scalar-cases');
const weaveCases = require('../examples/system/weave-scalar-cases');
for (const [bad,code] of invalid) {
  for (const target of [run,emitPure,...direct])
    assert.throws(() => target('program ' + bad), e => e.detail?.code === code && e.detail.line === 1);
}

function remapArgs(dir) {
  const seen = new Set();
  const args = [];
  for (const candidate of [dir, fs.realpathSync(dir)]) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    args.push('--remap-path-prefix', candidate + '=/runelle');
  }
  return args;
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(),'runelle-pure-'));
try {
  const invoke = (cmd,args) => execFileSync(cmd,args,{ cwd:dir, timeout:30000, windowsHide:true });
  const flags = ['--edition=2021','-Dwarnings','-Ccodegen-units=1',...remapArgs(dir),'pure.rs'];
  for (const [label, controls] of [['Pure', cases], ['Spell alias pure', spellCases], ['Weave pure', weaveCases]]) {
    for (const [text,expected] of controls) {
      const source = /^(?:program|system)\b/.test(text) ? text : 'program ' + text;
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
      if (useWasmtime) {
        const wtOut = execFileSync('wasmtime', ['run', '--invoke', 'execute', path.join(dir, 'pure.wasm')],
          { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, windowsHide: true }).trim();
        assert.equal(BigInt(wtOut), raw);
      }
    }
    console.log(label + ' parity passed', controls.length, ...(useWasmtime ? ['wasmtime'] : []));
  }
  // Keep the existing corpus and controls unchanged. This distinct, explicit
  // profile checks equivalent inline literals through real target artifacts.
  for (const [label,controls,emit,execute] of [
    ['Compiled constant',constantCases,emitPureConstants,nativeConstants],
    ['Compiled module',moduleCases,
      (source,sources)=>emitPureModules(source,sources),
      (source,observe,sources)=>nativeModules(source,sources,observe)],
  ]) {
  for (const {name,source,sources,inline,expected} of controls) {
    const runExpected = target => {
      if (typeof expected === 'string')
        assert.throws(target,e=>e.detail?.code===expected,name);
      else assert.equal(target(),expected,name);
    };
    runExpected(()=>run(source,undefined,sources)); runExpected(()=>run(inline));
    if (direct.length) {
      let a,b;
      runExpected(()=>execute(source,(obj,pe)=>{a=[obj,pe]},sources));
      runExpected(()=>direct[0](inline,(obj,pe)=>{b=[obj,pe]}));
      assert.ok(a&&b,name); assert.deepEqual(a,b,name);
    }
    const raw=BigInt(({Overflow:2147483648,Division:2147483649,Limit:2147483650})[expected]??expected);
    const rust=emit(source,sources), control=emitPure(inline);
    assert.equal(rust,control,name);
    function build(text) {
      fs.writeFileSync(path.join(dir,'pure.rs'),text);
      invoke('rustc',[...flags,'-o','pure.exe']);
      assert.equal(BigInt(invoke(path.join(dir,'pure.exe'),[]).toString().trim()),raw,name);
      invoke('rustc',[...flags,'--target=wasm32-unknown-unknown','--crate-type=cdylib',
        '-Clink-arg=--threads=1','-Cpanic=abort','-o','pure.wasm']);
      const blob=fs.readFileSync(path.join(dir,'pure.wasm'));
      const mod=new WebAssembly.Module(blob);
      assert.deepEqual(WebAssembly.Module.imports(mod),[],name);
      const instance=new WebAssembly.Instance(mod);
      assert.equal(instance.exports.execute(),raw,name);
      assert.equal(instance.exports.execute(),raw,name);
      if (useWasmtime) {
        const out=execFileSync('wasmtime',['run','--invoke','execute',path.join(dir,'pure.wasm')],
          {cwd:dir,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:30000,windowsHide:true}).trim();
        assert.equal(BigInt(out),raw,name);
      }
      return blob;
    }
    // Rust text and Wasm bytes are deterministic; PE and COFF exact bytes
    // are checked separately on actual Windows. Rust host exe format can
    // carry platform linker metadata, so compare its result, not its bytes.
    assert.deepEqual(build(rust),build(control),name);
  }
  console.log(label+' parity passed',controls.length,...(useWasmtime?['wasmtime']:[]));
  }
} finally {
  fs.rmSync(dir,{recursive:true,force:true});
}
