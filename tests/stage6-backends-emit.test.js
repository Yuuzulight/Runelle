'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const STDLIB6_DIR = path.join(REPO_ROOT, 'stdlib', 'stage6');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STAGE6_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage6');

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

const SHARED_RC6 = '/tmp/rc6_shared/rc6_3';
const SHARED_RT6_OBJ = '/tmp/rc6_shared/runtime-stage6-vheap.o';
const OUT_BACKENDS_DIR = '/tmp/test_s6_backends';

function runRc6(compiler, args) {
  return spawnSync(compiler, args, { env: CLEAN_ENV, maxBuffer: 64 << 20, timeout: 60000 });
}

function mustRunRc6(compiler, args) {
  const res = runRc6(compiler, args);
  assert.equal(
    res.status,
    0,
    `${path.basename(compiler)} ${args.join(' ')} failed (${res.status}): ${res.stderr ? res.stderr.toString('utf8') : ''}`
  );
  return res;
}

function acquireCompiler(tmp) {
  if (fs.existsSync(SHARED_RC6) && fs.existsSync(SHARED_RT6_OBJ)) {
    return { rc6: SHARED_RC6, rt6Obj: SHARED_RT6_OBJ };
  }
  const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));
  const rt4Src = path.join(STAGE4_DIR, 'runtime-stage4.c');
  const rc4OptSrc = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
  const rt6Src = path.join(STAGE6_DIR, 'runtime-stage6-vheap.c');
  const rc6SsaSrc = path.join(STAGE6_DIR, 'runellec6-ssa.runelle');
  const rc6SelfSrc = path.join(STAGE6_DIR, 'runellec6-selfhost.runelle');

  const rt4Obj = path.join(tmp, 'runtime-stage4.o');
  const rt6Obj = path.join(tmp, 'runtime-stage6-vheap.o');
  execFileSync('gcc', ['-std=c11', '-O2', '-c', rt4Src, '-o', rt4Obj], { env: CLEAN_ENV, timeout: 30000 });
  execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', rt6Src, '-o', rt6Obj], {
    env: CLEAN_ENV,
    timeout: 30000,
  });

  const boot = bootstrapStage4Compilers(path.join(tmp, 'boot'), ['linux-x64']);
  const rc4 = boot['linux-x64'];
  const c4 = (comp, srcBuf, outObj) => {
    const r = spawnSync(comp, [], { input: srcBuf, env: CLEAN_ENV, maxBuffer: 64 << 20, timeout: 60000 });
    assert.equal(r.status, 0, `${path.basename(comp)} failed: ${r.stderr.toString('utf8')}`);
    fs.writeFileSync(outObj, r.stdout);
  };
  const rc4OptBuf = fs.readFileSync(rc4OptSrc);
  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? rc4 : path.join(tmp, `rc4opt_${i - 1}`);
    const obj = path.join(tmp, `rc4opt_${i}.o`);
    c4(prev, rc4OptBuf, obj);
    execFileSync('gcc', ['-no-pie', obj, rt4Obj, '-o', path.join(tmp, `rc4opt_${i}`)], { env: CLEAN_ENV, timeout: 30000 });
  }
  c4(path.join(tmp, 'rc4opt_3'), fs.readFileSync(rc6SsaSrc), path.join(tmp, 's0.o'));
  const s0 = path.join(tmp, 's0');
  execFileSync('gcc', ['-no-pie', path.join(tmp, 's0.o'), rt4Obj, '-o', s0], { env: CLEAN_ENV, timeout: 30000 });

  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? s0 : path.join(tmp, `rc6_${i - 1}`);
    const obj = path.join(tmp, `rc6_${i}.o`);
    mustRunRc6(prev, [rc6SelfSrc, '-o', obj]);
    execFileSync('gcc', ['-no-pie', obj, rt6Obj, '-o', path.join(tmp, `rc6_${i}`)], { env: CLEAN_ENV, timeout: 30000 });
  }
  return { rc6: path.join(tmp, 'rc6_3'), rt6Obj };
}

function extractTextSection(target, buf) {
  if (target === 'arm64-elf') {
    const shoff = Number(buf.readBigUInt64LE(40));
    const off = Number(buf.readBigUInt64LE(shoff + 64 + 24));
    const sz = Number(buf.readBigUInt64LE(shoff + 64 + 32));
    return buf.subarray(off, off + sz);
  }
  if (target === 'arm64-macho') {
    const sz = Number(buf.readBigUInt64LE(32 + 72 + 40));
    const off = buf.readUInt32LE(32 + 72 + 48);
    return buf.subarray(off, off + sz);
  }
  throw new Error(`Unsupported target ${target}`);
}

// Decode only the emitted predicated shared-memory reduction. All input
// products below are small integers so the independent sum is exact in f32.
function checkDotReduction(ptx) {
  const lines = ptx.trim().split('\n').map(line => line.trim());
  const start = lines.indexOf('bar.sync 0;');
  assert.ok(start > 0);
  assert.equal(lines[start - 1], 'st.shared.f32 [%rd7], %f1;');
  const rounds = [];
  let pc = start + 1;
  while (lines[pc]?.startsWith('setp.lt.u32')) {
    const [, limit] = /^setp\.lt\.u32 %p1, %r2, (\d+);$/.exec(lines[pc++]);
    const [, stride] = /^add\.u32 %r7, %r2, (\d+);$/.exec(lines[pc++]);
    assert.equal(lines[pc++], 'setp.lt.and.u32 %p2, %r7, %r4, %p1;');
    const [, offset] = /^@%p2 ld\.shared\.f32 %f4, \[%rd7\+(\d+)\];$/.exec(lines[pc++]);
    assert.equal(lines[pc++], '@%p2 add.rn.f32 %f1, %f1, %f4;');
    assert.equal(lines[pc++], '@%p2 st.shared.f32 [%rd7], %f1;');
    assert.equal(lines[pc++], 'bar.sync 0;');
    rounds.push({limit: Number(limit), stride: Number(stride), partner: Number(offset) / 4});
  }
  assert.equal(rounds.length, 8);
  assert.equal(lines[pc++], 'setp.ne.u32 %p2, %r2, 0;');
  assert.equal(lines[pc++], '@%p2 bra L_DONE;');
  assert.equal(lines[pc++], 'mul.wide.u32 %rd9, %r3, 4;');
  assert.equal(lines[pc++], 'add.s64 %rd3, %rd3, %rd9;');
  assert.equal(lines[pc], 'st.global.f32 [%rd3], %f1;');

  for (let width = 1; width <= 256; width++) {
    for (const valid of [0, Math.floor(width / 2), width - 1, width]) {
      const shared = new Float32Array(width);
      let expected = 0;
      for (let i = 0; i < valid; i++) {
        shared[i] = (i - 17) * (1 + i % 7);
        expected += shared[i];
      }
      for (const {limit, stride, partner} of rounds) {
        for (let lane = 0; lane < width; lane++) {
          if (lane < limit && lane + stride < width) {
            const src = lane + partner;
            assert.ok(Number.isInteger(src) && src >= limit && src < width);
            shared[lane] += shared[src];
          }
        }
      }
      assert.equal(shared[0], expected, 'width=' + width + ', valid=' + valid);
    }
  }
}

