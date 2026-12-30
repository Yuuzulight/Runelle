'use strict';
const assert = require('node:assert/strict');
const {run,parse} = require('../../../runelle/pure');
const {lowerModulesWithConstants} = require('../../scalar');
const linux = require('../typed-slots/source').compileModulesWithConstants;
const wasm = require('../module-runes-wasm').compileModulesWithConstants;
const {graph} = require('./graphs');
const elf = (entry,libs) => linux(entry,libs,'linux-x64');
const web = (entry,libs) => wasm(entry,libs,'wasm32-unknown-unknown');

const elf16 = (entry,libs) => require('../typed-slots/source').compileModule16(entry,libs,'linux-x64');
const web16 = (entry,libs) => require('../typed-wasm').compileModule16(entry,libs,'wasm32-unknown-unknown');

function refusals(wide=false) {
  const targets = wide ? [elf16,web16] : [elf,web];
  const {entry,libs} = graph(0,0,0,'int');
  const [seed,a,b,l,r] = libs;
  for (const [root,units,code,reference] of [
    [entry,[a,b,l,r],'MissingModule','Seed.seed'],
    [entry,[seed,a,l,r],'MissingModule','tax.rate'],
    ['program import A.f return 1',['module A import B.f','module B export fn f()->Int{return 1}'],
      'PrivateExport','A.f'],
    [entry,[seed,a,b,l,r,seed],'DuplicateModule'],
    [entry,[seed,a,b,l,r,'module Spare'],'UnusedModule'],
    ['program import Tax.rate import tax.rate return rate()',[seed,a,b],'DuplicateImport'],
    ['program import Tax.rate import Tax.rate return rate()',[seed,a],'DuplicateImport'],
    ['program import Seed.n return 1',[seed],'MissingExport','Seed.n'],
    ['program import Seed.secret return 1',['domain Seed art secret()->Int{return 0}'],'PrivateExport','Seed.secret'],
    [entry,['domain Seed access Right.east export art seed()->Int{return 6}',a,b,l,r],'ModuleCycle','Seed.seed'],
    [entry,['domain Seed rune n:Int=n; export art seed()->Int{return n}',a,b,l,r],'ConstantCycle'],
    [entry,['domain Seed rune n:Bool=6; export art seed()->Int{return 6}',a,b,l,r],'ConstantType'],
    [entry,['domain Seed export art seed()->Bool{return true}',a,b,l,r],'Type'],
    [entry,[seed,a,b,'domain Left access Tax.rate rune rate:Int=2; export art west()->Int{return 1}',r],'Duplicate'],
  ]) {
    for (const fn of [parse,...targets]) for (const order of [units,[...units].reverse()]) {
      assert.throws(() => fn(root,order),e => e.detail?.code===code &&
        (!reference || e.detail.reference===reference),code);
    }
  }
  // Function identity is preserved, but this scalar profile grants no
  // cross-module nominal data type even when both units use the same name.
  const boxed = ['domain A form Box(n:Int) export art f()->Box{return generate Box(1)}'];
  const root = 'system access A.f form Box(n:Int) return 1';
  assert.throws(() => parse(root,boxed),e => e.detail?.code==='ExportType');
  for (const fn of targets) {
    assert.throws(() => fn(root,boxed),e => e.detail?.code==='UnsupportedData');
    assert.throws(() => fn(entry,[]),/Invalid module sources/);
  }
  if (wide) return;
  assert.throws(() => linux(entry,libs,'darwin-x64'),/Requires Linux/);
  const big = graph(3,0,0,'int');
  assert.equal(run(big.entry,undefined,big.libs),big.want);
  for (const fn of [elf,web]) assert.throws(() => fn(big.entry,big.libs),/eight functions/);
}

function check({entry,libs,want,edges},wide=false) {
  const [nativeBuild,webBuild] = wide ? [elf16,web16] : [elf,web];
  if (wide) for (const legacy of [elf,web])
    assert.throws(() => legacy(entry,libs),/eight functions/);
  if (typeof want==='string') assert.throws(() => run(entry,undefined,libs),e => e.detail?.code===want);
  else assert.equal(run(entry,undefined,libs),want);
  const ir = lowerModulesWithConstants(entry,libs);
  const calls = ([op,,id,args]) => [...(op==='call'?[id]:[]),...args.flatMap(calls)];
  assert.deepEqual(ir.map(([, ,body]) => calls(body)),edges);
  const native = nativeBuild(entry,libs), direct = webBuild(entry,libs);
  assert.equal(direct.type,typeof want==='boolean'?'Bool':'Int');
  assert.equal(native.type,direct.type);
  for (let i=0;i<libs.length;i++) {
    const order = libs.slice(i).concat(libs.slice(0,i)).reverse();
    assert.deepEqual(lowerModulesWithConstants(entry,order),ir);
    assert.deepEqual(nativeBuild(entry,order),native);
    assert.deepEqual(webBuild(entry,order),direct);
  }
  return {ir,object:native.object,bytes:direct.bytes};
}
module.exports = {refusals,check};
