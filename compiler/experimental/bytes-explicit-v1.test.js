'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {run}=require('../../runelle/pure');
const {lower,model}=require('./bytes-ir-v1');
const {expand,check,replay}=require('./bytes-explicit-v1');
const {prefix,expressions,literals,divisions,repeats,reusablePCM}=require('./bytes-general-fixtures');

const fault=code=>e=>e.detail?.code===code;
function outcome(fn) {
  try { return {value:fn()}; }
  catch(e) {
    if (!['Division','Bounds','Overflow','Limit'].includes(e.detail?.code)) throw e;
    return {fault:e.detail.code};
  }
}

// Test-only exact budget probes using the existing interpreter. The call,
// repeat, count and seed use four visits, burn uses one per iteration,
// and keep reads its second parameter once only if the expression succeeds.
function probe(source,type,input,result) {
  const at=source.lastIndexOf('return ');
  const head=source.slice(0,at)+'fn burn(v:Int,i:Int)->Int{return v} '+
    'fn keep(k:Int,v:'+type+')->'+type+'{return v} return keep(repeat(';
  const tail=',0,burn),'+source.slice(at+7)+')';
  const count=10000-4-result.fuel-(result.fault ? 0 : 1);
  const exact=outcome(()=>run(head+count+tail,input));
  assert.deepEqual(exact,result.fault ? {fault:result.fault} : {value:result.value});
  assert.throws(()=>run(head+(count+1)+tail,input),fault('Limit'));
}

function compare(source,inputs,expectedFaultCounters) {
  const wire=lower(source), plan=expand(wire);
  assert.equal(expand(wire),plan);
  check(wire,plan);
  const type=JSON.parse(wire)[1].at(-1)[1];
  for (const input of inputs) {
    const actual=replay(wire,plan,input);
    const interpreted=outcome(()=>run(source,input));
    const oracle=outcome(()=>model(wire,input));
    if (actual.fault) {
      assert.deepEqual(interpreted,{fault:actual.fault});
      assert.deepEqual(oracle,interpreted);
      if (expectedFaultCounters)
        assert.deepEqual([actual.fuel,actual.byteReads],expectedFaultCounters(input));
    } else {
      assert.deepEqual(oracle.value,actual);
      assert.deepEqual(interpreted,{value:actual.value});
    }
    probe(source,type,input,actual);
  }
}

test('straight-line general fixtures, ordered input faults and exact interpreter budgets',t=>{
  const inputs=[Buffer.alloc(0),Buffer.from([0]),Buffer.from([1]),Buffer.from([1,127]),
    Buffer.from([1,128]),Buffer.from([2,0,255]),Buffer.alloc(255,255),Buffer.alloc(256,255)];
  let accepted=0, refused=0;
  for (const {source,fault:counters} of [...expressions,...literals,...divisions,...repeats,...reusablePCM]) {
    if (/\b(if|repeat)\b/.test(source)) {
      assert.throws(()=>expand(lower(source)),fault('UnsupportedExplicitOperation'));
      refused++;
    } else {
      compare(source,inputs,counters);
      accepted++;
    }
  }
  assert.deepEqual([accepted,refused],[56,39]);
  t.diagnostic(accepted*inputs.length+' comparisons, '+refused+' excluded programs');
});

test('exact PCM index, sign test and arithmetic fragments in separate straight-line calls',t=>{
  const pcm=reusablePCM[0].source;
  const wire=lower(pcm);
  assert.equal(createHash('sha256').update(wire).digest('hex'),
    'ba939c94634cb25f5bb167245b3e40a93a795c0deca756adda836aa73afcfd07');
  const functions=JSON.parse(wire)[1];
  const decode=functions[0][2][3];
  const call=functions[2][2][3][1][3][0];
  const [condition,positive,negative]=pcm.match(/return if (lt\(hi,128\)) \{([^}]+)\}\s+else \{([^}]+)\}/).slice(1);
  const read=pcm.match(/nearZero\((decode\(byte[^\n]+)\)/)[1];
  const inputs=[Buffer.alloc(0),Buffer.from([1])];
  for (const x of [-32768,-257,-256,-2,-1,0,1,2,127,128,255,256,32767]) {
    const b=Buffer.alloc(2); b.writeInt16LE(x); inputs.push(b);
  }
  for (const [i,body] of [condition,positive,negative].entries()) {
    const type=i===0?'Bool':'Int';
    const source=prefix+'fn decode(lo:Int,hi:Int)->'+type+'{return '+body+'} '+
      'fn sample(ok:Bool,i:Int)->'+type+'{return '+read+'} return sample(true,0)';
    const projected=JSON.parse(lower(source))[1];
    assert.deepEqual(projected[0][2],decode[i]);
    assert.deepEqual(projected[1][2][3],call[3]);
    compare(source,inputs);
  }
  t.diagnostic('45 fragment comparisons. Neither branch selection nor full PCM is lowered.');
});