test('Runelle Stage-6 Wave-7E: Wasm 1.0 binary emitter, GPU WGSL/PTX emitter & Cross-OS binary/RMI inspector', { skip: SKIP, timeout: 180000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-backends-'));
  fs.mkdirSync(OUT_BACKENDS_DIR, { recursive: true });
  try {
    const { rc6, rt6Obj } = acquireCompiler(tmp);
    await t.test('Direct emitters refuse NUL truncation and duplicate definitions before output', () => {
      const source = 'export fn score(x:i64)->i64 { return x }';
      const file = path.join(tmp, 'invalid.runelle');
      const output = path.join(tmp, 'preserved.bin');
      for (const target of ['wasm32','ptx','spirv']) {
        for (const invalid of [source + '\0ignored', source + '\nexport fn score(x:i64)->i64 { return 2 }']) {
          fs.writeFileSync(file, invalid);
          for (const stdin of [true, false]) {
            fs.writeFileSync(output, 'unchanged');
            const args = ['--target', target, ...(stdin ? [] : [file]), '-o', output];
            const result = spawnSync(rc6, args, {input: stdin ? invalid : '', env:CLEAN_ENV, timeout:5000});
            assert.equal(result.status, 2, target);
            assert.equal(result.stdout.length, 0);
            assert.equal(fs.readFileSync(output, 'utf8'), 'unchanged');
          }
        }
      }
    });
    await t.test('Direct wasm32 CLI matches native Stage-6 across calls, branches and loops', () => {
      const source = `
fn mix(x:i64, k:i64)->i64 { return (x * 3 + k) % 99991 }
export fn score(x:i64,n:i64)->i64 {
  geis n >= 0
  let mut i = 0
  let mut acc = x
  while i < n {
    if (i & 1) == 0 { acc = mix(acc,i) } else { acc = acc - i }
    i = i + 1
  }
  return acc
}`;
      const input = path.join(tmp, 'direct.runelle');
      fs.writeFileSync(input, source);
      const bytes = mustRunRc6(rc6, ['--target', 'wasm32', input]).stdout;
      assert(WebAssembly.validate(bytes));
      const mod = new WebAssembly.Module(bytes);
      assert.deepEqual(WebAssembly.Module.imports(mod), []);
      const {score} = new WebAssembly.Instance(mod).exports;
      const obj = path.join(tmp, 'score.o');
      const host = path.join(tmp, 'host.c');
      const exe = path.join(tmp, 'host');
      mustRunRc6(rc6, ['--lib', input, '-o', obj]);
      fs.writeFileSync(host, `#include <stdint.h>
#include <stdio.h>
extern int64_t score(int64_t,int64_t);
int main(void){
  for(int x=-16;x<=16;x++) for(int n=0;n<=31;n++)
    printf("%lld\\n",(long long)score(x,n));
  return 0;
}`);
      execFileSync('gcc', ['-no-pie', host, obj, '-o', exe], {env:CLEAN_ENV});
      const native = execFileSync(exe, [], {env:CLEAN_ENV, timeout:5000}).toString().trim().split('\n');
      let i = 0;
      for (let x=-16; x<=16; x++) for (let n=0; n<=31; n++)
        assert.equal(score(BigInt(x),BigInt(n)), BigInt(native[i++]));
      assert.equal(i, native.length);
      assert.throws(() => score(1n,-1n), WebAssembly.RuntimeError);
    });

    await t.test('Direct target determinism, checked rows and fail-closed output', () => {
      const kit = path.join(REPO_ROOT, 'tools/stage6/ptx-kit');
      const src = path.join(kit,'score.runelle');
      const output = path.join(tmp, 'direct.bin');
      for (const target of ['wasm32','ptx','spirv']) {
        const args = ['--target', target, src];
        const bytes = mustRunRc6(rc6,args).stdout;
        mustRunRc6(rc6,[...args,'-o',output]);
        assert.deepEqual(fs.readFileSync(output),bytes);
        if (target === 'ptx') assert.deepEqual(bytes,fs.readFileSync(path.join(kit,'score.ptx')));
        if (target === 'spirv') {
          assert.equal(bytes.readUInt32LE(0),0x07230203);
          assert.equal(require('node:crypto').createHash('sha256').update(bytes).digest('hex'),
            '204795b3f5b6c5d394c7e8f185836c0009fc9e9c3fbf4fec33ddb15d1ff669fa');
        }
        if (target === 'wasm32') {
          const {score} = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
          assert.equal(score(-7n,3n,1n,3n),-6n);
          for (const row of [[1n,-1n,0n,1n],[1n,1n,0n,0n],[1n<<62n,2n,0n,1n]])
            assert.throws(() => score(...row),WebAssembly.RuntimeError);
        }
        const bad = path.join(tmp,'unsupported.runelle');
        fs.writeFileSync(bad,'extern fn outside(x:i64)->i64 export fn f(x:i64)->i64{return outside(x)}');
        const refused = [['--target',target,bad],[...args,'--emit-exe',output]];
        if (target !== 'wasm32') {
          const float = path.join(tmp, 'float.runelle');
          fs.writeFileSync(float,'export fn f(x:f64,y:i64)->f64{return x+f64(y)}');
          refused.push(['--target',target,float]);
        }
        for (const argv of refused) {
          const result = runRc6(rc6,[...argv,'-o',output]);
          assert.equal(result.status,2);
          assert.equal(result.stdout.length,0);
          assert.deepEqual(fs.readFileSync(output),bytes);
        }
      }
    });

    await t.test('GPU row ownership, float capabilities and contraction controls', () => {
      const dir = path.join(REPO_ROOT,'tools/stage6');
      const exe = path.join(tmp,'layout');
      execFileSync('gcc',['-std=c11','-Wall','-Wextra','-Werror',path.join(dir,'gpu-layout.test.c'),'-o',exe]);
      execFileSync(exe);
      for (const [ty,hash] of [
        ['f32','e4a4a203590680a669d051ebd1fa783149ec0b741dc5f11739b29803ba0fa1ba'],
        ['f64','ca60bb5f53eb25fecb15eae73db01b85682058428659c8c6af378afde32607c8']
      ]) {
        const b = mustRunRc6(rc6,['--target','spirv',path.join(dir,'spirv-kit',ty+'.runelle')]).stdout;
        assert.equal(require('node:crypto').createHash('sha256').update(b).digest('hex'),hash);
        const w = Array.from({length:b.length/4},(_,i)=>b.readUInt32LE(i*4));
        const caps=[], ops=[], decorated=[];
        for (let i=5;i<w.length;i+=w[i]>>>16) {
          assert(w[i]>>>16);
          const op=w[i]&65535;
          if (op===17) caps.push(w[i+1]);
          if (op===71 && w[i+2]===42) decorated.push(w[i+1]);
          if ([129,131,133].includes(op)) ops.push(w[i+2]);
        }
        assert.deepEqual(caps,ty==='f32'?[1,11]:[1,11,10]);
        assert.equal(ops.length,3);
        assert.deepEqual(ops,decorated);
        for (const expr of ['x/y','-x']) {
          const input='export fn f(x:'+ty+',y:'+ty+')->'+ty+'{return '+expr+'}';
          const r=spawnSync(rc6,['--target','spirv'],{input,env:CLEAN_ENV,timeout:5000});
          assert.equal(r.status,2);
          assert.equal(r.stdout.length,0);
        }
      }
    });

    await t.test('Direct wasm32 integer boundary matrix against BigInt', () => {
      const operations = ['+','-','*','/','%','&','|','^','>>','<<','<=','>=','<','>','==','!='];
      for (const type of ['i32','i64','u64']) {
        const bits = type === 'i32' ? 32 : 64;
        const signed = type !== 'u64';
        const normalize = x => signed ? BigInt.asIntN(bits,x) : BigInt.asUintN(bits,x);
        const sign = 1n << BigInt(bits-1);
        const values = [0n,1n,-1n,2n,-2n,3n,sign,sign-1n,127n,128n,-127n,55n,72n,123456789n].map(normalize);
        const source = operations.map((op,i) =>
          `export fn f${i}(a:${type},b:${type})->${i>=10?'Bool':type}{return a ${op} b}`).join('\n');
        const r = spawnSync(rc6,['--target','wasm32'],{input:source,env:CLEAN_ENV,timeout:5000});
        assert.equal(r.status,0);
        const functions = new WebAssembly.Instance(new WebAssembly.Module(r.stdout)).exports;
        for (const a of values) for (const b of values) {
          const k = BigInt.asUintN(bits===32?5:6,b);
          const reference = [()=>a+b,()=>a-b,()=>a*b,()=>a/b,()=>a%b,()=>a&b,()=>a|b,()=>a^b,
            ()=>a>>k,()=>a<<k,()=>a<=b,()=>a>=b,()=>a<b,()=>a>b,()=>a===b,()=>a!==b];
          for (const [i,op] of operations.entries()) {
            const invoke = () => functions['f'+i](...(bits===32?[Number(a),Number(b)]:[a,b]));
            const context = `${type} ${a} ${op} ${b}`;
            if ((i===3 || i===4) && (b===0n || (signed && a===-sign && b===-1n))) {
              assert.throws(invoke, WebAssembly.RuntimeError, context);
              continue;
            }
            const exact = BigInt(reference[i]());
            if (i<3 && signed && normalize(exact)!==exact)
              assert.throws(invoke, WebAssembly.RuntimeError, context);
            else
              assert.equal(normalize(BigInt(invoke())),normalize(exact),context);
          }
        }
      }
    });

    await t.test('Direct wasm32 exports, recursion, scalar floats and Boolean boundary', () => {
      const input = `
fn fib(n:i64)->i64 {
  if n < 2 { return n }
  return fib(n-1) + fib(n-2)
}
export fn scale(x:f32,y:f32)->f32{return x*y+x}
export fn divide(x:f64,y:f64)->f64{return x/y}
export fn flip(a:Bool)->Bool{return !a}
fn main()->i64{return fib(10)}`;
      const r = spawnSync(rc6,['--target','wasm32'],{input,env:CLEAN_ENV,timeout:5000});
      assert.equal(r.status,0);
      const f = new WebAssembly.Instance(new WebAssembly.Module(r.stdout)).exports;
      assert.equal(f.fib,undefined);
      assert.equal(f.main(),55n);
      assert.equal(f.flip(0),1);
      assert.throws(() => f.flip(2),WebAssembly.RuntimeError);
      const x = Math.fround(1/3), y = Math.fround(7/13);
      assert.equal(f.scale(x,y),Math.fround(Math.fround(x*y)+x));
      assert.equal(f.divide(1,3),1/3);
    });

    await t.test('Explicit GPU widening, PTX narrowing and Vulkan early exits', () => {
      const kit=path.join(REPO_ROOT,'tools/stage6/ptx-kit');
      const compile=(target,input)=>spawnSync(rc6,['--target',target],{input,env:CLEAN_ENV,timeout:5000});
      const mixed=path.join(kit,'mixed.runelle');
      const ptx=mustRunRc6(rc6,['--target','ptx',mixed]).stdout;
      assert.deepEqual(ptx,fs.readFileSync(path.join(kit,'mixed.ptx')));
      assert.match(String(ptx),/mul\.rn\.f32[^]*cvt\.f64\.f32[^]*add\.rn\.f64[^]*sub\.rn\.f64/);
      assert.doesNotMatch(String(ptx),/fma\.|mad\.|\.ftz/);
      execFileSync(process.execPath,[path.join(kit,'prepare-mixed.js'),rc6],
        {cwd:fs.mkdtempSync(path.join(tmp,'mixed-')),env:CLEAN_ENV});
      const narrow='export fn cast(x:f64)->f32{return f32(x)}';
      const p=compile('ptx',narrow);
      assert.equal(p.status,0);
      assert.match(String(p.stdout),/cvt\.rn\.f32\.f64/);
      const bad=compile('spirv',narrow);
      assert.equal(bad.status,2);
      assert.equal(bad.stdout.length,0);
      assert.match(String(bad.stderr),/spirv cannot narrow f64/);
      for(const target of ['spirv','ptx']){
        for(const input of ['export fn f(x:f32,y:f64)->f64{return x+y}',
          'export fn f(x:f32)->f64{return x}']){
          const r=compile(target,input);
          assert.equal(r.status,2);
          assert.equal(r.stdout.length,0);
          assert.match(String(r.stderr),/GPU needs explicit float cast/);
        }
      }
      const early=path.join(kit,'../spirv-kit/early.runelle');
      const wasm=mustRunRc6(rc6,['--target','wasm32',early]).stdout;
      const f=new WebAssembly.Instance(new WebAssembly.Module(wasm)).exports.early;
      assert.equal(f(5n,10n,3n,0n),15n);
      assert.equal(f(7n,0n,0n,0n),7n);
      assert.throws(()=>f(1n<<62n,2n,2n,1n),WebAssembly.RuntimeError);
      for(const [file,digest] of [
        [mixed,'d6767980cb2dd1c63490299e16bf0cfa085fb411b543db7ea1de6ff9fd500c88'],
        [early,'cf6732272cdc0a5aa77fb0acda3db59eb653c6776c056404858fd6a2048db39f']
      ]){
        const b=mustRunRc6(rc6,['--target','spirv',file]).stdout;
        assert.equal(require('node:crypto').createHash('sha256').update(b).digest('hex'),digest);
      }
    });

    await t.test('Checked strided i64 rectangles stay inside one immutable input record', () => {
      const kit=path.join(REPO_ROOT,'tools/stage6/ptx-kit');
      const src=path.join(kit,'rect.runelle');
      const source=fs.readFileSync(src,'utf8');
      for (const target of ['ptx','spirv','wasm32']) {
        const args=['--target',target,src];
        const bytes=mustRunRc6(rc6,args).stdout;
        assert.deepEqual(mustRunRc6(rc6,args).stdout,bytes);
        if (target==='wasm32') continue;
        if (target==='ptx') assert.deepEqual(bytes,fs.readFileSync(path.join(kit,'rect.ptx')));
        else assert.equal(require('node:crypto').createHash('sha256').update(bytes).digest('hex'),
          '2b7ada505b205be2cd675a3f80f73858263877ff3fbd8c7cfd18965fc634d10e');
        for (const replacement of ['ptr_set64(0u64,0,10,total) return total','return ptr_get64(start,0,10)']) {
          const input=source.replace('return total',replacement);
          const r=spawnSync(rc6,['--target',target],{input,env:CLEAN_ENV,timeout:5000});
          assert.equal(r.status,2);
          assert.equal(r.stdout.length,0);
        }
      }
      execFileSync(process.execPath,[path.join(kit,'prepare-rect.js'),rc6],
        {cwd:fs.mkdtempSync(path.join(tmp,'rect-')),env:CLEAN_ENV});
      const {rectangle}=require('../tools/stage6/wasm-kit/rect');
      const bytes=mustRunRc6(rc6,['--target','wasm32',src]).stdout;
      const data=BigInt64Array.of(1n,2n,99n,3n,4n);
      const view=rectangle(data), sum=view.bind(bytes);
      data.fill(0n);
      const shape=[0n,2n,2n,3n];
      assert.deepEqual(view.pack(...shape),BigInt64Array.of(1n,2n,99n,3n,4n,0n,0n,0n,0n,0n,...shape));
      view.pack(...shape).fill(0n);
      assert.equal(sum(...shape),10n);
      assert.equal(sum(1n,2n,1n,3n),6n);
      for (const bad of [[1n,2n,2n,3n],[0n,2n,2n,1n],[0n,1n,0n,1n],[0n,1n,1n,1n<<64n],[0,1n,1n,1n]])
        assert.throws(()=>sum(...bad),RangeError);
      for (const bad of [new BigUint64Array(1),new BigInt64Array(11),new BigInt64Array(new SharedArrayBuffer(8)),
                         new BigInt64Array(new ArrayBuffer(8,{maxByteLength:16}))])
        assert.throws(()=>rectangle(bad),TypeError);
      const edge=rectangle(BigInt64Array.of((1n<<63n)-1n,1n,-1n)).bind(bytes);
      assert.throws(()=>edge(0n,3n,1n,1n),WebAssembly.RuntimeError);
      assert.equal(edge(1n,1n,2n,2n),0n);
      bytes[0]^=1;
      assert.throws(()=>view.bind(bytes),/hash/);
    });

    await t.test('Dynamic checked dot products reuse a private signal across window lengths', () => {
      const kit=path.join(REPO_ROOT,'tools/stage6/ptx-kit');
      const src=path.join(kit,'window.runelle');
      const pins={
        wasm32:'0dcb541c7b17f635d80f7dee689bfefddab0e68bab1bb8d78e3ee55edca05a15',
        ptx:'55c3ff4f829108dafea0d06a7ee06ad3e4ce374c0558d244348b5c13de1a197b',
        spirv:'f1d7077dd3dd2f4cf285910e2bc7458050b5ea6844689b9fcc6711e412dd20b6'
      };
      for (const [target,pin] of Object.entries(pins)) {
        const args=['--target',target,src];
        const bytes=mustRunRc6(rc6,args).stdout;
        assert.deepEqual(mustRunRc6(rc6,args).stdout,bytes);
        assert.equal(require('node:crypto').createHash('sha256').update(bytes).digest('hex'),pin);
        if (target==='ptx') assert.deepEqual(bytes,fs.readFileSync(path.join(kit,'window.ptx')));
        if (target==='wasm32') continue;
        const bad=fs.readFileSync(src,'utf8').replace('return total',
          'ptr_set64(0u64,0,11,total) return total');
        const r=spawnSync(rc6,['--target',target],{input:bad,env:CLEAN_ENV,timeout:5000});
        assert.equal(r.status,2);
        assert.equal(r.stdout.length,0);
      }
      execFileSync(process.execPath,[path.join(kit,'prepare-window.js'),rc6],
        {cwd:fs.mkdtempSync(path.join(tmp,'window-')),env:CLEAN_ENV});
      const {bindSignal}=require('../tools/stage6/wasm-kit/window');
      const bytes=mustRunRc6(rc6,['--target','wasm32',src]).stdout;
      const signal=BigInt64Array.of(1n,-2n,3n,4n);
      const dot=bindSignal(bytes,signal);
      signal.fill(0n);
      assert.equal(dot(0n,1n,3n),4n);
      assert.equal(dot(0n,0n,4n),30n);
      assert.equal(dot(4n,4n,0n),0n);
      for (const invalid of [[4n,0n,1n],[0n,1n,4n],[0n,0n,5n],[0n,0n,-1n],
                             [0n,0n,1n<<64n],[-1n,1n,0n],[0,0n,1n]])
        assert.throws(()=>dot(...invalid),RangeError);
      const edge=bindSignal(bytes,BigInt64Array.of((1n<<63n)-1n,1n));
      assert.throws(()=>edge(0n,0n,1n),WebAssembly.RuntimeError);
      assert.equal(edge(1n,1n,1n),1n);
      assert.equal(bindSignal(bytes,new BigInt64Array(0))(0n,0n,0n),0n);
      for (const invalid of [new BigInt64Array(12),new BigUint64Array(1),
                             new BigInt64Array(new SharedArrayBuffer(8)),
                             new BigInt64Array(new ArrayBuffer(8,{maxByteLength:16}))])
        assert.throws(()=>bindSignal(bytes,invalid),TypeError);
      const changed=Buffer.from(bytes);
      changed[0]^=1;
      assert.throws(()=>bindSignal(changed,signal),/hash/);
    });

    await t.test('Matrix rows use bounded byte offsets on both GPU backends', () => {
      const kit=path.join(REPO_ROOT,'tools/stage6/ptx-kit');
      const source=path.join(kit,'matrix.runelle');
      const pins={
        wasm32:'42418f15166a43dfae6adbd3029809c2191ceebf52145c3e03f034ea504029e4',
        ptx:'4131247af358c20d3dce2bff928070ab0459e4fe5c08d2a7b514e5f3cb5afe98',
        spirv:'b5554a5a570405f33707398728be23af49c1b812539baa566e1df0f1b20db88d'
      };
      for (const [target,pin] of Object.entries(pins)) {
        const args=['--target',target,source];
        const bytes=mustRunRc6(rc6,args).stdout;
        assert.equal(require('node:crypto').createHash('sha256').update(bytes).digest('hex'),pin);
        assert.deepEqual(mustRunRc6(rc6,args).stdout,bytes);
        if (target==='wasm32') continue;
        if (target==='ptx') assert.deepEqual(bytes,fs.readFileSync(path.join(kit,'matrix.ptx')));
        for (const opt of [[],['-O0']]) {
          const run=base=>spawnSync(rc6,[...opt,'--target',target],{
            input:'export fn readrow(i:i64,n:i64,x:i64)->i64 { return ptr_get64('+base+',i,n) }',
            env:CLEAN_ENV,timeout:5000
          });
          for (const base of ['1u64','15u64','24u64','4294967304u64','18446744073709551616u64',
              '0x10000000000000008u64','8','u64(x)','8u64+0u64']) {
            const r=run(base);
            assert.equal(r.status,2,target+' '+base);
            assert.equal(r.stdout.length,0);
          }
          const last=run('16u64');
          assert.equal(last.status,0);
          assert.deepEqual(last.stdout,run('0x10u64').stdout);
          if (target==='ptx') {
            assert.match(String(last.stdout),/setp\.gt\.or\.u64 %p,%b,1,%p;/);
            assert.match(String(last.stdout),/ld\.global\.b64 %r,\[%t\+16\];/);
          }
        }
      }
      execFileSync(process.execPath,[path.join(kit,'prepare-matrix.js'),rc6],
        {cwd:fs.mkdtempSync(path.join(tmp,'matrix-')),env:CLEAN_ENV});
    });

    await t.test('Typed GPU calls and squared row norm match the tensor fixture', () => {
      const kit=path.join(REPO_ROOT,'tools/stage6/ptx-kit');
      const source=path.join(kit,'tensor.runelle');
      assert.deepEqual(mustRunRc6(rc6,['--target','ptx',source]).stdout,
        fs.readFileSync(path.join(kit,'tensor.ptx')));
      execFileSync(process.execPath,[path.join(kit,'prepare-tensor.js'),rc6],
        {cwd:fs.mkdtempSync(path.join(tmp,'tensor-')),env:CLEAN_ENV});
      const b=mustRunRc6(rc6,['--target','spirv',source]).stdout;
      assert.equal(require('node:crypto').createHash('sha256').update(b).digest('hex'),
        '2d37b0412c9ffcb117ca5a7400ecb4e962d11192af9b2277a6cdbd9ac6bfbb4e');
      const kernel='export fn f(x:i64,y:i64)->i64 { return h(x,y) }';
      const wrap=expr=>'fn h(x:i64,y:i64)->i64 { return '+expr+' } '+kernel;
      for (const target of ['ptx','spirv']) {
        for (const opt of [[],['-O0']]) {
          const run=(input,ok)=>{
            const r=spawnSync(rc6,[...opt,'--target',target],{input,env:CLEAN_ENV,timeout:5000});
            assert.equal(r.status,ok?0:2,target+' '+input);
            assert.equal(r.stdout.length>0,ok);
            return r.stdout;
          };
          run(wrap('x'+'+y'.repeat(8)),true);
          run(wrap('x'+'+y'.repeat(9)),false);
          run(wrap('h(y,x)'),false);
          run(wrap('ptr_get64(0u64,x,y)'),false);
          run(wrap('x+y').replace('h(x,y)','h(x,0u64)'),false);
          run(wrap('x+y').replace('return x+y','geis y>0 return x+y'),false);
          run('fn g(x:i64,y:i64)->i64 { return y-x } '+wrap('g(y,x)*y'),true);
          for (const t of ['f32','f64','i64']) {
            const args='(a:'+t+',b:'+t+',c:'+t+')->'+t;
            const helper='fn mac'+args+' { return a+b*c } ';
            const entry='export fn k'+args+' { return ';
            assert.deepEqual(run(helper+entry+'mac(a,b,c) }',true),run(entry+'a+b*c }',true));
          }
        }
      }
    });

    await t.test('GPU private leaves, bounded row loads and terminal returns', () => {
      const kit=path.join(REPO_ROOT,'tools/stage6/ptx-kit');
      const source=path.join(kit,'gather.runelle');
      assert.deepEqual(mustRunRc6(rc6,['--target','ptx',source]).stdout,
        fs.readFileSync(path.join(kit,'gather.ptx')));
      execFileSync(process.execPath,[path.join(kit,'prepare-gather.js'),rc6],
        {cwd:fs.mkdtempSync(path.join(tmp,'gather-')),env:CLEAN_ENV});
      const b=mustRunRc6(rc6,['--target','spirv',source]).stdout;
      assert.equal(require('node:crypto').createHash('sha256').update(b).digest('hex'),
        '505ba71fe045bf50b02f9a0e7a4b20d0b533b0a568133e91c34df4972fefdd51');
      const leaf='fn h(a:i64,b:i64)->i64 { return a+b } ';
      const call='export fn f(x:i64)->i64 { return h(x,x) }';
      for (const target of ['ptx','spirv']) {
        mustRunRc6(rc6,['-O0','--target',target,source]);
        for (const input of [leaf,call+leaf,leaf.replace('a+b','a+b+1')+call,
          ...['ptr_get64(8u64,x,1)','ptr_get64(0u64,0u64,1)','ptr_get64(u64(x),x,1)',
            'ptr_get8(0u64,x,1)','ptr_set64(0u64,x,1,x)'].map(expr =>
              'export fn f(x:i64)->i64 { '+expr+' return x }')]) {
          const r=spawnSync(rc6,['--target',target],{input,env:CLEAN_ENV,timeout:5000});
          assert.equal(r.status,2,target+' '+input);
          assert.equal(r.stdout.length,0);
        }
      }
    });

    await t.test('Conditional loop exits match the independent filter oracle', () => {
      const kit=path.join(REPO_ROOT,'tools/stage6/ptx-kit');
      const source=path.join(kit,'filter.runelle');
      const ptx=mustRunRc6(rc6,['--target','ptx',source]).stdout;
      assert.deepEqual(ptx,fs.readFileSync(path.join(kit,'filter.ptx')));
      execFileSync(process.execPath,[path.join(kit,'prepare-filter.js'),rc6],
        {cwd:fs.mkdtempSync(path.join(tmp,'filter-')),env:CLEAN_ENV});
      const b=mustRunRc6(rc6,['--target','spirv',source]).stdout;
      assert.equal(require('node:crypto').createHash('sha256').update(b).digest('hex'),
        '3728448579c73bdc5af69696a3d20228037ffc48ff34b3d2a7b7c5ba39fc41b9');
      for (const stmt of ['continue','break','if x>1 { break x=x+1 }','if x>1 { continue x=x+1 }']){
        const input='export fn f(a:i64)->i64 { let mut x=a while x>0 { '+stmt+' } return x }';
        const r=spawnSync(rc6,['--target','spirv'],{input,env:CLEAN_ENV,timeout:5000});
        assert.equal(r.status,2);
        assert.equal(r.stdout.length,0);
      }
    });

    await t.test('Direct Wasm memory, PTX floating fixtures and Vulkan flow', () => {
      require('../tools/stage6/wasm-kit/check.js')(rc6);
      const kit = path.join(REPO_ROOT,'tools/stage6/ptx-kit');
      for (const type of ['f32','f64']) {
        const src = path.join(kit,type+'.runelle');
        const bytes = mustRunRc6(rc6,['--target','ptx',src]).stdout;
        assert.deepEqual(bytes,fs.readFileSync(path.join(kit,type+'.ptx')));
        const cwd = fs.mkdtempSync(path.join(tmp,'float-'));
        execFileSync(process.execPath,[path.join(kit,'prepare-float.js'),type,rc6],{cwd,env:CLEAN_ENV});
      }
      const args = ['--target','spirv',path.join(kit,'../spirv-kit/loop.runelle')];
      const bytes = mustRunRc6(rc6,args).stdout;
      assert.equal(require('node:crypto').createHash('sha256').update(bytes).digest('hex'),
        '4c52d1dfdb304677ee6ba42388ba38a4b88eeb6fb17b4a763450e380522dce7b');
      const unsupported = 'export fn f(x:i64)->i64 { while x>0 { break } return x }';
      const rejected = spawnSync(rc6,['--target','spirv'],{input:unsupported,env:CLEAN_ENV});
      assert.equal(rejected.status,2);
      assert.equal(rejected.stdout.length,0);
    });

    const mods = ['wasm_emit', 'gpu_emit', 'obj_inspect'];
    const modArtifacts = {};

    await t.test('1. Separate .rmi compilation across all 4 targets + bit-identical ARM64 .text + hygiene', () => {
      const forbiddenRe = new RegExp('b' + 'lood', 'i');
      const homeRe = new RegExp('/home/' + 'antigravity');
      for (const name of mods) {
        const srcPath = path.join(STDLIB6_DIR, `${name}.runelle`);
        assert.ok(fs.existsSync(srcPath), `missing ${srcPath}`);
        const srcText = fs.readFileSync(srcPath, 'utf8');
        assert.doesNotMatch(srcText, forbiddenRe, `${name}.runelle contains forbidden word`);
        assert.doesNotMatch(srcText, homeRe, `${name}.runelle contains hardcoded user home path`);
        assert.doesNotMatch(srcText, /\br4_[a-zA-Z0-9_]+/, `${name}.runelle must have zero r4_* calls`);

        const x64Obj = path.join(tmp, `${name}.x64-elf.o`);
        const rmiPath = path.join(tmp, `${name}.rmi`);
        const winObj = path.join(tmp, `${name}.win64-coff.o`);
        const armElfObj = path.join(tmp, `${name}.arm64-elf.o`);
        const armMachoObj = path.join(tmp, `${name}.arm64-macho.o`);

        mustRunRc6(rc6, [srcPath, '--lib', '--emit-rmi', rmiPath, '-o', x64Obj]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'win64-coff', '-o', winObj]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'arm64-elf', '-o', armElfObj]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'arm64-macho', '-o', armMachoObj]);

        const rmiText = fs.readFileSync(rmiPath, 'utf8');
        assert.match(rmiText, /^RMI1\nHASH [0-9a-f]{16}\n/m, `invalid RMI1 header in ${name}.rmi`);

        const elfText = extractTextSection('arm64-elf', fs.readFileSync(armElfObj));
        const machoText = extractTextSection('arm64-macho', fs.readFileSync(armMachoObj));
        assert.ok(elfText.length > 0, `empty arm64 .text for ${name}`);
        assert.ok(
          elfText.equals(machoText),
          `arm64-elf vs arm64-macho .text mismatch for ${name} (${elfText.length}B vs ${machoText.length}B)`
        );

        const nmUndef = execFileSync('nm', ['-u', x64Obj], { env: CLEAN_ENV, encoding: 'utf8' });
        assert.doesNotMatch(nmUndef, /\br4_/, `${name}.o must not reference r4_* symbols`);

        modArtifacts[name] = { x64Obj, rmiPath, winObj, armElfObj, armMachoObj, rmiText };
      }
    });

    const outWasmPath = path.join(OUT_BACKENDS_DIR, 'out.wasm');
    const customWasmPath = path.join(OUT_BACKENDS_DIR, 'custom.wasm');
    const wgslSaxpyPath = path.join(tmp, 'saxpy.wgsl');
    const wgslGemmPath = path.join(tmp, 'gemm.wgsl');
    const ptxVecAddPath = path.join(tmp, 'vec_add.ptx');
    const ptxDotPath = path.join(tmp, 'dot_f32.ptx');

    const wasmEmitHashMatch = modArtifacts.wasm_emit.rmiText.match(/^HASH ([0-9a-f]{16})$/m);
    assert.ok(wasmEmitHashMatch, 'expected HASH line in wasm_emit.rmi');
    const expectedRmiHash = wasmEmitHashMatch[1];

    await t.test('2. Native Stage-6 harness emits .wasm, WGSL/PTX shaders, inspects all 6 real binary formats, 0 leaks', () => {
      const appSrc = `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_file_read(path: str) -> Handle
extern fn r6_file_write(path: str, data: Handle) -> i64
extern fn r6_str_eq(a: str, b: str) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn write_file_and_free(path: str, data: Handle) -> i64 {
  let rc: i64 = r6_file_write(path, data)
  r6_free(path)
  r6_free(data)
  return rc
}

fn build_custom_wasm() -> Handle {
  let m: Handle = wasm_new()
  let t2: i64 = wasm_add_type(m, 2i64, 1i64)
  let t3: i64 = wasm_add_type(m, 3i64, 1i64)
  let t1: i64 = wasm_add_type(m, 1i64, 1i64)
  let t0: i64 = wasm_add_type(m, 0i64, 1i64)

  // func 0: add2(a, b) = a + b
  let b0: Handle = wasm_buf_new()
  let _0a: i64 = wasm_op_local_get(b0, 0i64)
  let _0b: i64 = wasm_op_local_get(b0, 1i64)
  let _0c: i64 = wasm_op_i64_add(b0)
  let raw0: Handle = wasm_buf_finish(b0)
  let n0: str = "add2"
  let f0: i64 = wasm_add_func(m, t2, n0, raw0)
  r6_free(n0) r6_free(raw0)

  // func 1: mul_add(a, b, c) = a * b + c
  let b1: Handle = wasm_buf_new()
  let _1a: i64 = wasm_op_local_get(b1, 0i64)
  let _1b: i64 = wasm_op_local_get(b1, 1i64)
  let _1c: i64 = wasm_op_i64_mul(b1)
  let _1d: i64 = wasm_op_local_get(b1, 2i64)
  let _1e: i64 = wasm_op_i64_add(b1)
  let raw1: Handle = wasm_buf_finish(b1)
  let n1: str = "mul_add"
  let _f1: i64 = wasm_add_func(m, t3, n1, raw1)
  r6_free(n1) r6_free(raw1)

  // func 2: double_via_call(x) = add2(x, x)
  let b2: Handle = wasm_buf_new()
  let _2a: i64 = wasm_op_local_get(b2, 0i64)
  let _2b: i64 = wasm_op_local_get(b2, 0i64)
  let _2c: i64 = wasm_op_call(b2, f0)
  let raw2: Handle = wasm_buf_finish(b2)
  let n2: str = "double_via_call"
  let _f2: i64 = wasm_add_func(m, t1, n2, raw2)
  r6_free(n2) r6_free(raw2)

  // func 3: neg_const() = -1234567890123 (exercises multi-byte signed LEB128!)
  let b3: Handle = wasm_buf_new()
  let _3a: i64 = wasm_op_i64_const(b3, -1234567890123i64)
  let raw3: Handle = wasm_buf_finish(b3)
  let n3: str = "neg_const"
  let _f3: i64 = wasm_add_func(m, t0, n3, raw3)
  r6_free(n3) r6_free(raw3)

  let bin: Handle = wasm_emit_binary(m)
  wasm_free(m)
  return bin
}

fn inspect_file(path: str, exp_fmt: i64, exp_arch: i64, min_secs: i64) -> i64 {
  let buf: Handle = r6_file_read(path)
  r6_free(path)
  if u64(buf) == 0u64 { return 1i64 }
  let sum: ObjSummary = obj_inspect_summary(buf)
  let f: i64 = obj_detect_format(buf)
  let a: i64 = obj_arch_id(buf)
  let s: i64 = obj_section_count(buf)
  r6_free(buf)
  if f != exp_fmt || a != exp_arch || s < min_secs { return 1i64 }
  if sum.format != f || sum.arch != a || sum.sections != s || sum.byte_len == 0u64 { return 1i64 }
  return 0i64
}

fn main() -> i64 {
  let mut fails: i64 = 0i64

  // 1. Emit add+fib .wasm and custom .wasm
  let wasm_bin: Handle = wasm_emit_add_and_fib()
  if write_file_and_free(${JSON.stringify(outWasmPath)}, wasm_bin) != 0i64 { fails = fails + 1i64 }

  let custom_bin: Handle = build_custom_wasm()
  if write_file_and_free(${JSON.stringify(customWasmPath)}, custom_bin) != 0i64 { fails = fails + 1i64 }

  // 2. Emit all 4 GPU compute shaders (WGSL + PTX)
  if write_file_and_free(${JSON.stringify(wgslSaxpyPath)}, gpu_emit_wgsl_saxpy(128i64)) != 0i64 { fails = fails + 1i64 }
  if write_file_and_free(${JSON.stringify(wgslGemmPath)}, gpu_emit_wgsl_gemm(16i64)) != 0i64 { fails = fails + 1i64 }
  if write_file_and_free(${JSON.stringify(ptxVecAddPath)}, gpu_emit_ptx_vec_add(80i64)) != 0i64 { fails = fails + 1i64 }
  if write_file_and_free(${JSON.stringify(ptxDotPath)}, gpu_emit_ptx_dot_f32(89i64)) != 0i64 { fails = fails + 1i64 }

  // 3. Inspect ALL 4 cross-OS rc6_3 objects + .wasm + .rmi
  fails = fails + inspect_file(${JSON.stringify(modArtifacts.wasm_emit.x64Obj)}, 1i64, 1i64, 7i64)
  fails = fails + inspect_file(${JSON.stringify(modArtifacts.wasm_emit.winObj)}, 2i64, 1i64, 1i64)
  fails = fails + inspect_file(${JSON.stringify(modArtifacts.wasm_emit.armElfObj)}, 1i64, 2i64, 7i64)
  fails = fails + inspect_file(${JSON.stringify(modArtifacts.wasm_emit.armMachoObj)}, 3i64, 2i64, 1i64)
  fails = fails + inspect_file(${JSON.stringify(outWasmPath)}, 4i64, 3i64, 4i64)

  // Verify exact WASM section count == 4 (Type, Function, Export, Code)
  let wp: str = ${JSON.stringify(outWasmPath)}
  let wbuf: Handle = r6_file_read(wp)
  r6_free(wp)
  if obj_section_count(wbuf) != 4i64 { fails = fails + 1i64 }
  r6_free(wbuf)

  // Verify RMI1 format + exact 16-hex HASH extraction
  let rp: str = ${JSON.stringify(modArtifacts.wasm_emit.rmiPath)}
  let rbuf: Handle = r6_file_read(rp)
  r6_free(rp)
  if obj_detect_format(rbuf) != 5i64 { fails = fails + 1i64 }
  if obj_arch_id(rbuf) != 1i64 { fails = fails + 1i64 }
  let got_hash: String = rmi_extract_hash(rbuf)
  let exp_hash: str = ${JSON.stringify(expectedRmiHash)}
  if u64(got_hash) == 0u64 || r6_str_eq(got_hash, exp_hash) == 0i64 { fails = fails + 1i64 }
  if u64(got_hash) != 0u64 { r6_free(got_hash) }
  r6_free(exp_hash)
  r6_free(rbuf)

  // Verify unknown garbage buffer returns 0 across format/arch/sections and null hash
  let junk: Handle = r6_alloc(12u64)
  r6_set8(junk, 0u64, 0x11i64)
  r6_set8(junk, 1u64, 0x22i64)
  if obj_detect_format(junk) != 0i64 || obj_arch_id(junk) != 0i64 || obj_section_count(junk) != 0i64 {
    fails = fails + 1i64
  }
  let jh: String = rmi_extract_hash(junk)
  if u64(jh) != 0u64 { fails = fails + 1i64 r6_free(jh) }
  r6_free(junk)

  let live: u64 = r6_vheap_live_handles()
  r6_print_i64(fails)
  r6_print_u64(live)
  if fails != 0i64 || live != 0u64 { return 1i64 }
  return 0i64
}
`;

      const appPath = path.join(tmp, 'backends_test.runelle');
      const appObj = path.join(tmp, 'backends_test.o');
      const appExe = path.join(tmp, 'backends_test');
      fs.writeFileSync(appPath, appSrc, 'utf8');

      mustRunRc6(rc6, [
        appPath,
        '--import-rmi', modArtifacts.wasm_emit.rmiPath,
        '--import-rmi', modArtifacts.gpu_emit.rmiPath,
        '--import-rmi', modArtifacts.obj_inspect.rmiPath,
        '-o', appObj,
      ]);

      execFileSync(
        'gcc',
        [
          '-no-pie',
          appObj,
          modArtifacts.wasm_emit.x64Obj,
          modArtifacts.gpu_emit.x64Obj,
          modArtifacts.obj_inspect.x64Obj,
          rt6Obj,
          '-Wl,-z,noexecstack',
          '-o',
          appExe,
        ],
        { env: CLEAN_ENV, timeout: 30000 }
      );

      // ELF hygiene: NEEDED [libc.so.6] only & GNU_STACK RW (non-executable)
      const dyn = execFileSync('readelf', ['-d', appExe], { env: CLEAN_ENV, encoding: 'utf8' });
      const needed = dyn
        .split('\n')
        .filter((l) => l.includes('(NEEDED)'))
        .map((l) => {
          const m = l.match(/\[([^\]]+)\]/);
          return m ? m[1] : l;
        });
      assert.deepEqual(needed, ['libc.so.6'], `unexpected NEEDED libs: ${needed.join(', ')}`);
      const phdrs = execFileSync('readelf', ['-l', appExe], { env: CLEAN_ENV, encoding: 'utf8' });
      assert.match(phdrs, /GNU_STACK[\s\S]*?\bRW\b/, 'expected non-executable GNU_STACK RW');
      assert.doesNotMatch(phdrs, /GNU_STACK[\s\S]*?\bRWE\b/, 'GNU_STACK must not be executable');

      const run = spawnSync(appExe, [], { env: CLEAN_ENV, encoding: 'utf8', timeout: 30000 });
      assert.equal(run.status, 0, `backends_test failed (${run.status}): stdout=${run.stdout} stderr=${run.stderr}`);
      assert.deepEqual(run.stdout.trim().split('\n'), ['0', '0'], 'expected 0 failures and 0 live vheap handles');
    });

    await t.test('3. Real Node WebAssembly.instantiate() executes Runelle-emitted .wasm binaries', async () => {
      const wasmBytes = fs.readFileSync(outWasmPath);
      assert.ok(WebAssembly.validate(wasmBytes), 'out.wasm failed WebAssembly.validate()');
      const { instance } = await WebAssembly.instantiate(wasmBytes);
      const { add, fib } = instance.exports;
      assert.equal(typeof add, 'function');
      assert.equal(typeof fib, 'function');
      assert.equal(add(19n, 23n), 42n);
      assert.equal(add(-100n, 37n), -63n);
      assert.equal(add(1000000000000n, 234567890123n), 1234567890123n);
      assert.equal(fib(0n), 0n);
      assert.equal(fib(1n), 1n);
      assert.equal(fib(2n), 1n);
      assert.equal(fib(10n), 55n);
      assert.equal(fib(20n), 6765n);
      assert.equal(fib(50n), 12586269025n);

      const customBytes = fs.readFileSync(customWasmPath);
      assert.ok(WebAssembly.validate(customBytes), 'custom.wasm failed WebAssembly.validate()');
      const customInst = (await WebAssembly.instantiate(customBytes)).instance;
      assert.equal(customInst.exports.mul_add(6n, 7n, 3n), 45n);
      assert.equal(customInst.exports.double_via_call(21n), 42n);
      assert.equal(customInst.exports.neg_const(), -1234567890123n);
    });

    await t.test('4. Verify WGSL and CUDA PTX compute shader outputs', () => {
      const saxpy = fs.readFileSync(wgslSaxpyPath, 'utf8');
      assert.match(saxpy, /@compute @workgroup_size\(128, 1, 1\)/);
      assert.match(saxpy, /var<uniform>/);
      assert.match(saxpy, /var<storage, read>/);
      assert.match(saxpy, /var<storage, read_write>/);
      assert.match(saxpy, /fn saxpy\(@builtin\(global_invocation_id\)/);
      assert.match(saxpy, /fma\(params\.alpha, x\[idx\], y\[idx\]\)/);

      const gemm = fs.readFileSync(wgslGemmPath, 'utf8');
      assert.match(gemm, /@compute @workgroup_size\(16, 16, 1\)/);
      assert.match(gemm, /var<workgroup> tile_a: array<f32, 256>/);
      assert.match(gemm, /var<storage, read_write>/);
      assert.match(gemm, /workgroupBarrier\(\);/);

      // A select around a storage read would still evaluate both branches.
      assert.match(gemm, /dims\.k \/ tile \+ select\(0u, 1u, dims\.k % tile != 0u\)/);
      assert.equal(gemm.match(/mat_[ab]\[/g).length, 2);
      assert.ok(gemm.includes(`    tile_a[slot] = 0.0;
    if (row < dims.m && a_col < dims.k) {
      tile_a[slot] = mat_a[row * dims.k + a_col];
    }
    tile_b[slot] = 0.0;
    if (b_row < dims.k && col < dims.n) {
      tile_b[slot] = mat_b[b_row * dims.n + col];
    }
    workgroupBarrier();`));
      assert.equal(gemm.match(/workgroupBarrier\(\);/g).length, 2);

      const ptxAdd = fs.readFileSync(ptxVecAddPath, 'utf8');
      assert.match(ptxAdd, /\.version 8\.0/);
      assert.match(ptxAdd, /\.target sm_80/);
      assert.match(ptxAdd, /\.address_size 64/);
      assert.match(ptxAdd, /\.visible \.entry vec_add\(/);
      assert.match(ptxAdd, /add\.f32 %f3, %f1, %f2;/);
      assert.match(ptxAdd, /\bret;/);

      const ptxDot = fs.readFileSync(ptxDotPath, 'utf8');
      assert.match(ptxDot, /\.version 8\.0/);
      assert.match(ptxDot, /\.target sm_89/);
      assert.match(ptxDot, /\.visible \.entry dot_f32\(/);
      assert.match(ptxDot, /\.shared \.align 4 \.f32 smem\[256\];/);
      assert.match(ptxDot, /fma\.rn\.f32/);
      assert.match(ptxDot, /bar\.sync 0;/);
      assert.match(ptxDot, /setp\.gt\.u32 %p1, %r4, 256;\s+@%p1 bra L_DONE;/);
      assert.match(ptxDot, /mov\.f32 %f1, 0f00000000;\s+setp\.ge\.u32 %p1, %r5, %r1;\s+@%p1 bra L_STORE_SMEM;/);
      checkDotReduction(ptxDot);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
