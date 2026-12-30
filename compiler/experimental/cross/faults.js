'use strict';
const assert=require('node:assert/strict');
const {compileBatch}=require('./batch');
const {compilePairInline}=require('../linux-x64');
const {lower,verify}=require('../../scalar');
const {assembly}=require('../reference');
const {validate,validateLinked}=require('../validate');
const {run}=require('../../../runelle/pure');
const fs=require('node:fs');
const {join}=require('node:path');
// Reuse the calendar gate's fixed 10000/10001, lazy and competing fault fixtures.
function check(tool,buf) {
  for (let p=0;p<buf.length;p+=4096) {
    const chunk=buf.subarray(p,p+4096);
    assert.equal(Number(tool('./main',['verify'],chunk)),chunk.length/16);
  }
}
const min=-2147483648,max=2147483647,Overflow=max+1,Division=max+2,Limit=max+3;
function pack(s,rows) {
  const buf=Buffer.alloc(16*rows.length);
  for (const [i,[a,b,want]] of rows.entries()) {
    let result;
    try {result=run(s.trim().replace(/return key\(0,0\)$/,'return key('+a+','+b+')'));}
    catch(e) { result={Overflow,Division,Limit}[e.detail?.code]; }
    assert.equal(result,want);
    buf.writeInt32LE(a,16*i); buf.writeInt32LE(b,16*i+4); buf.writeBigInt64LE(BigInt(want),16*i+8);
  }
  return buf;
}
module.exports=function faults(cwd,tool) {
  let pre='program fn f0(x:Int)->Int{return x} ';
  for(let i=1;i<=10;i++) pre+='fn f'+i+'(x:Int)->Int{return add(f'+(i-1)+'(x),f'+(i-1)+'(x))} ';
  const expr='add(add(f10(x),f9(x)),add(f7(x),f1(x)))';
  const pad=n=>'add('.repeat(n)+expr+',0)'.repeat(n);
  const program=(prefix,body)=>prefix+'fn key(x:Int,y:Int)->Int{return '+body+'} return key(0,0)';
  const fixture=body=>program('program fn id(v:Int)->Int{return v} ',body);
  const tests=[
    [program(pre,pad(5)),true,[[0,0,0],[1,0,1666],[max,0,Overflow]]],
    [program(pre,'if not(eq(y,0)){7}else{'+pad(3)+'}'),false,
      [[0,0,Limit],[0,1,7],[max,0,Overflow]]],
    [fixture('if eq(y,0){id(11)}else{div(add(x,1),sub(y,1))}'),true,
      [[max,0,11],[max,1,Overflow],[2,1,Division],[min,-1,1073741823]]],
    [fixture('add(div(x,y),id(add(x,1)))'),true,[[max,0,Division],[min,-1,Overflow],[max,1,Overflow]]],
    [program('program fn step(a:Int,i:Int)->Int{return add(a,i)} ','repeat(x,y,step)'),false,
      [[3331,2141937532,max],[3332,2141937532,Limit],[3332,2141937533,Overflow],[-1,max,Limit]]],
  ];
  const {profilePure}=require('../../../tools/profiler');
  assert.equal(profilePure(tests[0][0]).fuel.used,10000);
  assert.equal(profilePure(tests[1][0]).fault.code,'Limit');
  for(let i=0;i<tests.length;i+=4) {
    const group=tests.slice(i,i+4);
    const objects=compileBatch(group.map(([s])=>s),'linux-x64');
    for(const [j,[s,,rows]] of group.entries()) {
      assert.deepEqual(objects[j],compilePairInline(s,'linux-x64'));
      const ir=lower(s);
      verify(ir);
      const ref=require('../calendar/leaf-reference')(ir)||assembly(ir,true,false,true,true,true);
      tool('as',['--64','-o','ref.o'],ref);
      assert.match(tool('readelf',['-r','ref.o']).toString(),/There are no relocations/);
      tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
      const code=fs.readFileSync(join(cwd,'ref.bin'));
      validate(objects[j].object,code,true);
      fs.writeFileSync(join(cwd,'main.o'),objects[j].object);
      tool('cc',['host.o','probe.o','main.o','-Wl,-z,noexecstack,--fatal-warnings','-lm','-o','main']);
      validateLinked(cwd,tool,code,true);
      check(tool,pack(s,rows));
      fs.unlinkSync(join(cwd,'main.o'));
    }
  }
  console.error('fault/fuel',tests.flatMap(t=>t[2]).length);
};
