'use strict';
// Opt-in only. No paths, programs, binaries or compiler flags from arguments.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {execFileSync,spawnSync} = require('node:child_process');
const {run} = require('../../../runelle/pure');
const {lower} = require('../../scalar');
const {object} = require('../../x64');
const {emitPure} = require('../../pure');
const {generate,seeds} = require('./generate');
const [mode,backend,...extra] = process.argv.slice(2);
assert(['quick','extended'].includes(mode) && !extra.length &&
  [undefined,'--win64','--wasm'].includes(backend), 'quick|extended [--win64|--wasm]');
const windows = backend === '--win64';
if (windows) assert.equal(process.platform+'-'+process.arch,'win32-x64');
const root = path.resolve(__dirname,'../../..');
const hash = data => createHash('sha256').update(data).digest('hex');
const rows = (mode === 'quick' ? seeds.slice(0,1) : seeds).flatMap(generate);
assert.equal(new Set(rows.flatMap(r=>[r.classic,r.themed])).size,rows.length*2);
const pins = {
  quick: 'ab0f974996c5ca920f0f8e6b1ac8349299dca62bde1ce378e1bed20c0d014736',
  extended: '304daaaddc85263854c8be74f7eefc21a1517cdc1f66cfdce3564337d9dc865f'
};
function outcome(fn) {
  try { return fn(); }
  catch (e) {
    if (!e.detail?.code) throw e;
    return e.detail.code;
  }
}
const tally = {sources:0,cli:0,refused:0,unsupported:0,compiled:0,native:0,wasm:0};
const prepared = [];
for (const row of rows) {
  const {seed,name,classic,themed,refuse,unsupported,want} = row;
  const label = seed.toString(16)+'/'+name;
  const error = refuse ?? unsupported;
  const sources = [classic,themed];
  for (const s of sources) {
    assert.equal(outcome(()=>run(s)),refuse ?? want,label+'\n'+s);
    tally.sources++;
    if (error) {
      for (const emit of [emitPure,lower]) assert.throws(()=>emit(s),e=>e.detail?.code===error,label);
      tally[refuse?'refused':'unsupported']++;
    }
  }
  if (error) continue;
  const rust = emitPure(classic), bytes = object(lower(classic));
  assert.equal(emitPure(themed),rust,label);
  assert.deepEqual(object(lower(themed)),bytes,label);
  tally.compiled+=2;
  prepared.push([hash(rust),hash(bytes)]);
}
// Pin the input and expected outcomes plus both emitter outputs before
// invoking any backend. No cached executable or module is accepted.
const digest = hash(JSON.stringify([rows,prepared]));
assert.equal(digest,pins[mode],'Corpus or emitter drift');
const cwd = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'scalar-conformance-'));
function cli(command,s,want) {
  const file = path.join(cwd,'case.runelle');
  fs.writeFileSync(file,s);
  const r = spawnSync(process.execPath,['cli.js',command,file,'--format=json'],
    {cwd:root,encoding:'utf8',timeout:30000,windowsHide:true});
  if (r.error) throw r.error;
  const fault = typeof want==='string';
  assert.equal(r.status,fault?1:0,r.stdout+r.stderr);
  assert.equal(r.stderr,'');
  const out = JSON.parse(r.stdout);
  assert.equal(out.command,command==='invoke'?'run':command);
  assert.equal(out.exitCode,r.status);
  assert.equal(out.ok,!fault);
  assert.equal(fault?out.diagnostic.code:out.result,want);
  tally.cli++;
}
function wasm(source,want) {
  fs.writeFileSync(path.join(cwd,'pure.rs'),emitPure(source));
  execFileSync('rustc',['--edition=2021','-Dwarnings','-Ccodegen-units=1','pure.rs',
    '--target=wasm32-unknown-unknown','--crate-type=cdylib','-Clink-arg=--threads=1',
    '-Cpanic=abort','-o','pure.wasm'],{cwd,timeout:30000,windowsHide:true});
  const bytes = fs.readFileSync(path.join(cwd,'pure.wasm'));
  fs.unlinkSync(path.join(cwd,'pure.wasm'));
  const mod = new WebAssembly.Module(bytes);
  assert.deepEqual(WebAssembly.Module.imports(mod),[]);
  const instance = new WebAssembly.Instance(mod);
  const raw = BigInt(({Overflow:2147483648,Division:2147483649,Limit:2147483650})[want] ?? want);
  for (let i=0;i<2;i++) assert.equal(instance.exports.execute(),raw);
  tally.wasm++;
}
try {
  for (const [index,row] of rows.entries()) {
    const {seed,name,classic,themed,want,refuse,unsupported} = row;
    try {
      // Both spellings have byte-identical compiler outputs. Alternate the
      // one that reaches the actual toolchain to keep extended runs small.
      const source = index%2 ? classic : themed;
      if (!backend) {
        cli('run',classic,refuse ?? want);
        cli('invoke',themed,refuse ?? want);
      } else if (windows) {
        cli('native',source,refuse ?? unsupported ?? want);
        if (!refuse && !unsupported) tally.native++;
      } else if (!refuse && !unsupported) wasm(source,want);
    } catch (e) {
      console.error(seed.toString(16),name,classic,themed);
      throw e;
    }
  }
  console.log(JSON.stringify({mode,digest,...tally}));
} finally { fs.rmSync(cwd,{recursive:true,force:true}); }
