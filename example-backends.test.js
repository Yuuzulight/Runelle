'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { run } = require('./runelle/pure');
const { lower, verify } = require('./compiler/scalar');
const { emitPure } = require('./compiler/pure');
const { emitRust } = require('./compiler/aot');
const { verify: prove } = require('./runelle/verify');
const { replay } = require('./runelle/replay');
const controls = require('./examples/system/scalar-cases');
const read = file => readFileSync(file,'utf8');

// Front-end checks only. The two executable harnesses consume the same rows.
for (const [source,expected] of controls) {
  if (expected === 'Overflow') assert.throws(() => run(source),e => e.detail?.code === expected);
  else assert.equal(run(source),expected);
  verify(lower(source));
  assert.match(emitPure(source),/pub extern "C" fn execute/);
}
console.log(controls.length,'scalar controls checked through lowering and emission');

const libraries = ['signed','decimal','scalar','ascii','bounds'].map(n => read('stdlib/'+n+'.runelle'));
const input = readFileSync('examples/system/decimal.txt');
const originals = [
  ['incantation',250,'UnsupportedData'],
  ['choose',250,'UnsupportedGenerics'],
  ['strongest',250,'UnsupportedTraits'],
  ['decimal','value=-42 width=3','UnsupportedModules'],
];
for (const [name,expected,code] of originals) {
  const source = read('examples/system/'+name+'.runelle');
  assert.equal(name === 'decimal' ? run(source,input,libraries) : run(source),expected);
  // Direct x64 lowering and shared native/Wasm Rust emission stop before build.
  for (const target of [lower,emitPure,prove,replay])
    assert.throws(() => target(source),e => e.detail?.code === code,name+' '+target.name);
  // The separate job compiler requires a job header before either target.
  assert.throws(() => emitRust(source),e => e.detail?.code === 'Syntax',name);
}
console.log(originals.length,'interpreter examples checked for expected refusals');
