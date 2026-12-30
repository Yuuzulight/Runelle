'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { parse, run } = require('../../../runelle/pure');
const { lower, lowerModules, lowerModulesWithConstants } = require('../../scalar');
const { compile, compileModulesWithConstants } = require('../linux-x64');
const cases = require('./cases');
const fault = (fn,code) => assert.throws(fn, e => e.detail?.code === code,code);
const build = (entry, libs) => compileModulesWithConstants(entry,libs,'linux-x64');

test('old profiles stay closed and library order cannot change IR or ELF', () => {
  for (const {entry,libs,inline} of cases) {
    fault(() => lowerModules(entry,libs),'UnsupportedConstants');
    fault(() => compile(entry,'linux-x64'),'UnsupportedModules');
    for (const modules of [libs, [...libs].reverse()]) {
      assert.deepEqual(lowerModulesWithConstants(entry,modules),lower(inline));
      assert.deepEqual(build(entry,modules),compile(inline,'linux-x64'));
    }
  }
  assert.throws(() => build(cases[0].entry,[]),/Invalid module sources/);
  assert.throws(() => compileModulesWithConstants(cases[0].entry,cases[0].libs,'other'),/Unsupported target/);
});

test('module and initializer faults agree with the interpreter before emission', () => {
  const entry = 'system access A.value return invoke value()';
  const fn = 'export art value()->Int{return 3}';
  const unit = prefix => 'domain A ' + prefix + ' ' + fn;
  for (const [libs, code] of [
    [[unit('access B.next'), 'module B import A.value export fn next()->Int{return 0}'],'ModuleCycle'],
    [[unit('rune x:Int=if false {x} else {1};')],'ConstantCycle'],
    [[unit('rune x:Bool=1;')],'ConstantType'],
    [[unit('rune x:Int=div(1,0);')],'ConstantDivision'],
    [[unit('rune x:Int=add(2147483647,1);')],'ConstantOverflow'],
    [[unit('rune x:Int=value();')],'ConstantEffect'],
    [[unit('rune value:Int=7;')],'Duplicate'],
    [[unit('access B.other rune other:Int=2;'), 'module B export fn other()->Int{return 1}'],'Duplicate'],
    [[unit('access B.other')],'MissingModule'],
    [[unit(''),unit('')],'DuplicateModule'],
    [[unit(''),'module extra'],'UnusedModule'],
    [['domain A rune value:Int=1;'],'MissingExport'],
    [['domain A art value()->Int{return 0}'],'PrivateExport'],
    [['domain A rune x:Int=1; export art value()->Bool{return x}'],'Type'],
    [[unit(Array.from({length:33},(_,i) => 'rune k'+i+':Int=0;').join(' '))],'ConstantLimit'],
  ]) {
    fault(() => parse(entry,libs),code);
    fault(() => build(entry,libs),code);
  }
});

test('local runes do not enable aggregate exports, contracts or entry input', () => {
  const entry = 'system access A.value return invoke value()';
  const local = 'domain A rune x:Int=2; ';
  const form = local+'form Item(n:Int) ';
  const libs = [form+'export art value()->Int{return generate Item(x).n}'];
  assert.equal(run(entry,undefined,libs),2);
  fault(() => build(entry,libs),'UnsupportedData');
  fault(() => parse(entry,[form+'export art value()->Item{return generate Item(x)}']),'ExportType');
  fault(() => build(entry,[local+'export art value()->Int geis true {return x}']),'UnsupportedContracts');
  fault(() => build(entry.replace('system','system input Bytes'),libs),'UnsupportedBytes');
});

test('stock CLI uses only the explicit library list', () => {
  const cli = (mode, ...names) => spawnSync(process.execPath, [require.resolve('../../../cli'),mode,
    ...names.map(name => path.join(__dirname,name+'.runelle'))], {encoding:'utf8',timeout:5000});
  for (const [mode,expected] of [['check-modules','OK'],['run-modules','47']]) {
    const result = cli(mode,'entry','rates','pricing');
    assert.equal(result.status,0,result.stderr);
    assert.equal(result.stdout,expected+'\n');
  }
  const missing = cli('run-modules','entry','pricing');
  assert.equal(missing.status,1);
  assert.match(missing.stderr,/MissingModule Pricing line 2 rates.scale/);
});
