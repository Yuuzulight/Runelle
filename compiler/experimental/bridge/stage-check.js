'use strict';

const assert=require('node:assert/strict');

// Only the test driver owns the count in 8. Cell 9 and the final drain
// are from the actual parser. Cells 0..4 and 32..279 belong to its helpers.
function profiles(sources) {
  const src=sources.parse.toString('ascii');
  const helpers=src.slice('system\n'.length,src.indexOf('art digit()'));
  const drain=src.slice(src.lastIndexOf(' while lt(get(9),get(3))'));
  assert(drain.startsWith(' while lt(get(9),get(3))'));
  return {stage:Buffer.from('system limit 496\n'+helpers+
    'art main()->Int{\n'+
    ' bump() if lt(ch(),0){bad()}else{} put(4,ch()) bump() if lt(ch(),0){bad()}else{} put(8,ch()) bump() open()\n'+
    ' while lt(get(3),get(8)){emit() put(4,get(3))}\n'+
    ' end() if eq(ch(),-1){}else{bad()}\n'+
    ' if lt(500,add(mul(2,get(3)),get(1))){bad()}else{}\n'+drain)};
}

// This model exposes no index or destination parameter. Only the final
// validated drain can publish a copy. Each prediction owns fresh storage.
class Stage {
  #data=new Uint8Array(248);
  #length=0;
  #closed=false;
  #failed=false;
  get length() {return this.#length;}
  append(value) {
    assert(!this.#closed && !this.#failed);
    if (this.#length===248 || !Number.isInteger(value) || value<0 || value>255) {
      this.#failed=true;
      this.#data.fill(0);
      this.#length=0;
      throw 2;
    }
    this.#data[this.#length++]=value;
  }
  finish(success) {
    assert(!this.#closed && typeof success==='boolean' && !(success && this.#failed));
    const bytes=Buffer.from(this.#data.subarray(0,success?this.#length:0));
    this.#data.fill(0);
    this.#length=0;
    this.#closed=true;
    return bytes;
  }
}

function predict(input,error=false) {
  const stage=new Stage(),events=[];
  let cursor=0,look,ticks=496;
  const put=(k,v)=>events.push(['put',k,v]);
  function bump() {
    events.push(['read',cursor]);
    if (cursor===input.length && error) throw 3;
    look=cursor<input.length?input[cursor++]:-1;
    put(0,look);
    if (look!==-1) put(1,cursor);
  }
  function tick() {
    events.push(['tick',ticks]);
    if (ticks===0) throw 6;
    ticks--;
  }
  function delimiter(value) {
    put(2,value);
    if (look!==value) throw 2;
    bump();
    while ([9,10,13,32].includes(look)) {tick();bump();}
  }
  try {
    bump();
    if (look<0) throw 2;
    const first=look;
    put(4,first);
    bump();
    if (look<0) throw 2;
    const n=look;
    put(8,n);
    bump();
    delimiter(40);
    for (let i=0;i<n;i++) {
      tick();
      const byte=i===0?first:i;
      stage.append(byte);
      put(32+i,byte);
      put(3,i+1);
      put(4,i+1);
    }
    delimiter(41);
    // Independent of the driver's count-based test. Reserve every
    // remaining tick before any write can escape.
    if (look!==-1 || ticks<stage.length) throw 2;
    const bytes=stage.finish(true);
    for (let i=0;i<bytes.length;i++) {
      tick();
      events.push(['write',bytes[i]]);
      put(9,i+1);
    }
    return {status:0,bytes,events};
  } catch (status) {
    assert([2,3,6].includes(status));
    assert(!events.some(([op])=>op==='write'));
    return {status,bytes:stage.finish(false),events};
  }
}

// Model only. Exercise each interruption point in the scalar visitor
// without changing its 10,000-visit budget or admitting these operations
// in v10. This AST transcribes bad() and emit() from the pinned parser.
function scalarCosts(reference,src) {
  const helper=src.slice(src.indexOf('art emit()'),src.indexOf('art digit()'));
  assert.equal(helper.match(/[a-z]+\s*\(|-?\d+/g).length-1,18);
  const call=i=>['call',i],length=['get',3];
  const bad=['body',[],['abort',2]];
  const emit=['body',[
    ['guard',['lt',length,248],[],[call(0)]],
    ['put',['add',32,length],['get',4]]
  ],['put',3,['add',length,1]]];
  const limit=2147483650,refused=2147483651;
  let cases=0;
  for (let available=0;available<=18;available++) {
    const arts=[bad,emit];
    let nodes=2+18+3; // bad, emit, outer add and its two calls
    // A call returning zero costs two. Calling the same earlier art
    // twice costs 1+2*n. A single wrapper adds exactly one visit.
    function filler(n) {
      if (n===2) {
        nodes++;
        return call(arts.push(['body',[],0])-1);
      }
      if (n%2===0 || n===3) {
        const child=filler(n-1);
        nodes++;
        return call(arts.push(['body',[],child])-1);
      }
      const child=filler((n-1)/2);
      nodes+=2;
      return call(arts.push(['body',[child],child])-1);
    }
    const entry=['add',filler(9999-available),call(1)];
    assert(nodes<=63 && arts.length<=41);
    for (const base of [0,247,248]) {
      const stage=new Stage();
      for (let i=0;i<base;i++) stage.append(i);
      let stored=false,advanced=false;
      const value=reference(arts,entry,{
        get(i) {
          assert(i===3 || i===4);
          return i===3?base:255;
        },
        put(i,v) {
          assert(base<248 && !advanced);
          if (!stored) {
            assert.deepEqual([i,v],[32+base,255]);
            stage.append(v);
            stored=true;
          } else {
            assert.deepEqual([i,v],[3,base+1]);
            advanced=true;
          }
          return 0;
        }
      });
      const full=base===248;
      assert.equal(value,available<(full?8:18)?limit:full?refused:0);
      assert.equal(stored,!full && available>=12);
      assert.equal(advanced,value===0);
      const bytes=stage.finish(advanced);
      assert.equal(bytes.length,advanced?base+1:0);
      if (advanced) assert.equal(bytes[base],255);
      cases++;
    }
  }
  assert.equal(cases,57);
}

function verify(dir,models,native,sources,reference) {
  scalarCosts(reference,sources.parse.toString('ascii'));
  const {stage:interpret}=models;
  const {stage:execute}=native;
  const a=new Stage(),b=new Stage();
  a.append(255);
  assert.equal(b.length,0);
  for (const n of [-1,256,42.5,'9',NaN]) {
    const broken=new Stage();
    broken.append(1);
    assert.throws(()=>broken.append(n),e=>e===2);
    assert.throws(()=>broken.finish(true));
    assert.equal(broken.finish(false).length,0);
  }
  assert.equal(b.length,0);
  assert.deepEqual(a.finish(false),Buffer.alloc(0));
  assert.equal(a.length,0);
  assert.throws(()=>a.finish(true));
  assert.throws(()=>a.append(1));
  for (let i=0;i<248;i++) b.append(i);
  assert.throws(()=>b.append(0),e=>e===2);
  assert.equal(b.length,0);
  assert.throws(()=>b.finish(true));
  assert.equal(b.finish(false).length,0);

  const samples=[];
  const frame=(n,left=0,right=0,seed=255)=>Buffer.from(
    [seed,n,40,...Array(left).fill(32),41,...Array(right).fill(9)]);
  function check(input,want,error=false) {
    assert(input.length<=501);
    const {status,bytes,events}=predict(input,error);
    assert.equal(status,want);
    const usage={};
    assert.deepEqual(interpret(input,error,usage),{status,bytes});
    assert.deepEqual(usage.events,events);
    assert(usage.calls<=5 && usage.operands<=3 && usage.combined<=7);
    assert(usage.cells<=280 && usage.loops<=496);
    if (status) assert.equal(bytes.length,0);
    if (!error || !input.length) samples.push([error?null:input,status,bytes]);
  }
  for (let i=0;i<256;i++) check(frame(1,0,0,i),0);
  for (const n of [0,1,2,246,247,248,249,255]) check(frame(n),n<=248?0:2);
  for (const [n,l,r,status] of [
    [247,1,0,0],[247,1,1,0],[247,1,2,2],[248,0,1,2],
    [0,496,0,0],[0,495,1,0],[0,497,0,6],[0,496,1,6],
    [249,247,0,2],[249,248,0,6],[248,248,1,6],[248,248,0,2]
  ]) check(frame(n,l,r),status);
  for (const data of [[],[0],[0,1],[0,1,41],[0,1,40],[0,248,40,42],
    [0,248,40,41,0],[0,248,40,41,9,255],[0,249,40,42]]) check(Buffer.from(data),2);
  check(Buffer.from([0,3,40,9,10,13,32,41,32,13,10,9]),0);
  // Only the empty failing descriptor is available natively. Simulate
  // later read failures in the original interpreter at each cut point.
  const good=frame(7,2,1);
  for (let i=0;i<=good.length;i++) check(good.subarray(0,i),3,true);
  check(Buffer.from([0,249,40,41]),2,true);
  check(Buffer.from([0,1,41]),2,true);
  check(frame(248),0);
  check(frame(249),2);
  check(frame(0),0);
  assert.throws(()=>interpret(Buffer.alloc(502),false,{}));
  assert.equal(profiles(sources).stage.length,998);
  const counts=[0,0,0,0],results=[];
  for (const [input,status,expected] of samples) {
    const bytes=execute(input,status);
    assert.deepEqual(bytes,expected);
    counts[[0,2,3,6].indexOf(status)]++;
    results.push([status,bytes]);
  }
  assert.deepEqual(counts,[269,16,1,4]);
  console.log('57 scalar model interruption checks');
  console.log(samples.length,'bootstrap stage executions, success/refusal/read/limit',counts,
    'nine additional hosted read-error controls');
  return results;
}
module.exports={profiles,verify};
