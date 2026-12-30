'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs');
const path=require('node:path');
const {check,input,decode}=require('./runtime-record');
const {cases,requests}=require('./runtime-driver');
const {hash,min,max}=require('./corpus');
const {source}=require('./pair-data');
const {expected}=require('./pair');
const host=require('./runtime-grant');
const read=f=>fs.readFileSync(path.join(__dirname,f),'utf8').replaceAll('\r\n','\n');
const wire=read('runtime-manifest.json'),manifest=JSON.parse(wire),baseline=read('pair-manifest.json');
function bytes(x,y) {
  const b=Buffer.alloc(8);
  b.writeBigUInt64LE(expected(x,y));
  return b;
}

test('fixed runtime schema and canonical CLI arguments only',()=>{
  assert.deepEqual(requests(['--case','-7654321','1337']),[[-7654321,1337]]);
  assert.equal(input(min,-32768).toString('hex'),'000000800080');
  assert.equal(input(max,32767).toString('hex'),'ffffff7fff7f');
  for(const bad of ['','01','-0','+1',' 1','1.0','2e3','0x10','1\n',';','NaN','x.runelle'])
    assert.throws(()=>requests(['--case',bad,'1']),/Usage/);
  for(const args of [[],['--case','1'],['--probe','0'],['--case','1','2','3']])
    assert.throws(()=>requests(args),/Usage/);
  for(const row of [[min-1,1],[max+1,1],[0,-32769],[0,32768],[NaN,2],[1,-0],[1,2n],[true,1]])
    assert.throws(()=>input(...row),/Range/);
});

test('all fields independently checked, including truncation, surplus and mixed results',()=>{
  const list=cases();
  assert.equal(list.length,84);
  const results=[];
  let flips=0,mixed=0;
  for(const [i,[x,y]] of list.entries()) {
    const b=bytes(x,y);
    const result=check(x,y,b);
    results.push(result);
    for(let n=0;n<8;n++) assert.throws(()=>decode(x,y,b.subarray(0,n)),/Frame/);
    assert.throws(()=>decode(x,y,Buffer.concat([b,Buffer.alloc(1)])),/Frame/);
    assert.throws(()=>decode(x,y,Buffer.concat([b,b])),/Frame/);
    for(let bit=0;bit<64;bit++) {
      const bad=Buffer.from(b); bad[bit>>3]^=1<<(bit%8);
      assert.throws(()=>decode(x,y,bad),/Protocol|Mismatch/);
      flips++;
    }
    const other=bytes(...list[(i+1)%list.length]);
    for(const frame of [Buffer.concat([b.subarray(0,4),other.subarray(4)]),
      Buffer.concat([other.subarray(0,4),b.subarray(4)])]) {
      if(!frame.equals(b)) {
        assert.throws(()=>decode(x,y,frame),/Protocol|Mismatch/);
        mixed++;
      }
    }
    b.fill(255);
    assert(Object.isFrozen(result));
    if(result.parts) assert(Object.isFrozen(result.parts));
  }
  assert.equal(hash(JSON.stringify(results)),'e0e7bdb43f3f25899eec0bfa75094ffdacd60f7e17d0a81649f7911948c94442');
  assert.equal(flips,5376);
  assert.equal(mixed,158);
  console.log({flips,mixed});
  for(const bad of [new Uint8Array(new SharedArrayBuffer(8)),new Int8Array(8),new DataView(new ArrayBuffer(8)),
    {length:8},[],null,0n]) assert.throws(()=>decode(0,1,bad),/Frame/);
  const spoof=new Uint8Array(7);
  Object.defineProperty(spoof,'length',{value:8});
  assert.throws(()=>decode(0,1,spoof),/Frame/);
  assert.throws(()=>decode(0,1,bytes(min,-1)),/Mismatch/);
  assert.throws(()=>decode(1,0,Buffer.from('0100000000000200','hex')),/Protocol/);
});

test('one-use grant commits to operands, source, target, receipts and single completion',()=>{
  const issuer=host(),x=-7654321,y=1337;
  for(const target of ['linux-x64','windows-wasm32']) {
    const grant=()=>issuer.grant(target,x,y);
    const start=(token=grant(),frame=input(x,y),program=source(x,y),doc=wire,base=baseline)=>
      issuer.begin(token,target,frame.toString('hex'),program,doc,base);
    const p=manifest[target],linux=target==='linux-x64';
    for(const token of [null,{},host().grant(target,x,y),issuer.grant(linux?'windows-wasm32':'linux-x64',x,y)])
      assert.throws(()=>start(token),/Denied/);
    const token=grant();
    assert.throws(()=>start(token,input(x,y+1)),/Denied/);
    assert.throws(()=>start(token),/Denied/);
    assert.throws(()=>start(undefined,undefined,source(x+1,y)),/Program/);
    assert.throws(()=>start(undefined,undefined,undefined,wire+' '),/Manifest/);
    assert.throws(()=>start(undefined,undefined,undefined,wire,baseline+' '),/Baseline/);
    assert.throws(()=>start().consume(p.image),/Lifetime/);
    for(const n of [0,1,2,3,4,5,7,8])
      assert.throws(()=>start(undefined,Buffer.alloc(n)),/Denied/);
    const inputs=JSON.stringify([hash(read('pair.c')),hash(read(linux?'runtime-linux.s':'runtime-pack.c')),
      linux?hash(read('pair-linux.s')):null]);
    const values=[inputs,JSON.stringify(p.objects),p.image];
    const phases=['inputs','objects','consume'];
    for(let i=0;i<3;i++) {
      const s=start();
      for(let j=0;j<i;j++) s[phases[j]](values[j]);
      assert.throws(()=>s[phases[i]](values[i]+'!'),/Measurement/);
      assert.throws(()=>s[phases[i]](values[i]),/Lifetime/);
    }
    for(const result of [bytes(x,y),bytes(x+1,y),Buffer.alloc(7),Buffer.alloc(9)]) {
      const frame=input(x,y),s=start(undefined,frame);
      frame.fill(0);
      s.inputs(inputs); s.objects(values[1]);
      assert.deepEqual(s.consume(p.image),input(x,y));
      if(result.equals(bytes(x,y))) assert.equal(s.finish(result).value,-7057);
      else assert.throws(()=>s.finish(result),/Frame|Mismatch/);
      assert.throws(()=>s.finish(bytes(x,y)),/Lifetime/);
      assert.throws(()=>s.consume(p.image),/Lifetime/);
    }
  }
});
