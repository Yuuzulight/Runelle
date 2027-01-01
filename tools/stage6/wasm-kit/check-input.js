'use strict';
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {spawnSync}=require('node:child_process');
const {grantInput,weightedSum}=require('./input');
function check(rc) {
  const args=['--target','wasm32','--wasm-input'];
  const source=readFileSync(join(__dirname,'input.runelle'),'utf8');
  function compile(input,options=args,status=0){
    const r=spawnSync(rc,options,{input,timeout:5000});
    assert.equal(r.status,status,String(r.stderr)+' '+input);
    if(status) assert.equal(r.stdout.length,0);
    return r.stdout;
  }
  const bytes=compile(source);
  assert.deepEqual(bytes,compile(source));
  const mod=new WebAssembly.Module(bytes);
  assert.deepEqual(WebAssembly.Module.imports(mod),[{module:'runelle',name:'input_at',kind:'function'}]);
  assert.throws(()=>new WebAssembly.Instance(mod,{}),TypeError);
  for (const n of [0,1,3,127,4096]){
    const data=BigInt64Array.from({length:n},(_,i)=>BigInt(i%17-7));
    const expected=data.reduce((s,v,i)=>s+v*BigInt(i+1),0n);
    const grant=grantInput(data);
    data.fill(99n);
    assert.equal(weightedSum(bytes,grant),expected);
    assert.equal(weightedSum(bytes,grant),expected);
  }
  const grant=grantInput(BigInt64Array.of(1n));
  assert.throws(()=>weightedSum(bytes,Object.create(grant)),/Missing/);
  for(const view of [[],new BigUint64Array(3),new BigInt64Array(4097),
    new BigInt64Array(new SharedArrayBuffer(8))]) assert.throws(()=>grantInput(view),TypeError);
  const changed=Buffer.from(bytes);
  changed[changed.length-1]^=1;
  assert.throws(()=>weightedSum(changed,grant),/digest/);
  assert.throws(()=>weightedSum(bytes,grantInput(BigInt64Array.of(0n,1n<<62n))),WebAssembly.RuntimeError);
  // The import index must precede all local functions, even if the extern
  // follows them. Exercise local calls, an exported memory and the import.
  const other=compile('fn plus(x:i64)->i64{return x+1} extern fn input_at(i:i64)->i64 '+
    'export fn save(i:i64)->i64{return ptr_set64(0u64,0u64,1u64,plus(input_at(i)))}');
  const api=new WebAssembly.Instance(new WebAssembly.Module(other),{runelle:{input_at:i=>i*2n}}).exports;
  assert.equal(api.save(11n),0n);
  assert.equal(new DataView(api.memory.buffer).getBigInt64(0,true),23n);
  // A nonzero import offset must also work past single-byte LEB indices.
  const helpers=Array.from({length:130},(_,i)=>'fn h'+i+'(x:i64)->i64{return x+'+i+'}').join(' ');
  const many=compile(helpers+' extern fn input_at(i:i64)->i64 '+
    'export fn test(x:i64)->i64{return h129(input_at(x))}');
  const shifted=new WebAssembly.Instance(new WebAssembly.Module(many),{runelle:{input_at:x=>x*3n}});
  assert.equal(shifted.exports.test(4n),141n);
  for(const opts of [args.slice(0,2),[...args,'--wasm-input'],['--wasm-input'],
    ['--target','ptx','--wasm-input'],['--target','spirv','--wasm-input']]) compile(source,opts,2);
  for(const bad of ['','import host','extern fn other(i:i64)->i64',
    'extern fn input_at(i:u64)->i64','extern fn input_at(i:i64)->u64',
    'extern fn input_at(i:i64,j:i64)->i64','extern fn input_at()->i64',
    'struct Box { x:i64 } extern fn input_at(i:Box)->i64',
    'extern fn input_at(i:i64)->i64 extern fn input_at(i:i64)->i64',
    'extern fn input_at(i:i64)->i64 extern fn other(x:i64)->i64',
    'extern fn input_at(i:i64)->i64 fn input_at(i:i64)->i64{return i}'])
    compile(bad+' export fn main()->i64{return 1}',args,2);
}
module.exports=check;
if(require.main===module)check(process.argv[2]);
