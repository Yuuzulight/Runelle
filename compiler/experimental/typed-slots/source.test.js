'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {join}=require('node:path');
const {compileSource}=require('./source');
const {compileRepeats}=require('./index');
const {sourceCases,validate}=require('./source-fixtures');
const {emitPureWithType}=require('../../pure');
const {invalid}=require('../../scalar-cases');
const {chain}=require('./call-fixtures');
const supported=process.platform==='linux' && process.arch==='x64';
const {linuxOnly}=require('./platform-cases');
const target='linux-x64';
const valid='system return add(40,2)';
function cli(input,...args){
  const child=spawnSync(process.execPath,[join(__dirname,'source.js'),...args],
    {input,timeout:10000,maxBuffer:131072});
  assert.ifError(child.error);
  assert.equal(child.signal,null);
  return child;
}
function refused(input,pattern,...args){
  const child=cli(input,...args);
  assert.equal(child.status,1);
  assert.equal(child.stdout.length,0);
  assert.match(child.stderr.toString(),pattern);
}

test('explicit Linux-only target, no platform fallback',()=>{
  for(const t of [undefined,'windows-x64','linux-arm64','darwin-x64','linux-x64 ']){
    assert.throws(()=>compileSource(valid,t),/Requires Linux x64/);
  }
  refused(valid,/Requires Linux x64/,'windows-x64');
  refused(valid,/Usage/);
  refused(valid,/Usage/,target,'--execute');
  if(!supported)refused(valid,/Requires Linux x64/,target);
});

linuxOnly('source', 'source command and API agree, independent objects and checked Rust type',()=>{
  const rows=sourceCases();
  assert.equal(rows.length,68);
  for(const [name,m,{source,opt}] of rows){
    const a=compileSource(source,target,opt),b=compileSource(source,target,opt);
    assert.equal(a.type,emitPureWithType(source).rootType,name);
    assert.deepEqual(a,b,name);
    assert.notEqual(a.object.buffer,b.object.buffer);
    const {text}=compileRepeats(m,target);
    validate(a.object,text);
    a.object.fill(0);
    validate(b.object,text);
  }
  for(const flags of [[],['--optimize']]){
    const child=cli(valid,target,...flags);
    assert.equal(child.status,0);
    assert.equal(child.stderr.length,0);
    assert.deepEqual(child.stdout,compileSource(valid,target,!!flags.length).object);
  }
  assert(!compileSource(valid,target).object.equals(compileSource(valid,target,true).object));
});

linuxOnly('source', 'complete scalar profile checks precede optimization and preserve diagnostics',()=>{
  for(const [source,code] of [
    ...invalid.map(([raw,err])=>['program '+raw,err]),
    ['program input Bytes return 1','UnsupportedBytes'],
    ['program strings return 1','UnsupportedStrings'],
    ['program const a:Int=3; return a','UnsupportedConstants'],
    ['module Bad','UnsupportedModules'],
    ['system wards return 1','UnsupportedWard'],
    ['program return if true {1} else {Host.Read<Text>}','Unknown'],
    ['program fn unused()->Int{return Host.Notify<Completion>} return 1','Unknown'],
  ]){
    for(const opt of [false,true])
      assert.throws(()=>compileSource(source,target,opt),e=>e.detail?.code===code,source);
    refused(source,new RegExp(code),target,'--optimize');
  }
  refused('program return 0\njob',/Syntax at line 2/,target);
});

linuxOnly('source', 'no IR, binary, extra arguments, lossy UTF-8 or oversized source',()=>{
  for(const source of [null,{},[],Buffer.from(valid),123,'\ud800','\0']){
    assert.throws(()=>compileSource(source,target),/Invalid scalar source/);
  }
  assert.throws(()=>compileSource(valid,target,{}),/options/);
  assert.throws(()=>compileSource(valid,target,true,{}),/options/);
  compileSource(valid.padEnd(8192),target);
  for(const input of [valid.padEnd(8193),valid+'\0',Buffer.from([0xc0,0xaf]),
    JSON.stringify(sourceCases()[0][1]),compileSource(valid,target).object]){
    refused(input,/\S/,target);
  }
});

linuxOnly('source', 'source capacity refusals include dead branches and foldable expressions',()=>{
  for(const [raw,pattern] of [
    [chain(9,1,'x0'),/eight functions/],
    [chain(2,9,'x0'),/parameter limit/],
    ['return '+'add(1,'.repeat(16)+'1'+')'.repeat(16),/value limit/],
    ['return '+'if false {1} else {'.repeat(5)+'0'+'}'.repeat(5),/branch depth/],
    ['fn s(x:Int,i:Int)->Int{return x} return if true {0} else {repeat(2,repeat(1,1,s),s)}',/Unsupported slots/],
  ]){
    for(const opt of [false,true])
      assert.throws(()=>compileSource('program '+raw,target,opt),pattern);
    refused('program '+raw,pattern,target,'--optimize');
  }
});

linuxOnly('source', 'data-only single-byte mutations to header, symbols, padding and code are refused',()=>{
  const {object}=compileSource(valid,target);
  const expected=object.subarray(496);
  validate(object,expected);
  for(let at=0;at<object.length;at++){
    const changed=Buffer.from(object);
    changed[at]^=1;
    assert.throws(()=>validate(changed,expected),assert.AssertionError);
  }
  assert.throws(()=>validate(Buffer.concat([object,Buffer.alloc(1)]),expected));
});
