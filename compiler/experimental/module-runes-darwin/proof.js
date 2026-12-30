'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {execFileSync,spawnSync} = require('node:child_process');
const {run} = require('../../../runelle/pure');
const {lower,lowerModulesWithConstants} = require('../../scalar');
const {fromScalarIR} = require('../../../ir/schema');
const {compile,compileModulesWithConstants} = require('../typed-slots/darwin-source');
const {checkObject,checkLinked} = require('../typed-slots/darwin-check');
const arm = require('../typed-slots/a64-source');
const {code,checkBridge} = require('../typed-slots/a64-check');
const {assembly} = require('../typed-slots/linux-assembly');
const cases = require('../module-runes-win64/cases');
const hash = b => require('node:crypto').createHash('sha256').update(b).digest('hex');
const pins = [
  'd1e65169a45a24c32b3b03186d9dee29a41ea9bf6587eec962cfba091cb95d37',
  'c45b8d4979e62780509fbd68911011381c6132ba9f8b40d96c469d0b956ad7fc',
  'a5a544f1ff750e4b15a42eb92788ba5484e9a39e8b960ec24589ba22928f0077',
  '5ad4a76782416b52ee74170dfbb7fa25ad5d48904cd10a8edcd1173e44ccd775',
  '03fbda8b04ffcb5ada4dc905d367c492f343a687b6873b6ec38bdb099685f276',
];
// GNU as encodes one unresolved call with the displacement at byte 53.
const bridge = Buffer.from('554889e55341544155415641574883ec0848c7c3f5ffffff49c7c4f4ffffff'+
  '49c7c5f3ffffff49c7c6f2ffffff49c7c7f1ffffffe800000000488d4c24304839cd752d4883fbf57527'+
  '4983fcf475214983fdf3751b4983fef275154983fff1750f4883c408415f415e415d415c5b5dc30f0b','hex');
const mac = process.platform==='darwin';
assert.equal(process.arch,'x64');
assert(mac || process.platform==='linux');
assert.deepEqual(process.argv.slice(2),[mac?'--darwin-x64':'--offline']);
assert.equal(cases.length,pins.length);
const target = 'darwin-x64';
const build = (entry,libs) => compileModulesWithConstants(entry,libs,target);
const cwd = fs.mkdtempSync(join(require('node:os').tmpdir(),'rn-module-'));
const read = name => fs.readFileSync(join(cwd,name));
const write = (name,b) => fs.writeFileSync(join(cwd,name),b);
const opts = {cwd,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},timeout:15000};
const tool = (name,...args) => execFileSync('/usr/bin/'+name,args,opts);
const clang = (arch,...args) => tool('xcrun','--sdk','macosx','clang','-arch',arch,
  '-mmacosx-version-min=11.0',...args);
