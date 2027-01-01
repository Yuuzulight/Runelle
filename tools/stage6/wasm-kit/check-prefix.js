'use strict';
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {spawnSync}=require('node:child_process');
const {grantInput,weightedSum,prefixSums}=require('./input');

function checkPrefix(rc) {
  const read=name=>readFileSync(join(__dirname,name));
  const input=Buffer.concat([read('arena.runelle'), read('prefix.runelle')]);
  function build(source) {
    const r=spawnSync(rc,['--target','wasm32','--wasm-input'],{input:source,timeout:5000});
    assert.equal(r.status,0,String(r.stderr));
    return r.stdout;
  }
  const bytes=build(input);
  assert.deepEqual(build(input),bytes);
  const denied=spawnSync(rc,['--target','wasm32'],{input,timeout:5000});
  assert.equal(denied.status,2);
  assert.equal(denied.stdout.length,0);
  assert(WebAssembly.validate(bytes));
  const mod=new WebAssembly.Module(bytes);
  assert.deepEqual(WebAssembly.Module.imports(mod),[{module:'runelle',name:'input_at',kind:'function'}]);
  assert.throws(()=>new WebAssembly.Instance(mod,{}),TypeError);

  for (const n of [0,1,125,126,127,252,253,4096]) {
    const data=BigInt64Array.from({length:n},(_,i)=>BigInt(i%29-14));
    const token=grantInput(data);
    let total=0n;
    const want=data.map(x=>total+=x);
    data.fill(99n);
    const storage=new BigInt64Array(n+2).fill(-42n);
    const out=storage.subarray(1,n+1);
    for(let replay=0;replay<2;replay++) {
      out.fill(7n);
      prefixSums(bytes,token,out);
      assert.deepEqual(out,want);
      assert.equal(storage[0],-42n);
      assert.equal(storage[n+1],-42n);
    }
  }
  const lo=-(1n<<63n),hi=(1n<<63n)-1n;
  const out=BigInt64Array.of(31n,45n);
  const good=grantInput(BigInt64Array.of(hi,lo));
  assert.throws(()=>prefixSums(bytes,Object.create(good),out),/Missing/);
  const altered=Buffer.from(bytes);
  altered[altered.length-1]^=1;
  assert.throws(()=>prefixSums(altered,good,out),/digest/);
  assert.throws(()=>prefixSums(build(read('input.runelle')),good,out),/size/);
  assert.throws(()=>weightedSum(bytes,good),/size/);
  assert.deepEqual(out,BigInt64Array.of(31n,45n));
  for (const bad of [new BigInt64Array(1),new BigInt64Array(3),new BigUint64Array(2),
    new BigInt64Array(new SharedArrayBuffer(16)),new BigInt64Array(new ArrayBuffer(16,{maxByteLength:32}))])
    assert.throws(()=>prefixSums(bytes,good,bad),TypeError);
  const detached=new BigInt64Array(0);
  detached.buffer.transfer();
  assert.throws(()=>prefixSums(bytes,grantInput(new BigInt64Array(0)),detached),TypeError);
  for (const [limit,step] of [[hi,1n],[lo,-1n]]) {
    const data=new BigInt64Array(129);
    data[125]=limit;
    data[127]=step;
    data[128]=-step; // A later cancellation must never conceal overflow.
    const token=grantInput(data);
    const output=new BigInt64Array(129).fill(17n);
    assert.throws(()=>prefixSums(bytes,token,output),WebAssembly.RuntimeError);
    assert.deepEqual(output,new BigInt64Array(129).fill(17n));
  }
  prefixSums(bytes,good,out);
  assert.deepEqual(out,BigInt64Array.of(hi,-1n));

  // Probe the exact guest in isolation. The production wrapper exposes
  // neither the page nor this fixed test harness's import.
  let calls=0;
  const fresh=()=>new WebAssembly.Instance(mod,{runelle:{input_at:i=>{
    calls++;
    return i===1n?1n:hi;
  }}}).exports;
  const api=fresh();
  const h=api.arena_alloc(2n);
  for(const start of [-1n,4095n,hi])
    assert.throws(()=>api.prefix_block(h,start,0n),WebAssembly.RuntimeError);
  assert.equal(calls,0);
  assert.throws(()=>api.prefix_block(h,0n,0n),WebAssembly.RuntimeError);
  assert.equal(calls,2);
  assert.equal(api.arena_load(h,0n),hi);
  assert.throws(()=>fresh().arena_load(h,0n),WebAssembly.RuntimeError);
  api.arena_release(h);
  assert.throws(()=>api.prefix_block(h,0n,0n),WebAssembly.RuntimeError);
  assert.equal(calls,2);
  const next=api.arena_alloc(2n);
  assert.notEqual(next,h);
  assert.equal(api.arena_load(next,0n),0n);
  api.arena_release(next);
}
module.exports=checkPrefix;
if (require.main===module) checkPrefix(process.argv[2]);
