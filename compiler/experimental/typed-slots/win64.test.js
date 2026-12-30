'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {compileWindows,compileRepeats}=require('./index');
const {fixed}=require('./fixtures');
const {callCases,typed,chain}=require('./call-fixtures');
const {repeatCases}=require('./repeat-fixtures');
const {IRValidationError}=require('../../../ir/validator');
const hash=b=>createHash('sha256').update(b).digest('hex');
const emit=m=>compileWindows(m,'windows-x64');

test('Windows AMD64 object is deterministic and all 27 source pairs are present',()=>{
  const rows=[...fixed(),...callCases(),...repeatCases()];
  assert.equal(rows.length,93);
  const modules=new Set(rows.map(row=>JSON.stringify(row[1])));
  const {cases}=require('../../scalar-cases');
  const {lower}=require('../../scalar');
  const {fromScalarIR}=require('../../../ir/schema');
  const {optimizeModule}=require('../../../ir/optimizer');
  assert.equal(cases.length,27);
  for(const [raw] of cases){
    const m=fromScalarIR(lower(/^(program|system)\b/.test(raw)?raw:'program '+raw));
    assert(modules.has(JSON.stringify(m)));
    assert(modules.has(JSON.stringify(optimizeModule(m).module)));
  }
  for(const [,m] of rows){
    const before=JSON.stringify(m);
    const {type,object:b}=emit(m);
    assert.equal(type,m.functions[m.entry].returnType);
    assert.equal(JSON.stringify(m),before);
    assert.deepEqual(emit(JSON.parse(before)).object,b);
    assert.equal(b.readUInt16LE(0),0x8664);
    assert.equal(b.readUInt16LE(2),3);
    assert.equal(b.readUInt32LE(4),0);
    assert.equal(b.readUInt32LE(12),2);
    const symbols=b.readUInt32LE(8);
    assert.equal(symbols+40,b.length);
    assert.equal(b.toString('ascii',symbols,symbols+8),'rnslots\0');
    assert.equal(b.readUInt16LE(symbols+12),1);
    assert.equal(b[symbols+16],2);
    assert.equal(b.readUInt16LE(52),0);
    assert.equal(b.readUInt16LE(92),3*m.functions.length);
    const reloc=b.readUInt32LE(84);
    for(let i=0;i<3*m.functions.length;i++){
      const at=reloc+i*10;
      assert.equal(b.readUInt32LE(at),4*i);
      assert.equal(b.readUInt32LE(at+4),Number(i%3===2));
      assert.equal(b.readUInt16LE(at+8),3);
    }
  }
});

test('Linux repeat bodies match the 9346c19 ordered pin',()=>{
  const hashes=repeatCases().map(([,m])=>hash(compileRepeats(m,'linux-x64').text));
  assert.equal(hash(hashes.join('\n')),'26049613d0995df8668e6cef52cf2940d703551ab17f9e50c6131214f19c7931');
});

test('only the explicit Windows path accepts checked modules within the repeat profile',()=>{
  const m=typed('fn f(x:Int,i:Int)->Int{return x} return repeat(2,1,f)');
  assert.throws(()=>compileRepeats(m,'windows-x64'),/Unsupported slots target/);
  assert.throws(()=>compileWindows(m,'linux-x64'),/Unsupported slots target/);
  assert.throws(()=>emit(typed(chain(9,1,'x0'))),/eight functions/);
  assert.throws(()=>emit(typed('fn f(x:Int,i:Int)->Int{return x} return repeat(2,repeat(1,1,f),f)')),/Unsupported slots/);
  const rep=m.functions[1].body.instructions.at(-1);
  rep.callee=1;
  assert.throws(()=>emit(m),e=>e instanceof IRValidationError && e.code==='INVALID_CONTROL_FLOW');
  rep.op='write';
  assert.throws(()=>emit(m),e=>e instanceof IRValidationError && e.code==='UNKNOWN_OPCODE');
});

test('Win64 source pair profile requires explicit selection and checked earlier steps',()=>{
  const {compileWindowsPair}=require('./index');
  const {compile}=require('./win64-source');
  const {pairRows}=require('./pair-fixtures');
  const target='windows-x64';
  const flag='--two-repeats';
  const [,mod,{source}]=pairRows().find(([name])=>name==='inner step');
  assert.throws(()=>compileWindows(mod,target),/Unsupported slots/);
  assert.throws(()=>compileWindowsPair(mod,'linux-x64'),/target/);
  assert.deepEqual(compile(source,target),compileWindowsPair(mod,target));
  mod.functions[1].body.instructions.at(-1).callee=1;
  assert.throws(()=>compileWindowsPair(mod,target),IRValidationError);
  const dead='system art s(x:Int,i:Int)->Int{return x} art t(x:Int,i:Int)->Int{return repeat(1,x,s)} '+
    'return if true {repeat(1,1,s)} else {repeat(0,2,s)}';
  assert.throws(()=>compile(dead,target,true),/Unsupported slots/);
  for(const [input,...args] of [[source,target],[source,target,flag,flag],[source,'linux-x64',flag],
    [dead,target,flag,'--optimize'],['system art f(x:Int)->Int{return f(x)} return f(1)',target,flag],
    ['system return add(false,1)',target,flag],[Buffer.from([255]),target,flag],[source.padEnd(8193),target,flag]]){
    const p=require('node:child_process').spawnSync(process.execPath,
      [require('node:path').join(__dirname,'win64-source.js'),...args],{input,timeout:10000});
    assert.ifError(p.error);
    assert.equal(p.status,1);
    assert.equal(p.stdout.length,0);
  }
});
