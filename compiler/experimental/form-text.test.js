'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {run}=require('../../runelle/pure');
const {moduleText:m,moduleInput}=require('./form-ir');
const {textLayout,validateText}=require('./form-wide-layout');
const {encode,decode}=require('./form-text');
const frame=require('./form-input').encode;
const {statistics,ascii,bounds,pack}=require('./form-module-cases');
const t=require('./form-text-cases');

test('complete statistics source, decimal controls and atomic UTF-8 fuel',()=>{
  assert.deepEqual(JSON.parse(t.full),[statistics,[ascii,bounds]]);
  let comparisons=0;
  function compare(text,input,want) {
    const [s,units]=JSON.parse(text),wire=m.lower(text);
    textLayout(text,wire);
    const evaluate=m.prepare(text,wire,frame(input)),result=evaluate();
    const {spent,...answer}=result;
    assert.deepEqual(answer,want);
    const cost=answer.value===undefined?0:Buffer.byteLength(answer.value);
    const before=spent-cost,at=s.lastIndexOf('return');
    const cuts=new Set([0,1,2,before-1,before,spent-1,spent,spent+1,10000]);
    for (let i=spent<160?0:before;i<=spent;i++) cuts.add(i);
    for (const b of cuts) {
      const padded=b===10000?s:s.slice(0,at)+'fn pad(v:Bool,i:Int)->Bool{return v} return if repeat('+
        (9996-b)+',true,pad){'+s.slice(at+6)+'}else{""}';
      let ref;
      try { ref={value:run(padded,input,units)}; }
      catch (e) { ref={fault:e.detail.code}; }
      assert.deepEqual(ref,b<spent?{fault:'Limit'}:answer);
      const record=evaluate(b);
      assert.deepEqual(record,{...ref,spent:b<spent?Math.min(b,before):spent});
      assert.deepEqual(decode(encode(record),'String',b),record);
      comparisons++;
    }
  }
  for (const b of t.scans) {
    const digits=Array.from(b).filter(x=>x>=48 && x<=57);
    const sum=digits.reduce((a,x)=>a+x-48,0);
    compare(t.full,b,{value:'bytes='+b.length+' digits='+digits.length+' digitSum='+sum});
  }
  for (const [s,w] of t.controls)
    compare(s,Buffer.alloc(0),['Bounds','Overflow','Division'].includes(w)?{fault:w}:{value:w});
  console.log({textComparisons:comparisons});
});

test('fixed-length text transport rejects malformed encoding, padding and fault payloads',()=>{
  const read=b=>decode(b,'String',100);
  const empty=encode({value:'',spent:1}),failed=encode({fault:'Limit',spent:1});
  assert.deepEqual(read(empty),{value:'',spent:1});
  assert.deepEqual(read(failed),{fault:'Limit',spent:1});
  for (const b of [empty,failed]) for (let i=16;i<80;i++) {
    const bad=Buffer.from(b);bad[i]=1;assert.throws(()=>read(bad));
  }
  for (const b of [Buffer.alloc(79),Buffer.alloc(81),new Uint8Array(new SharedArrayBuffer(80)),
    new Uint16Array(40)]) assert.throws(()=>read(b));
  for (const invalid of [[0x80],[0xc0,0x80],[0xed,0xa0,0x80],[0xf4,0x90,0x80,0x80]]) {
    const b=Buffer.alloc(80); b[8]=8;b[0]=invalid.length;b.set(invalid,16);
    assert.throws(()=>read(b));
  }
  for (const [i,v] of [[0,65],[7,1],[8,0],[8,101]]) {
    const b=Buffer.from(empty);b[i]=v;assert.throws(()=>read(b));
  }
  const b=encode({value:'ABC',spent:4}),answer=read(b);
  b.fill(0); assert.deepEqual(answer,{value:'ABC',spent:4});
  for (const v of ['\ud800','é'.repeat(33)]) assert.throws(()=>encode({value:v,spent:90}));
  assert.throws(()=>encode({value:'a',fault:'Limit',spent:2}));
});

test('only bounded direct Int holes and return-only String calls qualify',()=>{
  const wire=m.lower(t.full),{plan}=textLayout(t.full,wire);
  assert.throws(()=>moduleInput.lower(t.full));
  for (const literal of ['x'.repeat(65),'x'.repeat(54)+'${a}','${a}${b}${c}${a}','${missing}','${a+1}'])
    assert.throws(()=>m.lower(t.format(literal)));
  const [s,units]=JSON.parse(t.format('${a}'));
  assert.throws(()=>m.lower(pack(s.replace('a:Int','a:Bool').replace('print(0','print(true'),...units)));
  assert.throws(()=>m.lower(pack(s.replace('"${a}"','if true {"a"}else{"b"}'),...units)));
  assert.throws(()=>m.prepare(t.signed,wire,frame(Buffer.alloc(0))));
  for (const edit of [n=>n[2].pop(),n=>n[2][0]='c080',n=>n[2][0]='A0',n=>n[2][0]='00'.repeat(65),
    n=>n[3][0]=['const','Int',1,[]],n=>n[3][0][1]='Bool',n=>n[1]='Int']) {
    const bad=JSON.parse(wire);edit(bad[2].find(f=>f[2][0]==='string')[2]);
    assert.throws(()=>m.verify(JSON.stringify(bad)));
  }
  const p=JSON.parse(plan);
  assert.deepEqual(p[6],[0,8,16,64]);
  assert.equal(p[2].at(-1)[2],80);
  for (const edit of [x=>x[6][2]=8,x=>x[6][3]=65,x=>x[2].at(-1)[2]=16,x=>x[3][11]-=16]) {
    const bad=JSON.parse(plan);edit(bad);assert.throws(()=>validateText(t.full,JSON.stringify(bad)));
  }
});

test('larger text keeps interpreter limits and is refused without truncation',()=>{
  assert.equal(require('../../runelle/strings').MAX_TEXT,4096);
  for (const n of [4095,4096,4097]) {
    const text=t.format('x'.repeat(n)+'${a}'),[s,units]=JSON.parse(text);
    const evalSource=()=>run(s,Buffer.alloc(0),units);
    if (n===4095) assert.equal(evalSource(),'x'.repeat(4095)+'0');
    else assert.throws(evalSource,e=>e.detail?.code==='StringLimit');
    assert.throws(()=>m.lower(text));
  }
  const b=frame(t.scans.find(x=>x.length===35));
  const evalFull=m.prepare(t.full,m.lower(t.full),b);
  for (const fuel of [1214,1215,1243])
    assert.deepEqual(evalFull(fuel),{fault:'Limit',spent:1214});
  assert.deepEqual(evalFull(1244),{value:'bytes=35 digits=23 digitSum=93',spent:1244});
});
