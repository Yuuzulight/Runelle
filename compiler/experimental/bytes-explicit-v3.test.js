'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {run}=require('../../runelle/pure');
const {lower,model}=require('./bytes-ir-v1');
const {encodeFrame,openFrame}=require('./bytes-frame-v1');
const {prefix,repeats,reusablePCM}=require('./bytes-general-fixtures');
const {expand,check,replay}=require('./bytes-explicit-v3');
const v2=require('./bytes-explicit-v2');
const pcm=reusablePCM[0].source;
const fault=name=>e=>e.detail?.code===name;

function prepare(source) {
  const wire=lower(source), plan=expand(wire);
  check(wire,plan);
  assert.equal(expand(wire),plan);
  return data=>{
    const result=replay(wire,plan,data);
    if (result.fault) {
      assert.throws(()=>run(source,data),fault(result.fault));
      assert.throws(()=>model(wire,data),fault(result.fault));
    } else {
      assert.equal(run(source,data),result.value);
      assert.deepEqual(model(wire,data),result);
    }
    return result;
  };
}

test('full pinned PCM over every size, signed samples and loud positions',t=>{
  assert.equal(createHash('sha256').update(pcm).digest('hex'),
    'b7c8f4bbe33a7fb0a7433fb669124b25a94cd8e0b318463a597afa9c32095871');
  const wire=lower(pcm), compare=prepare(pcm);
  assert.equal(createHash('sha256').update(wire).digest('hex'),
    'ba939c94634cb25f5bb167245b3e40a93a795c0deca756adda836aa73afcfd07');
  let cases=0;
  function scan(b) {
    const r=compare(b);
    const owner=openFrame(encodeFrame(b));
    assert.deepEqual(owner.execute(wire),r);
    let quiet=b.length>0 && b.length%2===0, reads=0;
    while (quiet && reads<b.length) {
      quiet=Math.abs(b.readInt16LE(reads))<=1;
      reads+=2;
    }
    assert.equal(r.value,quiet);
    assert.equal(r.byteReads,reads);
    cases++;
    return r;
  }
  for (let n=0;n<=256;n++) scan(Buffer.alloc(n));
  for (const n of [1,2,3,16,31,64,127,128])
    for (const pos of new Set([0,Math.floor(n/2),n-1]))
      for (const x of [-32768,-32767,-256,-129,-128,-2,-1,0,1,2,127,128,255,256,32767]) {
        const b=Buffer.alloc(2*n);
        for (let i=0;i<n;i++) b.writeInt16LE(i===pos?x:i%3-1,2*i);
        scan(b);
      }
  for (const [at,cost] of [[0,433],[254,4116]]) {
    const b=Buffer.alloc(256);
    b.writeInt16LE(2,at);
    assert.equal(scan(b).fuel,cost);
  }
  assert.equal(scan(Buffer.alloc(256,255)).fuel,4372);
  assert.equal(cases,575);
  t.diagnostic(cases+' full PCM comparisons');
});

test('PCM interpreter fuel bracket on either side of the last selected visit',()=>{
  const compare=prepare(pcm);
  for (const b of [Buffer.alloc(0),Buffer.alloc(255),Buffer.alloc(256),
    Buffer.alloc(256,255),Buffer.alloc(256,2)]) {
    const r=compare(b);
    const padded=n=>pcm.replace('return silent_pcm16_chunk(length(input()))',
      'fn burn(a:Int,i:Int)->Int{return a} return add(repeat('+n+
      ',0,burn),if silent_pcm16_chunk(length(input())) {1} else {0})');
    // add, repeat, count, seed, if and selected literal are six visits.
    const exact=10000-r.fuel-6;
    assert.equal(run(padded(exact),b),Number(r.value));
    assert.throws(()=>run(padded(exact+1),b),fault('Limit'));
  }
});

test('all trusted repeat fixtures including nested activations and competing faults',t=>{
  let count=0, failures=0;
  for (const fixture of repeats) {
    const compare=prepare(fixture.source);
    assert.throws(()=>v2.expand(lower(fixture.source)),fault('UnsupportedExplicitOperation'));
    for (const b of [Buffer.alloc(0),Buffer.from([1]),Buffer.from([255,2]),Buffer.alloc(256,255)]) {
      const r=compare(b);
      if (r.fault) {
        failures++;
        assert.deepEqual([r.fuel,r.byteReads],fixture.fault(b));
      }
      count++;
    }
  }
  assert.equal(count,136);
  t.diagnostic(count+' repeat comparisons including '+failures+' faults');
});

