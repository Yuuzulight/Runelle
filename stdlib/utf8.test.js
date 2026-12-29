'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {TextDecoder,TextEncoder}=require('node:util');
const {parse,run,parseScalar}=require('../runelle/pure');
const lib=fs.readFileSync(path.join(__dirname,'utf8.runelle'),'utf8');
const entry=fs.readFileSync(path.join(__dirname,'examples','utf8.runelle'),'utf8');
const validate=bytes=>run(entry,Uint8Array.from(bytes),[lib]);
function independent(bytes) {
  try{new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Uint8Array.from(bytes));return true;}
  catch(e){if(e instanceof TypeError)return false;throw e;}
}
const scalar=(name,args)=>run('program import utf8.'+name+' return '+name+'('+args.join(',')+')',undefined,[lib]);
function compare(bytes) {assert.equal(validate(bytes),independent(bytes),Buffer.from(bytes).toString('hex'));}
test('strict UTF-8 agrees with an independent decoder on every single byte and selected boundaries',()=>{
  compare([]);
  for(let b=0;b<256;b++)compare([b]);
  const valid=[
    [0,127],[194,128],[223,191],[224,160,128],[236,191,191],[237,159,191],
    [238,128,128],[239,191,191],[240,144,128,128],[243,191,191,191],
    [244,143,191,191],[239,187,191],
  ];
  const malformed=[
    [128],[191],[192,128],[193,191],[194,127],[194,192],[224,159,191],
    [237,160,128],[240,143,191,191],[244,144,128,128],[245,128,128,128],
    [255],[194],[224,160],[240,144,128],[65,194,128,128],[194,65,128],
    [237,160,189,237,184,128],
  ];
  for(const b of valid){assert.equal(validate(b),true);compare(b);}
  for(const b of malformed){assert.equal(validate(b),false);compare(b);}
});
test('UTF-8 transition boundary matrix matches independent decoder',()=>{
  // Special lead-byte second-octet ranges, every possible second octet,
  // and valid trailing continuations required by the expected sequence length.
  for(const [lead,tail] of [[194,0],[223,0],[224,1],[225,1],[237,1],[239,1],[240,2],[241,2],[244,2],[245,2]])
    for(let second=0;second<256;second++)compare([lead,second,...Array(tail).fill(128)]);
});
test('deterministic mixed Unicode and corrupt bytes agree with independent decoder',()=>{
  let seed=0x614efb2d;
  function rnd(){seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0;}
  const enc=new TextEncoder();
  for(let i=0;i<256;i++){
    const points=Array.from({length:1+rnd()%8},()=>{const n=rnd()%0x110000;return n>=0xd800&&n<=0xdfff?0x20:n;});
    const bytes=enc.encode(String.fromCodePoint(...points));
    compare(bytes);
    const corrupt=Uint8Array.from(bytes);
    corrupt[rnd()%corrupt.length]=rnd()%256;
    compare(corrupt);
    compare(Array.from({length:rnd()%20},()=>rnd()%256));
  }
});
test('byte bounds, malformed states and terminal check are fail closed',()=>{
  assert.equal(scalar('utf8_init',[]),0);
  assert.equal(scalar('utf8_finish',[0]),true);
  for(const state of [-2147483648,-1,1,2,3,4,5,6,7,8,2147483647])
    assert.equal(scalar('utf8_finish',[state]),false);
  for(const state of [-2147483648,-1,8,2147483647])
    for(const byte of [0,65,128,191,224,244,255])
      assert.equal(scalar('utf8_step',[state,byte]),-1);
  for(let state=0;state<=7;state++)
    for(const byte of [-2147483648,-1,256,2147483647])
      assert.equal(scalar('utf8_step',[state,byte]),-1);
  assert.equal(scalar('utf8_step',[-1,65]),-1);
  assert.equal(scalar('utf8_step',[0,224]),4);
  assert.equal(scalar('utf8_step',[4,160]),1);
  assert.equal(scalar('utf8_step',[1,128]),0);
});
test('bounded entry folds representative full-size snapshots; compiled modules remain unsupported',()=>{
  for(const bytes of [
    new Uint8Array(256),Uint8Array.from({length:256},()=>65),
    Uint8Array.from({length:256},(_,i)=>[194,128][i%2]),
    Uint8Array.from({length:255},(_,i)=>[224,160,128][i%3]),
    Uint8Array.from({length:256},(_,i)=>[244,143,191,191][i%4]),
    Uint8Array.from({length:256},(_,i)=>i===255?194:65),
    Uint8Array.from({length:256},(_,i)=>i===0?255:65),
  ])compare(bytes);
  assert.throws(()=>validate(new Uint8Array(257)),e=>e.detail?.code==='InputLimit');
  assert.throws(()=>parse(entry,[]),e=>e.detail?.code==='MissingModule');
  assert.throws(()=>parseScalar(entry),e=>e.detail?.code==='UnsupportedModules');
});
