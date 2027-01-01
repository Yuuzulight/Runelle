'use strict';
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {join}=require('node:path');
const {withHeap,grantInput}=require('./input');

function checkHeap(rc) {
  const build=(name,...args)=>execFileSync(rc,
    ['--target','wasm32',...args,join(__dirname,name+'.runelle')],{timeout:5000});
  const owner=build('arena'), consumer=build('input','--wasm-input');
  assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(owner)),[]);
  const mod=new WebAssembly.Module(consumer);
  assert.deepEqual(WebAssembly.Module.imports(mod),
    [{module:'runelle',name:'input_at',kind:'function'}]);
  assert.deepEqual(WebAssembly.Module.exports(mod),[{name:'weighted_sum',kind:'function'}]);
  const scope=body=>withHeap(owner,consumer,body);
  const changed=bytes=>{ const b=Buffer.from(bytes); b[b.length-1]^=1; return b; };
  for (const [a,b] of [[consumer,owner],[changed(owner),consumer],[owner,changed(consumer)]])
    assert.throws(()=>withHeap(a,b,()=>assert.fail('Unexpected grant')),/size|digest/);

  const escaped=scope(api=>{
    const {alloc,store,load,grant,weighted,revoke,release}=api;
    for (const n of [0n,127n,-1n,1,2n**64n+1n]) assert.throws(()=>alloc(n),RangeError);
    const block=alloc(126n);
    for(let i=0n;i<126n;i++) store(block,i,i-30n);
    for (const bad of [-1n,126n,1n<<64n,1]) {
      assert.throws(()=>load(block,bad),RangeError);
      assert.throws(()=>store(block,bad,7n),RangeError);
      assert.throws(()=>grant(block,bad,1n),RangeError);
    }
    assert.throws(()=>grant(block,125n,2n),RangeError);
    assert.throws(()=>grant(block,0n,0n),RangeError);
    assert.throws(()=>store(block,0n,1n<<63n),RangeError);
    assert.equal(load(block,0n),-30n);
    const read=grant(block,19n,107n);
    for (const bad of [block,Object.create(read),grantInput(BigInt64Array.of(1n))])
      assert.throws(()=>weighted(bad),/token/);
    assert.throws(()=>load(read,0n),/token/);
    assert.throws(()=>store(block,0n,0n),/frozen/);
    assert.throws(()=>grant(block,0n,1n),/frozen/);
    let want=0n;
    for(let i=0n;i<107n;i++) want+=(i-11n)*(i+1n);
    assert.equal(weighted(read),want);
    assert.equal(weighted(read),want);
    scope(other=>{
      const own=other.alloc(126n);
      assert.equal(other.load(own,0n),0n);
      assert.throws(()=>other.load(block,0n),/token/);
      assert.throws(()=>other.weighted(read),/token/);
    });
    revoke(read);
    assert.throws(()=>weighted(read),/token/);
    assert.throws(()=>revoke(read),/token/);
    store(block,1n,1n<<62n);
    const fail=grant(block,0n,2n);
    assert.throws(()=>weighted(fail),WebAssembly.RuntimeError);
    assert.equal(load(block,1n),1n<<62n);
    release(block);
    const reused=alloc(2n);
    assert.equal(load(reused,1n),0n);
    assert.throws(()=>weighted(fail),/token/);
    assert.throws(()=>release(block),/token/);
    for(let i=1;i<64;i++) alloc(1n);
    assert.throws(()=>alloc(1n),/exhausted/);
    const cap=grant(reused,0n,2n);
    assert.equal(weighted(cap),0n);
    return ()=>weighted(cap);
  });
  assert.throws(escaped,/closed/);
  let late;
  assert.throws(()=>scope(({alloc,store,grant,weighted})=>{
    late=alloc;
    const h=alloc(2n);
    store(h,0n,(1n<<63n)-1n);
    store(h,1n,1n);
    weighted(grant(h,0n,2n));
  }),WebAssembly.RuntimeError);
  assert.throws(()=>late(1n),/closed/);
}
module.exports=checkHeap;
if(require.main===module)checkHeap(process.argv[2]);