function gnu(source) {
  write('ref.s',source);
  tool('as','--64','-o','ref.o','ref.s');
  tool('objcopy','-O','binary','-j','.text','ref.o','ref.bin');
  return read('ref.bin');
}
function cli(mode,args,want) {
  const r = spawnSync(process.execPath,[require.resolve('../../../cli'),mode,...args],
    {...opts,encoding:'utf8'});
  console.log(mode,r.status,(r.stdout+r.stderr).trim());
  assert.equal(r.status,want==='UnsupportedModules'?1:0);
  assert.equal((r.stdout+r.stderr).trim(),want);
}
function refusals() {
  const [entry,rates,pricing] = ['entry','rates','pricing'].map(n => join(__dirname,'../module-runes',n+'.runelle'));
  cli('check-modules',[entry,pricing,rates],'OK');
  cli('run-modules',[entry,rates,pricing],'47');
  cli('native',[entry],'UnsupportedModules');
  cli('build',[entry,join(cwd,'stock')],'UnsupportedModules');
  assert(!fs.existsSync(join(cwd,'stock')));
  const fn = 'export fn f()->Int{return 1}';
  for (const [libs,err] of [
    [['module A import B.g '+fn,'module B import A.f export fn g()->Int{return 1}'],'ModuleCycle'],
    [['module A const n:Int=n; '+fn],'ConstantCycle'],
    [['module A const n:Bool=1; '+fn],'ConstantType'],
    [['module A const f:Int=1;'],'MissingExport'],
    [['module A fn f()->Int{return 1}'],'PrivateExport'],
    [['module A const n:Bool=true; export fn f()->Int{return n}'],'Type'],
    [['domain A export art f()->Int geis true {return 1}'],'UnsupportedContracts'],
    [['domain A form X(n:Int) export art f()->Int{return 1}'],'UnsupportedData'],
  ]) assert.throws(() => build('program import A.f return f()',libs),e => e.detail?.code===err,err);
  assert.throws(() => build('program return 0',[]),/Invalid module sources/);
  assert.throws(() => compileModulesWithConstants(cases[0].entry,cases[0].libs,'darwin-arm64'),/darwin-x64/);
  assert.throws(() => build('system input Bytes access A.f return invoke f()',['module A '+fn]),
    e => e.detail?.code==='UnsupportedBytes');
}
function prepare() {
  const source = fs.readFileSync(join(__dirname,'bridge.s'));
  if (!mac) return assert.deepEqual(gnu(source),bridge);
  const sys = key => execFileSync('/usr/sbin/sysctl',['-in',key]).toString().trim();
  assert.equal(sys('machdep.cpu.vendor'),'GenuineIntel');
  assert(['','0'].includes(sys('sysctl.proc_translated')));
  write('bridge.s',source);
  clang('x86_64','-c','bridge.s','-o','bridge.o');
  write('arm-bridge.s',fs.readFileSync(join(__dirname,'../typed-slots/a64-bridge.s')));
  clang('arm64','-c','arm-bridge.s','-o','arm-bridge.o');
  checkBridge(read('arm-bridge.o'));
  write('host.c',`
#include <stdint.h>
#include <stdio.h>
typedef struct { int64_t word; uint64_t remaining; } Observation;
extern Observation probe(uint32_t);
int main(void) {
  for (uint32_t i=0; i<=10000; ++i) {
    Observation o=probe(i);
    if (fwrite(&o,sizeof o,1,stdout)!=1) return 1;
  }
  return fflush(stdout)!=0;
}`);
  clang('x86_64','-O2','-Wall','-Werror','-c','host.c','-o','host.o');
}
function replay(object,text,armSource,want,cost) {
  write('leaf.s',armSource);
  const assemble = () => {
    clang('arm64','-c','leaf.s','-o','leaf.o');
    return read('leaf.o');
  };
  const leaf = assemble();
  assert.deepEqual(assemble(),leaf);
  console.log('arm64 object only, text SHA256',hash(code(leaf,armSource)));

  write('slots.o',object);
  clang('x86_64','host.o','bridge.o','slots.o','-o','app');
  tool('codesign','--force','--sign','-','--timestamp=none','app');
  tool('codesign','--verify','--strict','app');
  assert.equal(tool('lipo','-archs','app').toString().trim(),'x86_64');
  const symbols = tool('nm','-g','app').toString();
  const address = name => {
    const hits = [...symbols.matchAll(new RegExp('^([0-9a-fA-F]+) T '+name+'$','gm'))];
    assert.equal(hits.length,1);
    return BigInt('0x'+hits[0][1]);
  };
  const callee = address('_runelle_slots'), caller = address('_probe');
  const relocated = Buffer.from(bridge);
  relocated.writeInt32LE(Number(callee-caller-57n),53);
  const image = read('app');
  checkLinked(image,callee,text);
  checkLinked(image,caller,relocated);
  assert.deepEqual(read('app'),image);
  const output = execFileSync(join(cwd,'app'),[],opts);
  assert.equal(output.length,16*10001);
  const word = want==='Overflow'?2147483648n:want==='Division'?2147483649n:BigInt(want);
  for (let i=0;i<=10000;i++) {
    assert.equal(output.readBigInt64LE(i*16),i<cost?2147483650n:word);
    assert.equal(output.readBigUInt64LE(i*16+8),BigInt(Math.max(0,i-cost)));
  }
  console.log('Intel result',output.readBigInt64LE(160000),'10001 observations',hash(output));
}
try {
  refusals();
  prepare();
  for (const [i,{entry,libs,inline,want}] of cases.entries()) {
    if (typeof want==='string') assert.throws(() => run(entry,undefined,libs),e => e.detail?.code===want);
    else assert.equal(run(entry,undefined,libs),want);
    const out = build(entry,libs);
    assert.deepEqual(out,build(entry,[...libs].reverse()));
    assert.deepEqual(out,compile(inline,target));
    const text = out.object.subarray(320,320+out.object.readUInt32LE(144));
    if (!mac) assert.deepEqual(text,gnu(assembly(fromScalarIR(lower(inline)),false,true)));
    assert.equal(hash(text),pins[i]);
    checkObject(out.object,text);
    const changed = Buffer.from(out.object);
    changed[320] ^= 1;
    assert.throws(() => checkObject(changed,text),assert.AssertionError);
    const a64 = arm.compileTyped(fromScalarIR(lowerModulesWithConstants(entry,libs)),'darwin-arm64');
    assert.deepEqual(a64,arm.compile(inline,'darwin-arm64'));
    console.log('Intel object',hash(out.object),'expected',want);
    if (mac) replay(out.object,text,a64.assembly,want,[9,7,5,6,6][i]);
  }
} finally {
  fs.rmSync(cwd,{recursive:true,force:true});
}
