'use strict';
// Pass the path to a trusted, locally built Stage-6 compiler.
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');

function check(rc) {
  const compile = (input, status = 0) => {
    const result = spawnSync(rc, ['--target', 'wasm32'], {input, timeout: 5000});
    assert.equal(result.status, status, input + '\n' + String(result.error || result.stderr));
    if (status) assert.equal(result.stdout.length, 0);
    return result.stdout;
  };
  const source = `
    export fn byte(p:u64,i:u64,n:u64)->i64 {return ptr_get8(p,i,n)}
    export fn poke(p:u64,i:u64,n:u64,x:i64)->i64 {return ptr_set8(p,i,n,x)}
    export fn integer(p:u64,i:u64,n:u64)->i64 {return ptr_get64(p,i,n)}
    export fn store(p:u64,i:u64,n:u64,x:i64)->i64 {return ptr_set64(p,i,n,x)}
    export fn real(p:u64,i:u64,n:u64)->f64 {return ptr_getf64(p,i,n)}
    export fn save(p:u64,i:u64,n:u64,x:f64)->i64 {return ptr_setf64(p,i,n,x)}
    export fn discard(p:u64,i:u64,n:u64)->i64 {
      let unused = ptr_get64(p,i,n)
      return 7
    }
    export fn sum(p:u64,n:u64)->i64 {
      let mut i = 0u64
      let mut total = 0i64
      while i < n {
        total = total + ptr_get64(p,i,n)
        i = i + 1u64
      }
      return total
    }`;
  const bytes = compile(source);
  assert.deepEqual(bytes, compile(source));
  assert(WebAssembly.validate(bytes));
  const mod = new WebAssembly.Module(bytes);
  assert.deepEqual(WebAssembly.Module.imports(mod), []);
  const names = ['byte', 'poke', 'integer', 'store', 'real', 'save', 'discard', 'sum'];
  assert.deepEqual(WebAssembly.Module.exports(mod), [
    {name:'memory', kind:'memory'}, ...names.map(name => ({name, kind:'function'}))
  ]);
  const api = new WebAssembly.Instance(mod).exports;
  const data = new DataView(api.memory.buffer);
  assert.equal(data.byteLength, 65536);
  assert.throws(() => api.memory.grow(1), RangeError);
  assert.equal(api.poke(65534n,1n,2n,-2n), 0n);
  assert.equal(data.getUint8(65535), 254);
  assert.equal(api.byte(65535n,0n,1n), 254n);
  for (let i = 0; i < 100; i++) data.setBigInt64(1 + 8*i, BigInt(i), true);
  assert.equal(api.sum(1n,100n), 4950n);
  assert.equal(api.store(0n,8191n,8192n,-7n), 0n);
  assert.equal(data.getBigInt64(65528,true), -7n);
  assert.equal(api.integer(0n,8191n,8192n), -7n);
  for (const x of [-0, Number.MIN_VALUE, -3.25]) {
    assert.equal(api.save(9n,1n,2n,x), 0n);
    assert.equal(data.getFloat64(17,true), x);
    assert.equal(api.real(9n,1n,2n), x);
  }
  assert.equal(api.discard(0n,0n,1n), 7n);
  assert.throws(() => api.discard(65529n,0n,1n), WebAssembly.RuntimeError);
  assert.throws(() => api.discard(0n,1n,1n), WebAssembly.RuntimeError);
  const before = Buffer.from(new Uint8Array(data.buffer));
  for (const [read,write,x,end] of [
    [api.byte,api.poke,7n,65536n], [api.integer,api.store,7n,65529n], [api.real,api.save,7,65529n]
  ]) {
    for (const args of [
      [0n,1n,1n], [0n,0n,0n], [end,0n,1n], [65535n,1n,2n],
      [1n<<32n,0n,1n], [0n,1n<<61n,-1n], [-1n,1n,2n], [0n,-1n,2n]
    ]) {
      assert.throws(() => read(...args), WebAssembly.RuntimeError);
      assert.throws(() => write(...args,x), WebAssembly.RuntimeError);
    }
  }
  assert.deepEqual(Buffer.from(data.buffer), before);
  assert.equal(new WebAssembly.Instance(mod).exports.byte(65535n,0n,1n), 0n);
  compile(source + '\nexport fn memory()->i64{return 0}', 2);
  // Use an otherwise valid buffer function so unrelated syntax failures
  // cannot account for the refusal. Check both sides of the declaration.
  const read = 'export fn read(p:u64)->i64{return ptr_get8(p,0u64,1u64)}';
  const baseline = compile(read);
  assert(WebAssembly.validate(baseline));
  for (const decl of [
    'import host', 'access host', 'extern fn outside(x:i64)->i64',
    'service Clock {fn now()->i64}', 'grant foundation Clock {art now()->i64}'
  ]) {
    compile(decl + '\n' + read, 2);
    compile(read + '\n' + decl, 2);
  }
  // Token-based controls must neither depend on a name blacklist nor
  // accidentally grant a host import to a locally defined helper.
  assert.deepEqual(compile('// import host\n' + read), baseline);
  const local = new WebAssembly.Module(compile(
    'fn outside()->i64{return 42} export fn read()->i64{return outside()}'));
  assert.deepEqual(WebAssembly.Module.imports(local), []);
  assert.equal(new WebAssembly.Instance(local).exports.read(), 42n);
  for (const unsupported of [
    'export fn memory()->i64{return 0}',
    'export fn fromHandle(h:Handle)->i64{return ptr_get8(u64(h),0u64,1u64)}',
    'export fn asHandle(x:u64)->Handle{return Handle(x)}',
    'fn hidden(x:u64)->i64{return ptr_get8(u64(r6_alloc(x)),0u64,1u64)}',
    'fn hidden(x:i64)->i64{return r6_write_byte(x)}',
    'fn hidden(x:u64)->i64{return r6_svc_get(x)}',
    'fn hidden()->i64{let s="host" return 0}',
    'fn hidden(p:u64)->i64{return ptr_get8(p,0u64)}',
    'fn hidden(p:u64)->i64{return ptr_get8(p,0u64,1u64,1)}',
    'fn hidden(p:u64)->i64{return ptr_set64(p,0u64,1u64)}',
    'fn hidden(p:u64)->i64{return ptr_setf64(p,0u64,1u64,',
    'extern', 'import'
  ]) compile(read + '\n' + unsupported, 2);
  const scalar = new WebAssembly.Module(compile('fn main()->i64{return 7}'));
  assert.deepEqual(WebAssembly.Module.imports(scalar), []);
  assert.deepEqual(WebAssembly.Module.exports(scalar), [{name:'main',kind:'function'}]);
  require('./check-axpy')(rc);
  require('./check-arena')(rc);
  require('./check-input')(rc);
  require('./check-prefix')(rc);
  require('./check-heap')(rc);
}
module.exports = check;
if (require.main === module) check(process.argv[2]);
