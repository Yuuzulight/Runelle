'use strict';
// Diagnostic only. No new program input operation or executable loader.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {parse,run,parseScalarBytesV1} = require('../../../runelle/pure');
const {lowerModulesWithConstants} = require('../../scalar');
const {fromScalarIR} = require('../../../ir/schema');
const {validateModule} = require('../../../ir/validator');
const {moduleInput} = require('../form-ir');
const {buildModule16Image} = require('../typed-slots/image');
const {graphs16} = require('./graphs');
const {entry,libs} = [...graphs16()].find(g => g.name==='5-3-2-int');
const dynamic = 'program input Bytes import Left.west import Right.east '+
  'return add(sub(west(),east()),byte(input(),0))';
const fault = (fn,code) => assert.throws(fn,e => e.detail?.code===code,code);

test('existing interpreter can consume a byte-derived Int on the same diamond', () => {
  assert.equal(run(entry,undefined,libs),-15);
  fault(() => run(entry,Buffer.of(1),libs),'UnexpectedInput');
  fault(() => parse('program input Int return 1'),'Syntax');
  for (const n of [0,1,15,127,128,255])
    assert.equal(run(dynamic,Buffer.of(n),libs),n-15);
  assert.equal(run(dynamic,Buffer.alloc(256,255),libs),240);
  for (const [value,code] of [[undefined,'MissingInput'],[15,'InputType'],
    [Buffer.alloc(0),'Bounds'],[Buffer.alloc(257),'InputLimit']])
    fault(() => run(dynamic,value,libs),code);
});

test('current compilers reject the combination before any link', () => {
  fault(() => lowerModulesWithConstants(dynamic,libs),'UnsupportedBytes');
  fault(() => parseScalarBytesV1(dynamic),'UnsupportedModules');
  assert.throws(() => moduleInput.lower(JSON.stringify([dynamic,libs])),
    e => e.detail?.code==='UnsupportedConstants' && e.detail.module==='Seed');
  const mod = fromScalarIR(lowerModulesWithConstants(entry,libs));
  assert.equal(mod.functions.length,16);
  validateModule(mod);
  mod.functions[mod.entry].params.push({name:'x',type:'Int'});
  assert.throws(() => validateModule(mod),
    e => e.code==='INVALID_CONTROL_FLOW' && /zero parameters/.test(e.message));
});

if (process.platform==='linux' && process.arch==='x64') {
  test('image API rejects input declarations and an additional host argument', () => {
    fault(() => buildModule16Image(dynamic,libs,'linux-x64'),'UnsupportedBytes');
    assert.throws(() => buildModule16Image(entry,libs,'linux-x64',15),/Invalid compiler options/);
  });
}
