'use strict';
// Shared by Node and the Mozilla shell. No engine-specific trap strings.
function run(fixtures) {
  const W = WebAssembly;
  const equal = (a,b) => {
    if (!Object.is(a,b)) throw new Error(String(a)+' != '+String(b));
  };
  function throws(type,fn) {
    try { fn(); } catch (e) {
      if (e instanceof type) return;
      throw e;
    }
    throw new Error('Expected '+type.name);
  }
  function load(name,exports) {
    const bytes = Uint8Array.from(fixtures[name].bytes);
    equal(W.validate(bytes),true);
    const mod = new W.Module(bytes);
    bytes[0] ^= 1;
    equal(W.validate(bytes),false);
    equal(W.Module.imports(mod).map(x=>[x.module,x.name,x.kind].join('.')).join(),
      name==='input'?'runelle.input_at.function':'');
    equal(W.Module.exports(mod).map(x=>x.name).join(),exports);
    if (name==='input') return mod;
    const e = new W.Instance(mod).exports;
    if (e.memory) {
      equal(e.memory.buffer.byteLength,65536);
      throws(RangeError,()=>e.memory.grow(1));
    }
    return e;
  }
  const counts = {};
  for (const name of ['filter','matrix','tensor','window']) {
    const fn = name==='window'?'window_dot':name;
    const e = load(name,name==='filter'?fn:'memory,'+fn);
    const view = e.memory && new DataView(e.memory.buffer);
    const tally = counts[name] = {returned:0,range:0,overflow:0};
    for (const [args,[value,status]] of fixtures[name].rows) {
      const row = args.map(BigInt);
      equal(e[fn].length,row.length);
      if (view) row.forEach((x,i)=>view.setBigInt64(8*i,x,true));
      if (status==='0') {
        equal(e[fn](...row),BigInt(value));
        tally.returned++;
      } else {
        equal(status==='2'||status==='3',true);
        throws(W.RuntimeError,()=>e[fn](...row));
        tally[status==='2'?'range':'overflow']++;
      }
      if (view) row.forEach((x,i)=>equal(view.getBigInt64(8*i,true),x));
    }
    equal(Object.values(tally).every(x=>x>0),true);
  }
  for (const [name,p] of [['f32',24],['f64',53]]) {
    const {residual} = load(name,'residual');
    equal(residual(3,4,-1,2),4);
    // Adding one at the precision boundary rounds back to the even operand.
    equal(residual(2**p,1,1,1),0);
    equal(residual(1,1,-0.5,2),-0.25);
  }
  const a = load('arena','memory,arena_alloc,arena_length,arena_load,arena_store,arena_release');
  const h = a.arena_alloc(2n);
  equal(a.arena_store(h,1n,-1n),0n);
  throws(W.RuntimeError,()=>a.arena_store(h,2n,0n));
  equal(a.arena_load(h,1n),-1n);
  equal(a.arena_release(h),0n);
  const next = a.arena_alloc(2n);
  throws(W.RuntimeError,()=>a.arena_load(h,1n));
  equal(a.arena_load(next,1n),0n);

  const m = load('input','weighted_sum');
  throws(W.LinkError,()=>new W.Instance(m,{runelle:{}}));
  function sum(data,n,expected) {
    let calls = 0;
    const {weighted_sum} = new W.Instance(m,{runelle:{input_at(i) {
      equal(i,BigInt(calls));
      equal(calls<data.length,true);
      return data[calls++];
    }}}).exports;
    if (expected===undefined) throws(W.RuntimeError,()=>weighted_sum(n));
    else equal(weighted_sum(n),expected);
    equal(calls,data.length);
  }
  sum([],4097n);
  sum([],0n,0n);
  sum([1n,2n**62n],2n);
  sum([-1n,2n,3n],3n,12n);
  return counts;
}
if (typeof module==='object') module.exports = run;
else {
  if (typeof getBuildConfiguration!=='function') throw new Error('Expected Mozilla shell');
  print(JSON.stringify(run(JSON.parse(read(scriptArgs[0])))));
}
