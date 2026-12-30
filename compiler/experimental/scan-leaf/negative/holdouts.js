'use strict';
const assert=require('node:assert/strict');
const {compileBaseline}=require('./index');
const {compileMap}=require('../bytemap');
const {validateLinked}=require('../validate');
const {profilePure}=require('../../../../tools/profiler');
const target='linux-x64';

module.exports=function holdouts(tool,assemble,cwd,compile=compileMap) {
  if(compile!==compileMap) require('../immediate/test').holdouts(check);
  assert.throws(()=>compileMap('program return 1','linux-arm64'),/Unsupported target/);
  for(const signature of ['a:Int,b:Int,c:Int,d:Int','a:Int,b:Int,c:Bool'])
    assert.throws(()=>compileMap('program input Bytes fn take('+signature+')->Int{return a} return 0',target),
      /Unsupported byte leaf/);
  for(const args of ['byte(input(),0),add(2147483647,1),0',
                     'add(2147483647,1),byte(input(),0),0','1,2,byte(input(),1)']) {
    const s='program input Bytes fn take(a:Int,b:Int,c:Int)->Int{return c} return take('+args+')';
    check(s,compileMap(s,target),[Buffer.alloc(0),Buffer.from('9'),Buffer.from('98')]);
  }
  for(const [expr,eligible] of [
    ['if lt(c,128) { sub(c,95) } else { 5 }',true],
    ['if lt(c,128) { add(c,-60) } else { -128 }',true],
    ['if lt(c,255) { sub(c,127) } else { add(c,2147483647) }',false],
    ['if lt(c,255) { add(c,1) } else { 1 }',false],
    ['if lt(c,100) { sub(c,1) } else { byte(input(),256) }',false]
  ]) {
    const source='program input Bytes fn convert(c:Int)->Int{return '+expr+
      '} fn f(x:Int,i:Int)->Int{return add(x,convert(byte(input(),i)))} return repeat(length(input()),0,f)';
    const p=compileMap(source,target);
    assert.equal(p.ops.some(o=>o[0]==='mapByte'),eligible);
    if(!eligible) assert.deepEqual(p,compileBaseline(source,target));
    check(source,p,Array.from({length:256},(_,c)=>Buffer.from([c])));
  }
  const {source}=require('./source');
  for(const left of [0,9,27,28,29,30,34,35,36,37,71,72]) {
    const i=source.lastIndexOf('return if eq(length');
    const s=source.slice(0,i)+'fn id(x:Int,i:Int)->Int{return x} fn wrap(z:Int)->Int{'+
      source.slice(i)+'} return wrap(repeat('+(9987-left)+',0,id))';
    const p=compile(s,target);
    if(compile!==compileMap) assert(p.ops.some(o=>o[0]==='immBranch'));
    assert(p.ops.some(o=>o[0]==='mapByte'));
    check(s,p,['1','12','!','x','x1'].map(x=>Buffer.from(x)));
  }
  function check(s,p,inputs) {
    const text=assemble('test',p);
    tool('cc',['host.o','snapshot.o','probe.o','staged.o','test.o','-Wl,-z,noexecstack,--fatal-warnings','-o','main']);
    validateLinked(cwd,tool,text);
    const rows=inputs.map(input=>{
      const row=Buffer.alloc(260);row.writeUInt32LE(input.length);row.set(input,4);return row;
    });
    const out=tool('./main',['verify'],Buffer.concat(rows));
    assert.equal(out.length,inputs.length*16);
    inputs.forEach((input,i)=>{
      const r=profilePure(s,{input,maxTraceEvents:0});
      const fault={Overflow:2147483648,Limit:2147483649,Bounds:2147483650};
      assert.equal(out.readBigInt64LE(i*16),BigInt(r.fault?fault[r.fault.code]:r.value));
      assert.equal(out.readBigUInt64LE(i*16+8),BigInt(r.fuel.used));
    });
  }
};
