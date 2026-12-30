'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {join}=require('node:path');
const {spawnSync}=require('node:child_process');
const {compile,compileTyped}=require('./a64-source');
const {pairRows}=require('./pair-fixtures');
const {IRValidationError}=require('../../../ir/validator');
const target='darwin-arm64';
const flag='--two-repeats';

test('A64 refuses dead third sites, effects, recursion and invalid CLI options',()=>{
  const [,mod,{source}]=pairRows().find(([n])=>n==='inner step');
  const dead='system art s(x:Int,i:Int)->Int{return x} art t(x:Int,i:Int)->Int{return repeat(1,x,s)} '+
    'return if true {repeat(1,1,s)} else {repeat(0,2,s)}';
  assert.throws(()=>compile(dead,target,true),/Unsupported slots/);
  assert.throws(()=>compileTyped(mod,'darwin-x64'),/target|Expected/);
  for(const change of [
    m=>{m.functions[1].body.instructions.at(-1).callee=1;},
    m=>{m.functions[1].body.instructions.at(-1).type='Bool';},
    m=>{m.functions[0].body.instructions[0].op='read';},
    m=>{m.functions[1].body.instructions.at(-1).cost=10001;}
  ]){
    const bad=structuredClone(mod);
    change(bad);
    assert.throws(()=>compileTyped(bad,target),IRValidationError);
  }
  for(const [input,...args] of [[source,target],[source,target,flag,flag],[source,'darwin-x64',flag],
    [dead,target,flag,'--optimize'],['system art f(x:Int)->Int{return f(x)} return f(1)',target,flag],
    ['system return add(true,1)',target,flag],[Buffer.from([255]),target,flag],[source.padEnd(8193),target,flag]]){
    const p=spawnSync(process.execPath,[join(__dirname,'a64-source.js'),...args],{input,timeout:10000});
    assert.ifError(p.error);
    assert.equal(p.status,1);
    assert.equal(p.stdout.length,0);
  }
});

test('A64 stack, private registers, helper direction and immutable input',()=>{
  const rows=[...require('./source-fixtures').sourceCases(),...pairRows()];
  for(const [,mod,{source,opt}] of rows){
    const before=structuredClone(mod);
    const built=compileTyped(mod,target);
    assert.deepEqual(compile(source,target,opt),built);
    assert.deepEqual(mod,before);
    const frames=built.assembly.split(/^LF(\d+):\n/m);
    assert.equal(frames.length,1+2*mod.functions.length);
    for(let i=1;i<frames.length;i+=2){
      const lines=frames[i+1].trim().split('\n');
      assert.deepEqual(lines.slice(0,3),['stp x29, x30, [sp, #-16]!','mov x29, sp','sub sp, sp, #176']);
      assert.deepEqual(lines.slice(-3),['add sp, sp, #176','ldp x29, x30, [sp], #16','ret']);
      for(const op of lines.slice(3,-3)){
        assert.doesNotMatch(op,/\b(?:[xw](?:1[2-9]|[23]\d)|[vdq]\d+|ret|blr|br)\b/);
        if(/\bsp\b/.test(op)){
          const addr=op.match(/^(ldr|str) w(?:\d+|zr), \[sp, #(\d+)\]$/);
          assert(addr&&Number(addr[2])<=164&&Number(addr[2])%4===0);
        }
        if(op.startsWith('bl '))assert(Number(op.match(/^bl LF(\d+)$/)[1])<Number(frames[i]));
      }
    }
  }
});
