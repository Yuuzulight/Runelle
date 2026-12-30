'use strict';
const assert = require('node:assert/strict');
const {parse,evaluate,run} = require('../../../runelle/pure');
const {fromScalarIR} = require('../../../ir/schema');
const {evaluateModule} = require('../../../ir/evaluator');
const {lowerModulesWithConstants} = require('../../scalar');
const {bindModule16,compileModule16} = require('../typed-wasm');
const {select} = require('./checked');
const tags = new Map([['Overflow',2147483648],['Division',2147483649],['Limit',2147483650]]);
const packed = (word,left) => (BigInt(word)<<16n)|BigInt(left);

function compare({entry,libs,cases,model}) {
  const {root} = parse(entry,libs);
  const mod = fromScalarIR(lowerModulesWithConstants(entry,libs));
  const {fnIndex,argumentsFor} = select(entry,libs);
  const invoke = bindModule16(entry,libs);
  const reversed = bindModule16(entry,[...libs].reverse());
  const {bytes} = compileModule16(entry,libs,'wasm32-unknown-unknown');
  const stock = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
  assert.deepEqual(Object.keys(stock),['execute','observe']);
  const [example,cost] = model(...cases[0]);
  assert.equal(Number(run(entry,undefined,libs)),example);
  assert.equal(stock.execute(),BigInt(example));
  assert.equal(stock.observe(10000),packed(example,10000-cost-1-cases[0].length));

  const rows = [];
  for (const values of cases) {
    const args = argumentsFor(values,10000);
    const [result,visits] = model(...values);
    const expected = visits>10000 ? 'Limit' : result;
    const evalSource = ()=>evaluate(root.fn.body,args);
    if (typeof expected==='string') assert.throws(evalSource,e=>e.detail?.code===expected);
    else assert.equal(evalSource(),expected);
    const cuts = new Set([0,1,9999,10000]);
    if (visits<=10000) for (let i=2;i<=visits+1;i++) cuts.add(i);
    for (const fuel of cuts) {
      const outcome = visits>fuel ? 'Limit' : result;
      const left = Math.max(0,fuel-visits);
      const word = tags.get(outcome) ?? outcome;
      const ir = evaluateModule(mod,{fnIndex,args,fuel});
      assert.equal(ir.ok ? ir.raw : ir.fault,outcome);
      assert.equal(ir.fuelRemaining,left);
      assert.equal(invoke(values,fuel),packed(word,left));
      assert.equal(reversed(values,fuel),packed(word,left));
      rows.push({args,fuel,word,left});
    }
  }
  return {mod,fnIndex,rows};
}
module.exports = {compare};
