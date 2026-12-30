'use strict';
// Fixed checked sources only. Never accept Rust, Wasm or an executable from
// the caller. Use the unmodified source emitter and separate probe artifacts.
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const fs=require('node:fs');
const {join}=require('node:path');
const {evaluateModule}=require('../../../ir/evaluator');
const {emitPureWithType}=require('../../pure');
const {compileSource}=require('../typed-slots/source');
const {sourceCases}=require('../typed-slots/source-fixtures');
const pins=require('./source-hashes.json');
const hash=data=>createHash('sha256').update(data).digest('hex');
assert.equal(process.argv.length,2);
assert.equal(process.cwd(),join(__dirname,'../../..'));
assert.equal(process.platform+'-'+process.arch,'linux-x64');
assert.equal(process.env.RUNELLE_RUSTC,undefined);
const rows=sourceCases();
assert.equal(rows.length,68);
assert.equal(pins.length,34);
const budgets=[...Array.from({length:151},(_,i)=>i),255,1024,5000,9995,9996,9997,9998,9999,10000];
const codes={Overflow:2147483648,Division:2147483649,Limit:2147483650};
const dir=fs.mkdtempSync('/tmp/runelle-parity-');
const file=name=>join(dir,name);
const write=(name,data)=>fs.writeFileSync(file(name),data,{flag:'wx'});
const env={PATH:process.env.PATH,LC_ALL:'C',RUSTUP_AUTO_INSTALL:'0'};
for(const key of ['HOME','LD_LIBRARY_PATH','RUSTUP_HOME','CARGO_HOME','RUSTUP_TOOLCHAIN'])
  if(process.env[key])env[key]=process.env[key];
function run(command,args,status=0) {
  const p=spawnSync(command,args,{cwd:dir,env,timeout:30000,killSignal:'SIGKILL',maxBuffer:262144});
  assert.ifError(p.error);
  assert.equal(p.signal,null);
  assert.equal(p.status,status,p.stderr.toString()||p.stdout.toString());
  assert.equal(p.stderr.length,0,p.stderr.toString());
  return p.stdout;
}
function nativeCLI(source,name,expected) {
  write(name,source);
  const bad=typeof expected==='string';
  const output=run(process.execPath,[join(process.cwd(),'cli.js'),'native',file(name),'--format=json'],bad?1:0);
  const report=JSON.parse(output);
  assert.equal(report.command,'native');
  assert.equal(report.exitCode,bad?1:0);
  assert.equal(report.ok,!bad);
  assert.equal(bad?report.diagnostic.code:report.result,expected);
}

// The emitter's private run function accepts &mut u32. Expose both the
// signed result or positive fault word and all 14 budget bits in one i64.
const probe=`
#[no_mangle]
pub extern "C" fn observe(mut fuel:u32)->i64 {
    let raw = match run(&mut fuel) {
        Ok(v) => v as i64, Err(e) => 2147483647i64 + e as i64
    };
    (raw << 16) | i64::from(fuel)
}
`;
function wasm(name,rs) {
  run('rustc',[...flags,rs,'--target=wasm32-unknown-unknown','--crate-type=cdylib',
    '-Clink-arg=--threads=1','-Cpanic=abort','-o',name]);
  const data=fs.readFileSync(file(name));
  assert(WebAssembly.validate(data));
  const mod=new WebAssembly.Module(data);
  assert.deepEqual(WebAssembly.Module.imports(mod),[]);
  return {digest:hash(data),api:new WebAssembly.Instance(mod).exports};
}
const flags=['--edition=2021','-Dwarnings','-Ccodegen-units=1','--remap-path-prefix='+dir+'=/runelle'];
const counts={success:0,Overflow:0,Division:0,Limit:0};
try {
  const compiler=run('rustc',['-vV']).toString().trim();
  assert(compiler.includes('host: x86_64-unknown-linux-gnu'));
  console.log(JSON.stringify({compiler,node:process.version,v8:process.versions.v8,budgets}));
  const refusals=[...require('../../scalar-cases').invalid.map(([s,c])=>['program '+s,c]),
    ['program input Bytes return 1','UnsupportedBytes'],
    ['system wards return 1','UnsupportedWard'],
    ['program strings return 1','UnsupportedStrings'],
    ['program const a:Int=3; return a','UnsupportedConstants'],
    ['module Bad','UnsupportedModules'],
    ['program return if true {1} else {Host.Read<Text>}','Unknown']];
  for(const [i,[src,code]] of refusals.entries()){
    const expected=e=>e.detail?.code===code;
    assert.throws(()=>emitPureWithType(src),expected);
    for(const opt of [false,true])assert.throws(()=>compileSource(src,'linux-x64',opt),expected);
    nativeCLI(src,'bad'+i+'.runelle',code);
  }
  console.log(JSON.stringify({refusals:refusals.map(([,code])=>code)}));
  for(const [i,pin] of pins.entries()){
    const [,original,{source,want}]=rows[i*2];
    const [,optimized,other]=rows[i*2+1];
    assert.equal(hash(source),pin);
    assert.equal(other.source,source);
    const {rust,rootType}=emitPureWithType(source);
    assert.equal(rootType,original.functions[original.entry].returnType);
    nativeCLI(source,'case'+i+'.runelle',want);
    const raw=BigInt(typeof want==='string'?codes[want]:Number(want));
    const base='case'+i;
    write(base+'.rs',rust);
    const standard=wasm(base+'.wasm',base+'.rs');
    assert.equal(standard.api.execute(),raw);
    assert.equal(standard.api.execute(),raw);
    write(base+'probe.rs',rust+'\n'+probe);
    const observed=wasm(base+'probe.wasm',base+'probe.rs');
    assert.equal(observed.api.execute(),raw);
    write(base+'main.rs',`
#[path="${base}probe.rs"] mod scalar;
use std::io::Write;
fn main() {
    let mut out=std::io::stdout().lock();
    for fuel in [${budgets.join(',')}] {
        out.write_all(&scalar::observe(fuel).to_le_bytes()).unwrap();
    }
}
`);
    run('rustc',[...flags,base+'main.rs','-o',base]);
    const data=run(file(base),[]);
    assert.equal(data.length,8*budgets.length);
    const trace=[];
    for(const [k,fuel] of budgets.entries()){
      const r=evaluateModule(original,{fuel});
      assert.deepEqual(evaluateModule(optimized,{fuel}),r);
      const word=BigInt(r.ok?r.raw:codes[r.fault]);
      const packed=(word<<16n)|BigInt(r.fuelRemaining);
      const label='source '+i+' budget '+fuel;
      assert.equal(data.readBigInt64LE(k*8),packed,label+' native');
      assert.equal(observed.api.observe(fuel),packed,label+' Wasm');
      counts[r.ok?'success':r.fault]++;
      trace.push([fuel,Number(word),r.fuelRemaining]);
    }
    const used=evaluateModule(original).fuelUsed;
    assert(budgets.includes(used-1)&&budgets.includes(used));
    if(used<10000)assert(budgets.includes(used+1));
    console.log(JSON.stringify({i,pin,rootType,want,used,rust:hash(rust),wasm:standard.digest,
      wasmProbe:observed.digest,nativeTrace:hash(data),trace}));
  }
  console.log(JSON.stringify({sources:pins.length,perProbe:budgets.length*pins.length,counts}));
} finally { fs.rmSync(dir,{recursive:true,force:true}); }
