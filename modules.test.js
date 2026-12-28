'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { parse, run } = require('./runelle/pure');
const { verify } = require('./runelle/verify');
const { replay } = require('./runelle/replay');
const { emitPure } = require('./compiler/pure');
const read = name => fs.readFileSync('examples/modules/' + name + '.runelle','utf8');
const [main,math,score] = ['main','arithmetic','scoring'].map(read);
const exec = (entry,...libs) => run(entry,undefined,libs);
function reject(code,entry,...libs) {
  assert.throws(() => exec(entry,...libs), e => e.detail?.code === code);
}
assert.equal(exec(main,math,score),41);
assert.equal(exec(main,score,math),41);
const shared = 'program import scoring.score import arithmetic.scale return add(score(2,false),scale(3))';
assert.equal(exec(shared,score,math),10);
assert.equal(exec('program import arithmetic.scale fn twice(x:Int)->Int{return 0} return scale(2)',math),4);
assert.equal(run('program input Bytes import arithmetic.scale return scale(byte(input(),0))',
  Buffer.from([9]),[math]),18);
const simple = 'program import a.f return f()';
const lib = 'module a export fn f()->Int{return 7}';
assert.equal(exec(simple,lib),7);
reject('MissingModule',simple);
reject('MissingModule',main,score);
assert.throws(() => parse(main,[score]),e => e.detail.module === 'scoring' &&
  e.detail.reference === 'arithmetic.scale' && e.detail.line === 2);
reject('PrivateExport','program import arithmetic.twice return 1',math);
reject('PrivateExport','program import scoring.scale return 1',score,math);
reject('MissingExport','program import arithmetic.nope return 1',math);
reject('Unknown','program import arithmetic.scale return twice(1)',math);
reject('DuplicateModule',simple,lib,lib);
reject('DuplicateImport','program import a.f import b.f return f()',lib,lib.replace('module a','module b'));
const duplicate = 'program\nimport a.f\nimport b.\nf\nreturn f()';
assert.throws(() => parse(duplicate,[lib,lib.replace('module a','module b')]),
  e => e.detail?.code === 'DuplicateImport' && e.detail.line === 4);
reject('Syntax','program import a.f as renamed return renamed()',lib);
reject('Duplicate','program import a.f fn f()->Int{return 1} return 0',lib);
reject('Duplicate',simple,lib+' export fn f()->Int{return 8}');
const cycle = (from,line) => e => e.detail?.code === 'ModuleCycle' &&
  e.detail.module === from && e.detail.reference === 'a.f' && e.detail.line === line;
assert.throws(() => parse(simple,['module a\nimport a.f\nexport fn f()->Int{return 1}']),cycle('a',2));
assert.throws(() => parse(simple,[
  'module a\nimport b.g\nexport fn f()->Int{return g()}',
  'module b\n\nimport a.f\nexport fn g()->Int{return f()}',
]),cycle('b',3));
reject('ModuleHeader',simple,'module ./a');
reject('UnusedModule',simple,lib,math);
reject('Type',main.replace('true','42'),score,math);
reject('ExportType',simple,'module a struct S(x:Int) export fn f()->S{return S(1)}');
reject('Source',simple,lib.padEnd(8193));
reject('ModuleLimit',simple, ...Array(17).fill(lib));
const chain = Array.from({length:16},(_,i) => 'module m'+i+
  (i===15 ? ' export fn x15()->Int{return 1}' :
    ' import m'+(i+1)+'.x'+(i+1)+' export fn x'+i+'()->Int{return x'+(i+1)+'()}'));
const start = 'program import m0.x0 return x0()';
assert.equal(exec(start,...chain),1);
const padded = chain.map(s => s.padEnd(2046));
assert.equal(exec(start.padEnd(32),...padded),1);
reject('ModuleLimit',start.padEnd(33),...padded);
// Heights: leaf body 32, imported call 33, wrapper body 63, entry call 64.
const wrap = (n,expr) => 'not('.repeat(n) + expr + ')'.repeat(n);
const deep = [
  'module leaf export fn bit()->Bool{return ' + wrap(31,'true') + '}',
  'module a import leaf.bit export fn f()->Bool{return ' + wrap(30,'bit()') + '}',
];
assert.equal(parse(simple,deep).root.height,64);
assert.equal(exec(simple,...deep),false);
reject('Limit','program import a.f return not(f())',...deep);
const work = n => 'module a fn step(x:Int,i:Int)->Int{return x} export fn f()->Int{return repeat('+n+',7,step)}';
assert.equal(exec(simple,work(9996)),7);
reject('Limit',simple,work(9997));
const storage = 'module a collection N(Int,64) fn step(xs:N,i:Int)->N{return xs.push(i)} ' +
  'export fn f(n:Int)->Int{return repeat(n,N(),step).size()}';
assert.equal(exec('program import a.f return add(f(64),f(63))',storage),127);
reject('Storage','program import a.f return add(f(64),f(64))',storage);
for (const source of [main,math]) {
  for (const target of [verify, s => replay(s,[]), emitPure])
    assert.throws(() => target(source), e => e.detail?.code === 'UnsupportedModules');
}
console.log('Module checks passed');
