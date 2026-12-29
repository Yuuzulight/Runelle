'use strict';
const assert=require('node:assert/strict');
const {encodeFrame}=require('../bytes-frame-v1');
const {pcmOracle}=require('../bytes-native-checks');

function shuffle(items,seed) {
  const order=items.slice();
  for (let i=order.length-1;i>0;i--) {
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    const j=Math.floor(seed/2**32*(i+1));
    [order[i],order[j]]=[order[j],order[i]];
  }
  return order;
}

function timed(fn,reps,expected) {
  let sum=0;
  const start=process.hrtime.bigint();
  for (let i=0;i<reps;i++) sum+=fn();
  const elapsed=Number(process.hrtime.bigint()-start);
  assert.equal(sum,reps*Number(expected));
  return elapsed/reps;
}

function profile(api,corpus,mana,allocated) {
  console.log('kind,round,order,reps,executed,view_ns,prepare_ns,copy_result_ns,read_ns,kernel_prefix_ns,mana_ns,allocated_ns');
  for (const [idx,{kind,input,regions}] of corpus.entries()) {
    const decision=mana(input), blocks=[];
    const outputs=regions.map(r=>api.batch(r));
    const count=regions.reduce((n,r)=>n+Math.ceil(r.length/256),0);
    outer:for (const region of regions) for (let i=0;i<region.length;i+=256) {
      const b=region.subarray(i,i+256);
      blocks.push(encodeFrame(b));
      if (!pcmOracle(b).value) break outer;
    }
    const frames=Buffer.concat(blocks);
    const reps=blocks.length>4?300:2500;
    const inspect=fn=>{
      let n=0;
      for (const r of regions) n+=fn(r);
      return n;
    };
    const read=copy=>{
      for (const out of outputs) {
        const bytes=copy?api.exportCopy(out):out;
        if (!bytes.readBigInt64LE(bytes.length-16)) return false;
      }
      return true;
    };
    for (const out of outputs) assert.deepEqual(api.exportCopy(out),out);
    const methods=[
      ()=>timed(()=>inspect(api.viewCount),10000,count),
      ()=>timed(()=>inspect(api.transport),10000,count),
      ()=>timed(()=>read(true),4000,decision),
      ()=>timed(()=>read(false),10000,decision),
      ()=>api.current(frames)*blocks.length,
      ()=>timed(()=>mana(input),reps,decision),
      ()=>timed(()=>allocated(input),reps,decision),
    ];
    methods.forEach(f=>f());
    for (let i=0;i<6;i++) {
      const order=shuffle(methods.map((_,j)=>j),0x15ca71+idx*701+i*123457);
      const values=[];
      for (const j of order) values[j]=methods[j]();
      console.log([kind,i+1,order.join(''),reps,blocks.length,...values].join(','));
    }
  }
}
module.exports={profile};

// Randomize the six permutations in each block. Each method runs twice
// in each position, and all three receive identical prebuilt WAVs.
module.exports.compare=function compare(corpus,methods,rounds) {
  console.log('kind,round,order,reps,mana_ns,records_ns,decision_ns');
  for (const [idx,{kind,input,n}] of corpus.entries()) {
    const reps=n===32?600:6000;
    const expected=methods[0](input);
    const run=methods.map(fn=>()=>timed(()=>fn(input),reps,expected));
    run.forEach(f=>f());
    for (let base=0;base<rounds;base+=6) {
      const seed=(rounds*981713+idx*296111+base*1973)>>>0;
      const orders=shuffle(['012','021','102','120','201','210'],seed);
      for (const [i,order] of orders.entries()) {
        const results=[];
        for (const j of order) results[j]=run[j]();
        console.log([kind,base+i+1,order,reps,...results].join(','));
      }
    }
  }
};

module.exports.range=function range(corpus,methods,apis,rounds) {
  console.log('kind,round,order,calls,reps,mana_ns,allocated_ns,ranged_ns,allocated_call_ns,ranged_call_ns');
  for (const [idx,{kind,input,frames,n}] of corpus.entries()) {
    const reps=n===32?600:6000;
    const expected=methods[0](input);
    const run=methods.map(fn=>()=>timed(()=>fn(input),reps,expected));
    run.push(...apis.map(api=>()=>api.current(frames)));
    run.forEach(f=>f());
    for (let base=0;base<rounds;base+=6) {
      const orders=shuffle(['012','021','102','120','201','210'],rounds*7137+idx*5111+base*9929);
      for (const [i,wrapper] of orders.entries()) {
        const order=wrapper+(wrapper.indexOf('1')<wrapper.indexOf('2')?'34':'43');
        const results=[];
        for (const j of order) results[j]=run[j]();
        console.log([kind,base+i+1,order,n,reps,...results].join(','));
      }
    }
  }
};
