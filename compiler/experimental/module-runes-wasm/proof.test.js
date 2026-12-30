'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {run} = require('../../../runelle/pure');
const {compileSource} = require('../typed-wasm');
const {compileModulesWithConstants} = require('./index');
const historical = require('../module-runes/cases');
const target = 'wasm32-unknown-unknown';
const build = (entry, libs) => compileModulesWithConstants(entry, libs, target);
const codes = {Overflow:2147483648n, Division:2147483649n, Limit:2147483650n};

// Independent fixture ABI. All vector lengths and indices here fit one byte.
// Each frame takes fuel plus its i32 arguments. The final wrapper takes none.
function inspect(bytes, arities) {
  assert(bytes.length <= 65536 && WebAssembly.validate(bytes));
  const entry = arities.length;
  const counts = [...arities.map(n => n + 1), 1, 0];
  const section = (id, data) => [id, data.length, ...data];
  const prefix = Buffer.from([
    0,97,115,109,1,0,0,0,
    ...section(1,[counts.length,...counts.flatMap(n => [0x60,n,...Array(n).fill(0x7f),1,0x7e])]),
    ...section(3,[counts.length,...counts.keys()]),
    ...section(7,[2,7,...Buffer.from('execute'),0,entry+1,7,...Buffer.from('observe'),0,entry]),
    10,
  ]);
  assert.deepEqual(bytes.subarray(0,prefix.length),prefix);
  let pos = prefix.length, size = 0;
  for (let shift = 0; ; shift += 7) {
    assert(shift <= 14 && pos < bytes.length);
    const b = bytes[pos++];
    size += (b & 127) << shift;
    if (!(b & 128)) break;
  }
  assert.equal(pos + size,bytes.length);
  assert.equal(bytes[pos],counts.length);
  const module = new WebAssembly.Module(bytes);
  assert.deepEqual(WebAssembly.Module.imports(module),[]);
  return module;
}

const libs = [
  'module A const n:Int=0; fn f()->Int{return div(1,n)} export fn left()->Int{return f()}',
  'module B const n:Int=2147483647; fn f()->Int{return add(n,1)} export fn right()->Int{return f()}',
];
const control = 'program fn a()->Int{return div(1,0)} fn b()->Int{return a()} ' +
  'fn c()->Int{return add(2147483647,1)} fn d()->Int{return c()} ';
const imports = 'program import A.left import B.right ';
const fixtures = [
  {...historical[0], arities:[1,1], cost:9},
  {...historical[1], arities:[1], cost:7},
  {...historical[2], arities:[1], cost:5},
  {entry:imports+'return add(left(),right())', libs, inline:control+'return add(b(),d())',
    arities:[0,0,0,0], cost:6, want:'Division'},
  {entry:imports+'return add(right(),left())', libs, inline:control+'return add(d(),b())',
    arities:[0,0,0,0], cost:6, want:'Overflow'},
];

for (const {entry,libs,inline,want,cost,arities} of fixtures) {
  test(entry.trim()+' => '+want, () => {
    if (typeof want === 'string')
      assert.throws(() => run(entry,undefined,libs), e => e.detail?.code === want);
    else assert.equal(run(entry,undefined,libs),want);
    const out = build(entry,libs);
    assert.equal(out.type,typeof want === 'boolean' ? 'Bool' : 'Int');
    assert.deepEqual(out,build(entry,[...libs].reverse()));
    assert.deepEqual(out,compileSource(inline,target));
    const api = new WebAssembly.Instance(inspect(out.bytes,arities)).exports;
    const raw = typeof want === 'string' ? codes[want] : BigInt(want);
    assert.equal(api.execute(),raw);
    // Hand-count visited expressions through the result or first fault.
    for (let fuel = 0; fuel <= 10000; fuel++) {
      const expected = fuel < cost ? codes.Limit << 16n : (raw << 16n) + BigInt(fuel-cost);
      assert.equal(api.observe(fuel),expected,'fuel '+fuel);
    }
    for (const fuel of [-1,10001]) assert.equal(api.observe(fuel),codes.Limit << 16n);
    assert.equal(api.execute(),raw);
  });
}

test('link and initializer errors precede emission', () => {
  const entry = 'program import A.left return left()';
  const fn = 'export fn left()->Int{return 1}';
  for (const [units,code] of [
    [[libs[1]],'MissingModule'],
    [[libs[0],libs[0]],'DuplicateModule'],
    [libs,'UnusedModule'],
    [['module A fn left()->Int{return 1}'],'PrivateExport'],
    [['module A const left:Int=1;'],'MissingExport'],
    [['module A import B.right '+fn,'module B import A.left export fn right()->Int{return 1}'],'ModuleCycle'],
    [['module A const x:Int=if false {x} else {1}; '+fn],'ConstantCycle'],
    [['module A const x:Bool=1; '+fn],'ConstantType'],
    [['module A import B.right const x:Int=right(); '+fn,libs[1]],'ConstantEffect'],
    [['module A const x:Int=div(1,0); '+fn],'ConstantDivision'],
    [['module A const x:Bool=true; export fn left()->Int{return x}'],'Type'],
    [['domain A form X(x:Int) export art left()->Int{return 1}'],'UnsupportedData'],
    [['domain A export art left()->Int geis true {return 1}'],'UnsupportedContracts'],
  ]) assert.throws(() => build(entry,units), e => e.detail?.code === code,code);
  assert.throws(() => build('program return 1',[]),/Invalid module sources/);
  assert.throws(() => compileSource(entry,target),e => e.detail?.code === 'UnsupportedModules');
  assert.throws(() => compileModulesWithConstants(entry,libs,'linux-x64'),/Unsupported Wasm/);
  const many = Array.from({length:7},(_,i) => 'fn a'+i+'()->Int{return 1}').join(' ');
  assert.throws(() => build(entry,['module A '+many+' '+fn]),/eight functions/);
});

test('ABI check rejects a valid module with an extra custom section', () => {
  const {bytes} = build(historical[0].entry,historical[0].libs);
  const extra = Buffer.concat([bytes,Buffer.from([0,1,0])]);
  assert(WebAssembly.validate(extra));
  assert.throws(() => inspect(extra,[1,1]),assert.AssertionError);
  assert.throws(() => inspect(bytes,[1,0]),assert.AssertionError);
});
