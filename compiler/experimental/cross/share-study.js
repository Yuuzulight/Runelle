'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {compilePairGuard,compilePairShare,compilePairIndex}=require('../linux-x64');
const {fixture,sha}=require('./build');
const {validateLinked}=require('../validate');
const {run}=require('../../../runelle/pure');

module.exports=function study({cwd,tool,reference,inputs,compile,batch,shuffle,elapsed}) {
  const {source,entry,dir,objectHash}=fixture('media');
  const index=process.argv[2].startsWith('index');
  const prior=index?compilePairShare:compilePairGuard;
  const candidate=index?compilePairIndex:compilePairShare;
  const names=['Prior','Runelle','C','Rust'];
  const datasets=inputs('media',source,entry);
  function prepare(name,s,hash) {
    let code;
    if(name==='C'||name==='Rust') compile(name,'media',dir);
    else {
      const api=name==='Prior'?prior:candidate;
      const profile=require('../../scalar').lower(s).length!==2 || api===compilePairGuard?'guard':api===compilePairShare?'share':'index';
      code=reference('media',s,api,profile);
      const {object}=api(s,'linux-x64');
      assert.equal(sha(object),hash);
      fs.writeFileSync(join(cwd,'main.o'),object);
    }
    tool('cc',['host.o','probe.o','main.o','-Wl,-z,noexecstack,--fatal-warnings','-lm','-o','main']);
    if(code) {
      validateLinked(cwd,tool,code,true);
      const bad=Buffer.from(code);bad[0]^=1;
      assert.throws(()=>validateLinked(cwd,tool,bad,true),assert.AssertionError);
    }
  }
  function check(data) {
    for(let i=0;i<data.length;i+=4096) {
      const chunk=data.subarray(i,i+4096);
      assert.equal(Number(tool('./main',['verify'],chunk)),chunk.length/16);
    }
  }
  const min=-2147483648,max=2147483647;
  let count=0;
  function test(body,changed,rows,pre='') {
    const s='program '+pre+'fn f(a:Int,b:Int)->Int{return '+body+'} return f(0,0)';
    const hashes=[prior,candidate].map(api=>sha(api(s,'linux-x64').object));
    assert.equal(hashes[0]!==hashes[1],changed);
    const buf=Buffer.alloc(16*rows.length);
    for(const [i,[a,b,want]] of rows.entries()) {
      let got;
      try {got=run(s.replace(/return f\(0,0\)$/,'return f('+a+','+b+')'));}
      catch(e) {got={Overflow:max+1,Division:max+2,Limit:max+3}[e.detail?.code];}
      assert.equal(got,want);
      buf.writeInt32LE(a,i*16);buf.writeInt32LE(b,i*16+4);buf.writeBigInt64LE(BigInt(want),i*16+8);
    }
    for(const i of [0,1]) {prepare(names[i],s,hashes[i]);check(buf);}
    count+=rows.length;
  }
  const xs=[min,min+1,-129,-128,-7,-1,0,1,3,6,7,8,127,128,max];
  const grid=f=>xs.flatMap(a=>xs.map(b=>[a,b,f(a,b)]));
  const arm='if lt(b,a){b}else{if eq(b,0){-7}else{a}}';
  const val=(a,b)=>b<a?b:b===0?-7:a;
  const chain=t=>'if lt(a,-7){'+arm+'}else{if eq(b,3){0}else{if eq(a,7){'+t+'}else{b}}}';
  test(chain(arm),!index,grid((a,b)=>a< -7?val(a,b):b===3?0:a===7?val(a,b):b));
  test(chain(arm.replace('b,0','b,8')),false,grid((a,b)=>
    a< -7?val(a,b):b===3?0:a===7&&b===8?-7:a===7?val(a,b):b));
  test(chain(arm.replace('b,a','a,b')),false,grid((a,b)=>
    a< -7?val(a,b):b===3?0:a===7?(a<b?b:b===0?-7:a):b));
  test('if eq(a,1){0}else{if eq(a,3){0}else{b}}',false,grid((a,b)=>a===1||a===3?0:b));
  const repeated='if eq(b,0){div(a,b)}else{add(b,1)}';
  test('if eq(a,1){'+repeated+'}else{if eq(a,3){'+repeated+'}else{a}}',false,
    [[1,0,max+2],[3,max,max+1],[0,0,0],[1,1,2]]);
  test('add(add(a,1),div(a,b))',false,[[max,0,max+1],[0,0,max+2],[min,-1,max+1]]);
  test('repeat(a,b,step)',false,[[3331,2141937532,max],[3332,2141937532,max+3],
    [3332,2141937533,max+1],[-1,max,max+3]],'fn step(x:Int,i:Int)->Int{return add(x,i)} ');
  if(index) {
    const select=(v,k,d)=>'if lt('+v+',0){'+d+'}else{if lt('+v+','+k+'){'+v+'}else{'+d+'}}';
    for(const [v,k,d] of [['a',1,-1],['b',127,min],['a',128,0],['b',max,max]]) {
      const value=x=>x>=0 && x<k?x:d;
      test(select(v,k,d),true,grid((a,b)=>value(v==='a'?a:b)));
    }
    const arm=select('b',7,-129);
    test('if eq(a,7){'+arm+'}else{if lt(a,0){'+arm+'}else{a}}',true,
      grid((a,b)=>a===7||a<0?(b>=0&&b<7?b:-129):a));
    test(arm.replace('lt(b,7)','lt(a,7)'),false,grid((a,b)=>b>=0&&a<7?b:-129));
    test(arm.replace('{b}','{a}'),false,grid((a,b)=>b>=0&&b<7?a:-129));
    test(arm.replace('{-129}','{0}'),false,grid((a,b)=>b<0?0:b<7?b:-129));
    test(select('b',0,1),false,grid(()=>1));
    test(select('b',-1,1),false,grid(()=>1));
    test(arm.replace('{b}','{div(a,b)}'),false,
      [[max,0,max+2],[min,-1,-129],[7,7,-129],[-3,2,-1]]);
  }
  assert.throws(()=>candidate(source.replace('command(0,0)','command(1,0)'),'linux-x64'),/Invalid pair entry/);
  const bad=require('../../scalar').lower(source);bad[0][2][1]='Bool';
  assert.throws(()=>require('../../x64')[index?'sysvIndexText':'sysvShareText'](bad),/Invalid scalar IR/);
  console.error(count,'holdouts per revision');
  for(const name of names) {
    const shared='ff3044b4ef0e803f7a597758dd4713f13bc3e242ec80c635bfc8250e060feca8';
    const selected='82b36913ea72ebbd99daacff924fb90ef2b615733cba5c0e906fc20b1bd0b819';
    prepare(name,source,name==='Prior'?(index?shared:objectHash):(index?selected:shared));
    for(const {data} of datasets) check(data);
    console.error(name,tool('objdump',['-dw','--disassemble=pairi32','main']).toString());
    fs.renameSync(join(cwd,'main'),join(cwd,name));
  }
  if(['share','index'].includes(process.argv[2])) return;
  const set=datasets[1];
  for(const name of names) batch(name,set);
  console.log('round,name,ns_per_call,checksum,spawn_ready_exit_ns');
  let order;
  for(let r=0;r<(process.argv[2].endsWith('-pilot')?6:12);r++) {
    if(r%2===0) order=shuffle(names);else order.reverse();
    for(const name of order) {
      const startup=elapsed(()=>assert.equal(tool('./'+name,[]).toString(),'ready\n'));
      console.log([r,name,batch(name,set),set.sum,startup].join(','));
    }
  }
};