test('fresh call sites, repeated parameters, unused arguments and first faults',()=>{
  const fn='fn twice(x:Int)->Int{return add(x,x)} ';
  compare(prefix+fn+'return add(twice(byte(input(),0)),twice(byte(input(),1)))',
    [Buffer.from([4]),Buffer.from([4,9])]);
  compare(prefix+'fn ignore(x:Int,y:Int)->Int{return y} return ignore(div(1,0),byte(input(),-1))',
    [Buffer.alloc(0)],()=>[4,0]);
  compare(prefix+'fn ignore(x:Int,y:Int)->Int{return y} return ignore(byte(input(),-1),div(1,0))',
    [Buffer.alloc(0)],()=>[4,0]);
});

test('reject malformed rows, reordered charges, stale IDs and cross-call substitutions before input',()=>{
  const wire=lower(prefix+'fn f(x:Int)->Int{return sub(x,x)} return add(f(1),f(2))');
  const plan=expand(wire);
  const mutate=edit=>{
    const v=JSON.parse(plan);
    edit(v[1],v);
    return JSON.stringify(v);
  };
  const corrupt=[
    null,{},'[]',' '+plan,plan.slice(0,-1),
    mutate((s,v)=>v[0]=2),mutate((s,v)=>v[2]=1),
    mutate(s=>s.shift()),mutate(s=>s.pop()),mutate(s=>s.push(s.at(-1))),
    mutate(s=>s.splice(1,0,s[0])),mutate(s=>s[1][1]=0),
    mutate(s=>[s[1],s[2]]=[s[2],s[1]]),
    mutate(s=>s.at(-1)[4].reverse()),
    mutate(s=>s.at(-1)[4][1]=s.at(-1)[4][0]),
    mutate(s=>s.at(-1)[4][0]=0),
    mutate(s=>s.find(r=>r[0]==='bind')[3]=[99]),
    mutate(s=>s.find(r=>r[0]==='bind')[2]=1),
    mutate(s=>s.find(r=>r[0]==='sub')[2]='Bool'),
    mutate(s=>s.find(r=>r[0]==='sub')[0]='add'),
    mutate(s=>s.find(r=>r[0]==='const')[3]=11),
    mutate(s=>s.find(r=>r[0]==='call')[1]=0),
    mutate(s=>{const p=s.filter(r=>r[0]==='param');p[2][4]=p[0][4];}),
    mutate(s=>{const p=s.filter(r=>r[0]==='call');p[1][4]=p[0][4];}),
  ];
  for (const bad of corrupt) assert.throws(()=>replay(wire,bad,undefined),fault('InvalidExplicitValues'));
  assert.throws(()=>check('[]',plan),fault('InvalidBytesIR'));
  assert.throws(()=>check(lower(prefix+'return add(1,2)'),plan),fault('InvalidExplicitValues'));
  assert.throws(()=>expand(lower(prefix+'fn dead()->Bool{return not(true)} return 0')),
    fault('UnsupportedExplicitOperation'));
});

test('snapshot validation precedes visits including unused input',()=>{
  const wire=lower(prefix+'return div(1,0)'), plan=expand(wire);
  for (const [data,code] of [[undefined,'MissingInput'],[Buffer.alloc(257),'InputLimit'],
    [new Uint8Array(new SharedArrayBuffer(1)),'InputType'],[{},'InputType']])
    assert.throws(()=>replay(wire,plan,data),fault(code));
  const other=lower(prefix+'return byte(input(),0)'), read=expand(other);
  const data=Uint8Array.of(1,127,2).subarray(1,2);
  Object.defineProperty(data,'length',{get(){throw Error('getter');}});
  assert.equal(replay(other,read,data).value,127);
  data[0]=255;
  assert.equal(replay(other,read,data).value,255);
  structuredClone(data.buffer,{transfer:[data.buffer]});
  assert.throws(()=>replay(other,read,data),fault('InputType'));
});

test('actual limit at 10000 visits, and a separate expansion ceiling',()=>{
  // f0() costs 2 visits. Each doubling costs twice its predecessor plus 2.
  const functions=Array.from({length:15},(_,i)=>'fn f'+i+'()->Int{return '+
    (i?'add(f'+(i-1)+'(),f'+(i-1)+'())':'0')+'} ').join('');
  function sum(cost) {
    if (cost===1) return '0';
    if (cost===2) return 'length(input())';
    if (cost===3) return 'add(0,0)';
    const i=Math.floor(Math.log2(cost))-2;
    return 'add(f'+i+'(),'+sum(cost-(2**(i+2)-1))+')';
  }
  const data=Buffer.alloc(0);
  for (const n of [9999,10000,10001]) {
    const source=prefix+functions+'return '+sum(n);
    const wire=lower(source), plan=expand(wire);
    assert.equal(JSON.parse(plan)[1].filter(row=>row[0]==='visit').length,n);
    const result=replay(wire,plan,data);
    assert.equal(result.fuel,Math.min(n,10000));
    if (n<=10000) {
      assert.equal(run(source,data),0);
      assert.deepEqual(result,model(wire,data));
    } else {
      assert.deepEqual(result,{fault:'Limit',fuel:10000,byteReads:0});
      assert.throws(()=>run(source,data),fault('Limit'));
      assert.throws(()=>model(wire,data),fault('Limit'));
    }
  }
  assert.throws(()=>expand(lower(prefix+functions+'return f14()')),fault('ExplicitExpansionLimit'));
});
