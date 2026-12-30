'use strict';
// Mutations are data-only. No mutated object, program or assembly is run.
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {checkStack}=require('./wide-stack');
const {assembly}=require('./linux-assembly');
const {lowerWidePair}=require('./index');
const {expectedImage,exact}=require('./image-check');
const {compileWidePairSource}=require('./source');
assert.equal(process.argv.length,2);
const rows=require('./wide-pair-fixtures').widePairRows();
const get=name=>rows.find(r=>r[0]===name);
function reject(name,from,to){
  const [,mod]=get(name);
  const reference=assembly(mod,true);
  checkStack(reference,mod);
  const bad=reference.replace(from,to);
  assert.notEqual(bad,reference);
  assert.throws(()=>checkStack(bad,mod));
}
reject('arity 15','push 0\n','');
reject('arity 16','[rbp+136]','[rbp+128]');
reject('arity 16','mov eax,DWORD PTR [rbp-64]','mov eax,DWORD PTR [rbp-60]');
reject('arity 16','add rsp,128','add rsp,-128');
reject('arity 16','jc done','jnc done');
reject('nested','pop rax','pop rcx');
reject('nested','sub rsp,128','sub rsp,120');
const [,mod,{source}]=get('nested');
const invalid=structuredClone(mod);
invalid.functions.at(-1).body.instructions.at(-1).callee=invalid.entry;
assert.throws(()=>lowerWidePair(invalid));
const linux='linux-x64';
const {object}=compileWidePairSource(source,linux);
const expected=expectedImage(object.subarray(496));
for(const offset of [0,4096,4192,expected.length-1]){
  const copy=Buffer.from(expected);
  copy[offset]^=1;
  assert.throws(()=>exact(copy,expected),/mismatch/);
}
const third=source.replace('return repeat(3,1,outer)','return if true {repeat(3,1,outer)} else {repeat(0,0,s)}');
assert.notEqual(third,source);
assert.throws(()=>compileWidePairSource(third,linux,true),/Unsupported slots instruction: repeat/);
for(const [entry,target] of [['./source',linux],['./image',linux],['../typed-wasm/source','wasm32-unknown-unknown']]){
  for(const [input,...flags] of [[third,'--wide-pairs','--optimize'],[source,'--two-repeats'],
      [source,'--wide-calls'],['program return div(true,2)','--wide-pairs'],[source,'--wide-pairs','--two-repeats']]){
    const result=spawnSync(process.execPath,[require.resolve(entry),target,...flags],{input,timeout:5000});
    assert.equal(result.status,1);
    assert.equal(result.stdout.length,0);
    assert(result.stderr.length>0);
  }
}
console.log('7 ABI mutations, 4 image mutations, 2 profile violations and 15 CLI refusals matched');
