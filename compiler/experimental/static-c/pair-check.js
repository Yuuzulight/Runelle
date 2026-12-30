'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs');
const path=require('node:path');
const {run}=require('../../../runelle/pure');
const {hash,min,max}=require('./corpus');
const {ticket,authorize,expected,transfer,check,select}=require('./pair');
const {rows,source,payload}=require('./pair-data');
const {linux,windows}=require('./pair-caller');
const host=require('./pair-grant');
const read=f=>fs.readFileSync(path.join(__dirname,f),'utf8').replaceAll('\r\n','\n');
const wire=read('pair-manifest.json'),manifest=JSON.parse(wire);

test('immutable Parts cross the consumer boundary with all 64 bits validated',()=>{
  const outcomes=[];
  for(const [x,y] of rows) {
    const s=source(x,y),word=expected(x,y),value=check(x,y,word);
    assert(Object.isFrozen(value));
    if(value.parts) {
      assert(Object.isFrozen(value.parts));
      assert.equal(Object.getPrototypeOf(value.parts),null);
      assert.notEqual(value.parts,transfer(s,x,y,word).parts);
      assert.throws(()=>{value.parts.quotient=0;},TypeError);
    } else assert(!Object.hasOwn(value,'parts'));
    outcomes.push(value.fault??value.value);
    for(let bit=0n;bit<64n;bit++)
      assert.throws(()=>transfer(s,x,y,word^(1n<<bit)),/Protocol/);
  }
  assert.deepEqual(outcomes,[42,-42,-40,40,max,min,32767,-32767,0,'Overflow','Division','Division']);
  const s=source(83,2);
  for(const bad of [0,NaN,null,{},Buffer.alloc(8),-1n,1n<<64n,3n<<48n])
    assert.throws(()=>transfer(s,83,2,bad),/Protocol/);
  // Swapping the quotient and remainder preserves the sum but changes both fields.
  assert.throws(()=>transfer(s,83,2,(41n<<32n)|1n),/Protocol/);
  assert.throws(()=>transfer(source(1,0),1,0,(2n<<48n)|1n),/Protocol/);
  assert.throws(()=>transfer(source(min,-1),min,-1,2n<<48n),/Protocol/);
});

test('exact two-field schema, static source and ABI only',()=>{
  authorize(ticket);
  for(const edit of [t=>t.returns.fields.reverse(),t=>t.returns.fields[1].type='UInt16',
    t=>t.returns.fields.pop(),t=>t.params[1].type='Int32',t=>t.params[0].type='Ptr',
    t=>t.maxCallBytes++,t=>t.variadic=true,t=>t.name='other',t=>t.library='other']) {
    const bad=JSON.parse(ticket); edit(bad);
    assert.throws(()=>authorize(JSON.stringify(bad)),/Signature/);
  }
  for(const [x,y] of [[min-1,1],[max+1,1],[0,-32769],[0,32768],[true,1],[1,1.5],[0,1n]])
    assert.throws(()=>expected(x,y),/Range/);
  const s=source(83,2);
  for(const bad of [s+' ',s.replaceAll('Parts','Other'),s.replace('quotient:Int','quotient:Bool'),
    s.replace('add(','sub('),s.replace('83','add(82,1)'),s.replace('sub(x','sub(y')])
    assert.throws(()=>select(bad,83,2),/Source/);
  assert.throws(()=>select(source(84,2),84,2),/Source/);
  assert.throws(()=>run('program return runelle_demo_parts(83,2)'),e=>e.detail?.code==='Unknown');
});

test('one-use grants bind target, row, return half, source, build and link',()=>{
  const h=host(),scope=['win32-x64',0,'low'];
  const start=(token=h.grant(...scope),m=wire,data=payload)=>h.begin(token,...scope,m,data);
  for(const token of [{},host().grant(...scope),h.grant('linux-x64',0,'image'),
    h.grant('win32-x64',1,'low'),h.grant('win32-x64',0,'high')])
    assert.throws(()=>start(token),/Denied/);
  assert.throws(()=>h.grant('darwin-x64',0,'low'),/Target/);
  assert.throws(()=>h.grant('win32-x64',rows.length,'low'),/Scope/);
  const token=h.grant(...scope);
  assert.throws(()=>start(token,wire,payload+' '),/Source/);
  assert.throws(()=>start(token),/Denied/);
  assert.throws(()=>start().consume(''),/Lifetime/);
  for(let i=0;i<wire.length;i++) {
    const bad=wire.slice(0,i)+String.fromCharCode(wire.charCodeAt(i)^1)+wire.slice(i+1);
    assert.throws(()=>start(undefined,bad),/Manifest/);
  }
  for(const target of ['linux-x64','win32-x64']) {
    const profile=manifest[target],win=target==='win32-x64';
    assert.deepEqual(profile.registers,win?['ecx','dx','rax']:['edi','si','rax']);
    const ref=read(win?'pair-windows.s':'pair-linux.s');
    for(const [i,pin] of (profile.rows??[profile]).entries()) {
      const asm=win?windows(rows[i]):linux(rows);
      for(const entry of win?['low','high']:['image']) {
        const receipts=[JSON.stringify([hash(read('pair.c')),hash(ref),hash(asm)]),
          JSON.stringify([profile.leaf,pin.caller]),pin[entry]];
        const stages=['inputs','objects','consume'];
        for(let j=0;j<=3;j++) {
          const s=h.begin(h.grant(target,i,entry),target,i,entry,wire,payload);
          for(let k=0;k<j;k++) s[stages[k]](receipts[k]);
          if(j<3) assert.throws(()=>s[stages[j]](receipts[j]+'!'),/Measurement/);
          assert.throws(()=>s.consume(pin[entry]),/Lifetime/);
        }
      }
    }
  }
});