test('a changing branch reads current data, preserving the first failing iteration',()=>{
  const head=prefix+'fn step(a:Int,i:Int)->Int{return if eq(byte(input(),i),0) '+
    '{add(a,i)} else {div(a,0)}} ';
  const compare=prepare(head+'return repeat(4,1,step)');
  function bracket(b) {
    const r=compare(b);
    const padded=n=>head+'fn burn(a:Int,i:Int)->Int{return a} return add(repeat('+
      n+',0,burn),repeat(4,1,step))';
    assert.throws(()=>run(padded(9996-r.fuel),b),fault(r.fault));
    assert.throws(()=>run(padded(9997-r.fuel),b),fault('Limit'));
    return r;
  }
  for (let i=0;i<4;i++) {
    const b=Buffer.alloc(i+1);
    b[i]=1;
    assert.deepEqual(bracket(b),{fault:'Division',fuel:3+9*(i+1),byteReads:i+1});
    assert.deepEqual(bracket(Buffer.alloc(i)),{fault:'Bounds',fuel:8+9*i,byteReads:i});
  }
  assert.deepEqual(compare(Buffer.alloc(4)),{value:7,fuel:39,byteReads:4});
});

test('reject forged loop bindings, stale body uses, reordered charges and exit leaks',t=>{
  const source=prefix+'fn inc(a:Int,i:Int)->Int{return add(a,i)} '+
    'return add(repeat(2,4,inc),repeat(0,6,inc))';
  const wire=lower(source), plan=expand(wire);
  const edits=[
    (l,n,e,s,p)=>p[0]=2, (l,n,e,s,p)=>p[2]=n[0][2],
    l=>l[0][4].reverse(), l=>l[0][5]=l[0][6], l=>l[1][6]=l[0][6],
    l=>l[0][2]='Bool', l=>l[0][3]=1, (l,n)=>l[0][4][1]=n[0][2],
    (l,n,e,s)=>s.find(r=>r[0]==='param')[4][0]=l[0][4][1],
    (l,n,e,s)=>s.find(r=>r[0]==='param')[4][0]=l[0][6],
    (l,n,e,s)=>s.filter(r=>r[0]==='param')[2][4][0]=l[0][5],
    (l,n)=>n[0][2]=l[0][5], (l,n)=>n[1][2]=n[0][2],
    (l,n)=>n[0][3]=l[0][5], (l,n)=>n[1][1]=n[0][1],
    (l,n,e)=>e[0][3]=n[0][2], (l,n,e)=>e[1][2]='Bool',
    (l,n,e,s)=>s.at(-1)[4][0]=n[0][2], (l,n,e,s)=>s.at(-1)[4][1]=l[1][6],
    (l,n,e,s)=>s.splice(s.indexOf(l[1])+1,1),
    (l,n,e,s)=>s.splice(s.indexOf(n[0]),1),
    (l,n,e,s)=>s.splice(s.indexOf(e[0]),0,e[0]),
    (l,n,e,s)=>s.splice(s.indexOf(l[0]),0,['visit',l[0][1]]),
    (l,n,e,s)=>s.splice(s.indexOf(n[0]),2,e[0],n[0]),
    l=>l[0].push(999),
  ];
  for (const edit of edits) {
    const p=JSON.parse(plan), s=p[1], rows=op=>s.filter(r=>r[0]===op);
    edit(rows('loop'),rows('next'),rows('exit'),s,p);
    const bad=JSON.stringify(p);
    assert.notEqual(bad,plan);
    assert.throws(()=>replay(wire,bad,undefined),fault('InvalidExplicitValues'));
  }
  assert.throws(()=>v2.check(wire,plan),fault('UnsupportedExplicitOperation'));
  const simple=lower(prefix+'return 1');
  assert.throws(()=>check(simple,v2.expand(simple)),fault('InvalidExplicitValues'));
  assert.throws(()=>expand(lower(prefix+'return not(true)')),fault('UnsupportedExplicitOperation'));
  t.diagnostic(edits.length+' corrupt plans rejected');
});

test('PCM snapshot validation precedes visits and malformed frames fail separately',()=>{
  const w=lower(pcm), plan=expand(w);
  for (const [b,code] of [[undefined,'MissingInput'],[null,'InputType'],[[], 'InputType'],
    [Buffer.alloc(257),'InputLimit'],[new Uint8Array(new SharedArrayBuffer(2)),'InputType']]) {
    for (const fn of [()=>run(pcm,b),()=>model(w,b),()=>replay(w,plan,b)])
      assert.throws(fn,fault(code));
  }
  assert.throws(()=>openFrame(encodeFrame(undefined)).execute(w),fault('MissingInput'));
  for (const [i,v] of [[0,2],[5,2],[7,1],[263,1]]) {
    const f=encodeFrame(Buffer.alloc(2));
    f[i]=v;
    assert.throws(()=>openFrame(f),fault('InvalidBytesFrame'));
  }
  const b=Buffer.alloc(2), f=encodeFrame(b), owner=openFrame(f);
  const r=replay(w,plan,b);
  f.fill(255);
  b.fill(2);
  assert.deepEqual(owner.execute(w),r);
  assert.equal(r.value,true);
  assert.equal(replay(w,plan,b).value,false);
});
