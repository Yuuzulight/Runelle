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

const MODULES = ['pool', 'ring', 'reactor', 'actor'];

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
    const o = path.join(tmp, `rc6_${i}.o`);
    mustRunRc6(prev, [rc6SelfSrc, '-o', o]);
    execFileSync('gcc', ['-no-pie', o, rt6Obj, '-o', path.join(tmp, `rc6_${i}`)], { env: CLEAN_ENV, timeout: 30000 });
  }
  return { rc6: path.join(tmp, 'rc6_3'), rt6Obj };
}

function extractArm64Text(target, buf) {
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
  throw new Error(`Unsupported target: ${target}`);
}

function assertBinaryHygiene(exePath) {
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env: CLEAN_ENV });
  const needed = [...dyn.matchAll(/\(NEEDED\)\s+Shared library:\s+\[([^\]]+)\]/g)].map((m) => m[1]);
  assert.deepEqual(needed, ['libc.so.6'], `expected NEEDED [libc.so.6] only, got ${JSON.stringify(needed)}`);
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env: CLEAN_ENV });
  const gs = ph.split('\n').find((l) => l.includes('GNU_STACK'));
  assert.ok(gs, 'expected GNU_STACK program header');
  assert.ok(!/\bRWE\b/.test(gs), `GNU_STACK must not be executable: ${gs}`);
}

function compileAndRun(rc6, rt6Obj, tmp, name, src, modObjs, modRmis) {
  const srcPath = path.join(tmp, `${name}.runelle`);
  const objPath = path.join(tmp, `${name}.o`);
  const exePath = path.join(tmp, name);
  fs.writeFileSync(srcPath, src);
  const importArgs = [];
  for (const rmi of modRmis) {
    importArgs.push('--import-rmi', rmi);
  }
  mustRunRc6(rc6, [srcPath, ...importArgs, '-o', objPath]);
  execFileSync('gcc', ['-no-pie', objPath, ...modObjs, rt6Obj, '-o', exePath], { env: CLEAN_ENV, timeout: 30000 });
  assertBinaryHygiene(exePath);
  const res = spawnSync(exePath, [], { env: CLEAN_ENV, encoding: 'utf8', timeout: 30000 });
  return { res, objPath, exePath };
}

test('Runelle Stage-6 Concurrency Suite: ThreadPool, RingBuf64/WorkQueue, Reactor/Cancel/RateLimiter/CircuitBreaker, Actor', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-conc-'));
  try {
    const { rc6, rt6Obj } = acquireCompiler(tmp);
    const modObjs = {};
    const modRmis = {};

    await t.test('1. Hygiene + 4-target compile + .rmi validation + bit-identical ARM64 .text', () => {
      const forbiddenWord = String.fromCharCode(98, 108, 111, 111, 100);
      const forbiddenRe = new RegExp(forbiddenWord, 'i');
      const homePathRe = new RegExp('/home/' + 'antigravity');

      const stage4Re = new RegExp('\\b' + 'r' + '4_');

      for (const m of MODULES) {
        const srcPath = path.join(STDLIB6_DIR, `${m}.runelle`);
        assert.ok(fs.existsSync(srcPath), `missing ${srcPath}`);
        const text = fs.readFileSync(srcPath, 'utf8');
        assert.ok(!forbiddenRe.test(text), `forbidden word in ${m}.runelle`);
        assert.ok(!homePathRe.test(text), `hardcoded home path in ${m}.runelle`);
        assert.ok(!stage4Re.test(text), `legacy runtime reference in ${m}.runelle`);

        const obj = path.join(tmp, `${m}.o`);
        const rmi = path.join(tmp, `${m}.rmi`);
        mustRunRc6(rc6, [srcPath, '--lib', '--emit-rmi', rmi, '-o', obj]);
        const rmiText = fs.readFileSync(rmi, 'utf8');
        assert.match(rmiText, /^RMI1\nHASH [0-9a-f]{16}\nMODULE s6_/);
        assert.match(rmiText, /\nEND\n$/);

        const winObj = path.join(tmp, `${m}.win64.obj`);
        const armElf = path.join(tmp, `${m}.arm64-elf.o`);
        const armMacho = path.join(tmp, `${m}.arm64-macho.o`);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'win64-coff', '-o', winObj]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'arm64-elf', '-o', armElf]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'arm64-macho', '-o', armMacho]);

        const elfText = extractArm64Text('arm64-elf', fs.readFileSync(armElf));
        const machoText = extractArm64Text('arm64-macho', fs.readFileSync(armMacho));
        assert.ok(elfText.length > 0, `${m} arm64 .text empty`);
        assert.ok(elfText.equals(machoText), `${m} arm64-elf vs arm64-macho .text mismatch`);

        modObjs[m] = obj;
        modRmis[m] = rmi;
      }
    });

    await t.test('2. Live 8-thread ThreadPool parallel sum, reuse & parallel_for_chunks', () => {
      const src = `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_get64(h: Handle, idx: u64) -> i64
extern fn r6_set64(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_atomic_new(init: i64) -> Handle
extern fn r6_atomic_free(h: Handle) -> i64
extern fn r6_atomic_load(h: Handle) -> i64
extern fn r6_atomic_add(h: Handle, delta: i64) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn add_job(pkt_raw: i64) -> i64 {
  let pkt: Handle = Handle(u64(pkt_raw))
  let acc_a: Handle = Handle(u64(r6_get64(pkt, 0u64)))
  let val: i64 = r6_get64(pkt, 1u64)
  r6_free(pkt)
  r6_atomic_add(acc_a, val)
  return 0i64
}

fn chunk_sum(start: i64, end: i64, scale: i64) -> i64 {
  let mut s: i64 = 0i64
  let mut i: i64 = start
  while i < end {
    s = s + i * scale
    i = i + 1i64
  }
  return s
}

fn chunk_fill(start: i64, end: i64, buf_raw: i64) -> i64 {
  let buf: Handle = Handle(u64(buf_raw))
  let mut s: i64 = 0i64
  let mut i: i64 = start
  while i < end {
    let v: i64 = i * 3i64 + 1i64
    r6_set64(buf, u64(i), v)
    s = s + v
    i = i + 1i64
  }
  return s
}

fn main() -> i64 {
  let pool: Handle = pool_new(8i64)
  geis pool_workers(pool) == 8i64

  let acc_a: Handle = r6_atomic_new(0i64)
  let mut i: i64 = 1i64
  while i <= 200i64 {
    let pkt: Handle = r6_alloc(16u64)
    r6_set64(pkt, 0u64, i64(u64(acc_a)))
    r6_set64(pkt, 1u64, i)
    geis pool_submit(pool, add_job, i64(u64(pkt))) == 1i64
    i = i + 1i64
  }
  pool_wait_all(pool)
  geis pool_pending(pool) == 0i64
  geis pool_completed(pool) == 200i64
  let s1: i64 = r6_atomic_load(acc_a)
  geis s1 == 20100i64

  // Second wave to verify pool reuse after wait_all
  let mut k: i64 = 1i64
  while k <= 50i64 {
    let pkt: Handle = r6_alloc(16u64)
    r6_set64(pkt, 0u64, i64(u64(acc_a)))
    r6_set64(pkt, 1u64, k * 2i64)
    geis pool_submit(pool, add_job, i64(u64(pkt))) == 1i64
    k = k + 1i64
  }
  pool_wait_all(pool)
  geis pool_completed(pool) == 250i64
  let s2: i64 = r6_atomic_load(acc_a)
  // 20100 + 2 * (50 * 51 / 2) = 20100 + 2550 = 22650
  geis s2 == 22650i64

  pool_shutdown(pool)
  r6_atomic_free(acc_a)

  // parallel_for_chunks: sum 0..9999 across 8 threads = 49995000
  let psum: i64 = parallel_for_chunks(10000i64, 8i64, chunk_sum, 1i64)
  geis psum == 49995000i64
  // total = 0 -> 0; chunks > total -> exact sum
  geis parallel_for_chunks(0i64, 8i64, chunk_sum, 1i64) == 0i64
  geis parallel_for_chunks(3i64, 8i64, chunk_sum, 10i64) == 30i64

  // Disjoint parallel writes into a shared buffer + verify every element
  let n: i64 = 128i64
  let buf: Handle = r6_alloc(u64(n) * 8u64)
  let fill_sum: i64 = parallel_for_chunks(n, 4i64, chunk_fill, i64(u64(buf)))
  let mut check_sum: i64 = 0i64
  let mut j: i64 = 0i64
  while j < n {
    let v: i64 = r6_get64(buf, u64(j))
    geis v == j * 3i64 + 1i64
    check_sum = check_sum + v
    j = j + 1i64
  }
  geis fill_sum == check_sum
  r6_free(buf)

  r6_print_i64(s2)
  r6_print_i64(psum)
  r6_print_i64(fill_sum)
  let live: u64 = r6_vheap_live_handles()
  r6_print_u64(live)
  geis live == 0u64
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_pool', src, [modObjs.pool], [modRmis.pool]);
      assert.equal(res.status, 0, `test_pool failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), ['22650', '49995000', '24512', '0']);
    });

    await t.test('3. RingBuf64 wrap-around + 4P/4C MPMC stress & WorkQueue close/drain pipeline', () => {
      const src = `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_get64(h: Handle, idx: u64) -> i64
extern fn r6_set64(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_yield() -> i64
extern fn r6_thread_spawn(fn_ptr: u64, arg: i64) -> Handle
extern fn r6_thread_join(th: Handle) -> i64
extern fn r6_atomic_new(init: i64) -> Handle
extern fn r6_atomic_free(h: Handle) -> i64
extern fn r6_atomic_load(h: Handle) -> i64
extern fn r6_atomic_add(h: Handle, delta: i64) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn ring_prod(ring_raw: i64) -> i64 {
  let r: Handle = Handle(u64(ring_raw))
  let mut i: i64 = 1i64
  while i <= 500i64 {
    while ring_try_push(r, i) == 0i64 {
      r6_yield()
    }
    i = i + 1i64
  }
  return 500i64
}

fn ring_cons(ctx_raw: i64) -> i64 {
  // ctx: [0]=ring_h, [1]=remaining_a
  let ctx: Handle = Handle(u64(ctx_raw))
  let r: Handle = Handle(u64(r6_get64(ctx, 0u64)))
  let rem_a: Handle = Handle(u64(r6_get64(ctx, 1u64)))
  let mut local_sum: i64 = 0i64
  while true {
    let pop: RingPop = ring_try_pop(r)
    let has_v: i64 = match pop {
      RingPop::Val(_v) => 1i64,
      RingPop::Empty => 0i64,
    }
    if has_v != 0i64 {
      let v: i64 = match pop {
        RingPop::Val(x) => x,
        RingPop::Empty => 0i64,
      }
      local_sum = local_sum + v
      r6_atomic_add(rem_a, -1i64)
    } else {
      if r6_atomic_load(rem_a) <= 0i64 {
        break
      }
      r6_yield()
    }
  }
  return local_sum
}

fn wq_prod(q_raw: i64) -> i64 {
  let q: Handle = Handle(u64(q_raw))
  let mut i: i64 = 1i64
  while i <= 400i64 {
    geis wq_push(q, i) == 1i64
    i = i + 1i64
  }
  return 400i64
}

fn wq_cons(q_raw: i64) -> i64 {
  let q: Handle = Handle(u64(q_raw))
  let mut local_sum: i64 = 0i64
  while true {
    let wp: WorkPop = wq_pop(q)
    let tag: i64 = match wp {
      WorkPop::Item(_v) => 1i64,
      WorkPop::Closed => 2i64,
      WorkPop::Empty => 0i64,
    }
    if tag == 2i64 {
      break
    }
    if tag == 1i64 {
      let v: i64 = match wp {
        WorkPop::Item(x) => x,
        WorkPop::Closed => 0i64,
        WorkPop::Empty => 0i64,
      }
      local_sum = local_sum + v
    }
  }
  return local_sum
}

fn main() -> i64 {
  // Part A: RingBuf64 sequential wrap-around & edge cases
  let r0: Handle = ring_new(4i64)
  geis ring_cap(r0) == 4i64
  geis ring_len(r0) == 0i64
  geis ring_is_empty(r0) == 1i64
  geis ring_is_full(r0) == 0i64
  geis ring_try_push(r0, 10i64) == 1i64
  geis ring_try_push(r0, 20i64) == 1i64
  geis ring_try_push(r0, -30i64) == 1i64
  geis ring_try_push(r0, 40i64) == 1i64
  geis ring_is_full(r0) == 1i64
  geis ring_try_push(r0, 50i64) == 0i64

  let out_h: Handle = r6_alloc(8u64)
  geis ring_try_pop_into(r0, out_h) == 1i64
  geis r6_get64(out_h, 0u64) == 10i64
  geis ring_try_pop_into(r0, out_h) == 1i64
  geis r6_get64(out_h, 0u64) == 20i64
  r6_free(out_h)

  // Wrap around tail past cap
  geis ring_try_push(r0, 50i64) == 1i64
  geis ring_try_push(r0, 60i64) == 1i64
  geis ring_len(r0) == 4i64

  let v1: i64 = match ring_try_pop(r0) { RingPop::Val(x) => x, RingPop::Empty => 999i64 }
  let v2: i64 = match ring_try_pop(r0) { RingPop::Val(x) => x, RingPop::Empty => 999i64 }
  let v3: i64 = match ring_try_pop(r0) { RingPop::Val(x) => x, RingPop::Empty => 999i64 }
  let v4: i64 = match ring_try_pop(r0) { RingPop::Val(x) => x, RingPop::Empty => 999i64 }
  let v5: i64 = match ring_try_pop(r0) { RingPop::Val(x) => x, RingPop::Empty => -777i64 }
  geis v1 == -30i64 && v2 == 40i64 && v3 == 50i64 && v4 == 60i64 && v5 == -777i64
  geis ring_is_empty(r0) == 1i64
  ring_free(r0)

  // Part B: 4P/4C MPMC stress on RingBuf64 (2000 items, sum = 501000)
  let r: Handle = ring_new(32i64)
  let rem_a: Handle = r6_atomic_new(2000i64)
  let ctx: Handle = r6_alloc(16u64)
  r6_set64(ctx, 0u64, i64(u64(r)))
  r6_set64(ctx, 1u64, i64(u64(rem_a)))
  let p1: Handle = r6_thread_spawn(u64(ring_prod), i64(u64(r)))
  let p2: Handle = r6_thread_spawn(u64(ring_prod), i64(u64(r)))
  let p3: Handle = r6_thread_spawn(u64(ring_prod), i64(u64(r)))
  let p4: Handle = r6_thread_spawn(u64(ring_prod), i64(u64(r)))
  let c1: Handle = r6_thread_spawn(u64(ring_cons), i64(u64(ctx)))
  let c2: Handle = r6_thread_spawn(u64(ring_cons), i64(u64(ctx)))
  let c3: Handle = r6_thread_spawn(u64(ring_cons), i64(u64(ctx)))
  let c4: Handle = r6_thread_spawn(u64(ring_cons), i64(u64(ctx)))
  geis r6_thread_join(p1) + r6_thread_join(p2) + r6_thread_join(p3) + r6_thread_join(p4) == 2000i64
  let ring_sum: i64 = r6_thread_join(c1) + r6_thread_join(c2) + r6_thread_join(c3) + r6_thread_join(c4)
  geis ring_sum == 501000i64
  geis ring_is_empty(r) == 1i64
  r6_free(ctx)
  r6_atomic_free(rem_a)
  ring_free(r)

  // Part C: 4P/4C WorkQueue pipeline with close + drain (1600 items, sum = 320800)
  let q: Handle = wq_new(64i64)
  geis wq_cap(q) == 64i64
  geis wq_is_closed(q) == 0i64
  let qp1: Handle = r6_thread_spawn(u64(wq_prod), i64(u64(q)))
  let qp2: Handle = r6_thread_spawn(u64(wq_prod), i64(u64(q)))
  let qp3: Handle = r6_thread_spawn(u64(wq_prod), i64(u64(q)))
  let qp4: Handle = r6_thread_spawn(u64(wq_prod), i64(u64(q)))
  let qc1: Handle = r6_thread_spawn(u64(wq_cons), i64(u64(q)))
  let qc2: Handle = r6_thread_spawn(u64(wq_cons), i64(u64(q)))
  let qc3: Handle = r6_thread_spawn(u64(wq_cons), i64(u64(q)))
  let qc4: Handle = r6_thread_spawn(u64(wq_cons), i64(u64(q)))
  geis r6_thread_join(qp1) + r6_thread_join(qp2) + r6_thread_join(qp3) + r6_thread_join(qp4) == 1600i64
  wq_close(q)
  geis wq_is_closed(q) == 1i64
  geis wq_try_push(q, 1i64) == -1i64
  let wq_sum: i64 = r6_thread_join(qc1) + r6_thread_join(qc2) + r6_thread_join(qc3) + r6_thread_join(qc4)
  geis wq_sum == 320800i64
  geis wq_pushed(q) == 1600i64
  geis wq_popped(q) == 1600i64
  geis wq_len(q) == 0i64
  wq_free(q)

  r6_print_i64(ring_sum)
  r6_print_i64(wq_sum)
  let live: u64 = r6_vheap_live_handles()
  r6_print_u64(live)
  geis live == 0u64
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_ring', src, [modObjs.ring], [modRmis.ring]);
      assert.equal(res.status, 0, `test_ring failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), ['501000', '320800', '0']);
    });

    await t.test('4. Reactor timer ordering + re-entrancy, MT CancelToken, RateLimiter & CircuitBreaker', () => {
      const src = `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_get64(h: Handle, idx: u64) -> i64
extern fn r6_set64(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_sleep_ms(ms: i64) -> i64
extern fn r6_yield() -> i64
extern fn r6_thread_spawn(fn_ptr: u64, arg: i64) -> Handle
extern fn r6_thread_join(th: Handle) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

// Log struct in vheap: [0]=count, [1..31]=recorded ids
fn log_push(log_h: Handle, id: i64) -> i64 {
  let n: i64 = r6_get64(log_h, 0u64)
  r6_set64(log_h, u64(n + 1i64), id)
  r6_set64(log_h, 0u64, n + 1i64)
  return 0i64
}

fn on_timer(pkt_raw: i64) -> i64 {
  let pkt: Handle = Handle(u64(pkt_raw))
  let log_h: Handle = Handle(u64(r6_get64(pkt, 0u64)))
  let id: i64 = r6_get64(pkt, 1u64)
  r6_free(pkt)
  return log_push(log_h, id)
}

fn on_reentrant(pkt_raw: i64) -> i64 {
  let pkt: Handle = Handle(u64(pkt_raw))
  let log_h: Handle = Handle(u64(r6_get64(pkt, 0u64)))
  let id: i64 = r6_get64(pkt, 1u64)
  let r: Handle = Handle(u64(r6_get64(pkt, 2u64)))
  r6_free(pkt)
  log_push(log_h, id)
  // Schedule follow-up timer +15ms from current reactor_now (10 -> 25)
  let follow: Handle = r6_alloc(16u64)
  r6_set64(follow, 0u64, i64(u64(log_h)))
  r6_set64(follow, 1u64, 25i64)
  reactor_schedule_after(r, 15i64, on_timer, i64(u64(follow)))
  return 0i64
}

fn make_pkt(log_h: Handle, id: i64) -> i64 {
  let p: Handle = r6_alloc(16u64)
  r6_set64(p, 0u64, i64(u64(log_h)))
  r6_set64(p, 1u64, id)
  return i64(u64(p))
}

fn cancel_worker(tok_raw: i64) -> i64 {
  let tok: Handle = Handle(u64(tok_raw))
  let mut ticks: i64 = 0i64
  while cancel_is_cancelled(tok) == 0i64 {
    ticks = ticks + 1i64
    r6_yield()
  }
  return if ticks >= 0i64 { 1i64 } else { 0i64 }
}

fn main() -> i64 {
  // Part A: Reactor ordering, FIFO ties, re-entrant scheduling, and heap growth
  let r: Handle = reactor_new()
  let log_h: Handle = r6_alloc(256u64)
  r6_set64(log_h, 0u64, 0i64)

  reactor_schedule_after(r, 50i64, on_timer, make_pkt(log_h, 50i64))
  // First t=10 timer is re-entrant (fires 101 and schedules 25)
  let rp: Handle = r6_alloc(24u64)
  r6_set64(rp, 0u64, i64(u64(log_h)))
  r6_set64(rp, 1u64, 101i64)
  r6_set64(rp, 2u64, i64(u64(r)))
  reactor_schedule_after(r, 10i64, on_reentrant, i64(u64(rp)))
  reactor_schedule_after(r, 30i64, on_timer, make_pkt(log_h, 30i64))
  // Second t=10 timer must fire strictly AFTER first t=10 timer (FIFO tie-breaking)
  reactor_schedule_after(r, 10i64, on_timer, make_pkt(log_h, 102i64))
  reactor_schedule_after(r, 0i64, on_timer, make_pkt(log_h, 1i64))
  geis reactor_pending(r) == 5i64

  geis reactor_tick(r, 0i64) == 1i64
  geis reactor_pending(r) == 4i64
  geis reactor_tick(r, 10i64) == 2i64
  // Now pending: 25 (re-entrant), 30, 50
  geis reactor_pending(r) == 3i64
  geis reactor_tick(r, 20i64) == 0i64
  geis reactor_tick(r, 25i64) == 1i64
  geis reactor_tick(r, 100i64) == 2i64
  geis reactor_pending(r) == 0i64
  geis reactor_now(r) == 100i64

  // Verify exact fire sequence: [1, 101, 102, 25, 30, 50]
  geis r6_get64(log_h, 0u64) == 6i64
  geis r6_get64(log_h, 1u64) == 1i64
  geis r6_get64(log_h, 2u64) == 101i64
  geis r6_get64(log_h, 3u64) == 102i64
  geis r6_get64(log_h, 4u64) == 25i64
  geis r6_get64(log_h, 5u64) == 30i64
  geis r6_get64(log_h, 6u64) == 50i64

  // Heap growth test: insert 20 timers in reverse order (initial cap is 16 -> forces r6_realloc)
  r6_set64(log_h, 0u64, 0i64)
  let mut gi: i64 = 20i64
  while gi >= 1i64 {
    reactor_schedule_after(r, gi, on_timer, make_pkt(log_h, gi))
    gi = gi - 1i64
  }
  geis reactor_pending(r) == 20i64
  geis reactor_tick(r, 200i64) == 20i64
  geis reactor_pending(r) == 0i64
  let mut vi: i64 = 1i64
  while vi <= 20i64 {
    geis r6_get64(log_h, u64(vi)) == vi
    vi = vi + 1i64
  }
  r6_free(log_h)
  reactor_free(r)

  // Part B: CancelToken across OS threads
  let tok: Handle = cancel_new()
  geis cancel_is_cancelled(tok) == 0i64
  let wth: Handle = r6_thread_spawn(u64(cancel_worker), i64(u64(tok)))
  r6_sleep_ms(5i64)
  cancel(tok)
  geis cancel_is_cancelled(tok) == 1i64
  geis r6_thread_join(wth) == 1i64
  cancel_free(tok)

  // Part C: RateLimiter token bucket (cap=5, refill=10/sec = 1 token/100ms)
  let lim: Handle = limiter_new(5i64, 10i64)
  geis limiter_tokens(lim) == 5i64
  geis limiter_try_acquire(lim, 1000i64, 3i64) == 1i64
  geis limiter_try_acquire(lim, 1000i64, 2i64) == 1i64
  geis limiter_tokens(lim) == 0i64
  geis limiter_try_acquire(lim, 1000i64, 1i64) == 0i64
  // After 50ms -> 0.5 token -> still rejected, but fractional 500 milli-tokens preserved!
  geis limiter_try_acquire(lim, 1050i64, 1i64) == 0i64
  // After another 50ms -> 1.0 exact token -> acquired!
  geis limiter_try_acquire(lim, 1100i64, 1i64) == 1i64
  geis limiter_try_acquire(lim, 1100i64, 1i64) == 0i64
  // Long idle refills up to cap=5 (not higher)
  geis limiter_try_acquire(lim, 10000i64, 6i64) == 0i64
  geis limiter_try_acquire(lim, 10000i64, 5i64) == 1i64
  limiter_free(lim)

  // Part D: CircuitBreaker Closed(0) -> Open(1) -> HalfOpen(2) -> Open(1) -> HalfOpen(2) -> Closed(0)
  let cb: Handle = cb_new(3i64, 500i64)
  geis cb_state(cb) == 0i64
  geis cb_allow(cb, 1000i64) == 1i64
  geis cb_record_err(cb, 1000i64) == 0i64
  geis cb_record_err(cb, 1001i64) == 0i64
  geis cb_record_err(cb, 1002i64) == 1i64
  geis cb_state(cb) == 1i64
  geis cb_allow(cb, 1200i64) == 0i64
  geis cb_allow(cb, 1501i64) == 0i64
  // At 1502 (1002 + 500): transitions to HalfOpen (2) and permits 1 probe
  geis cb_allow(cb, 1502i64) == 1i64
  geis cb_state(cb) == 2i64
  // Second concurrent call while probe in flight rejected
  geis cb_allow(cb, 1502i64) == 0i64
  // Probe fails -> immediately back to Open (1) at 1510
  geis cb_record_err(cb, 1510i64) == 1i64
  geis cb_state(cb) == 1i64
  geis cb_allow(cb, 2000i64) == 0i64
  // At 2010: HalfOpen probe succeeds -> back to Closed (0)
  geis cb_allow(cb, 2010i64) == 1i64
  geis cb_state(cb) == 2i64
  geis cb_record_ok(cb) == 0i64
  geis cb_state(cb) == 0i64
  geis cb_allow(cb, 2011i64) == 1i64
  cb_free(cb)

  r6_print_i64(42i64)
  let live: u64 = r6_vheap_live_handles()
  r6_print_u64(live)
  geis live == 0u64
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_reactor', src, [modObjs.reactor], [modRmis.reactor]);
      assert.equal(res.status, 0, `test_reactor failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), ['42', '0']);
    });

    await t.test('5. Live OS-threaded stateful Actor (send, ask, multi-sender stress, sequential order & stop)', () => {
      const src = `program
extern fn r6_thread_spawn(fn_ptr: u64, arg: i64) -> Handle
extern fn r6_thread_join(th: Handle) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn counter_handler(state: i64, delta: i64) -> i64 {
  return state + delta
}

fn poly_handler(state: i64, msg: i64) -> i64 {
  return state * 3i64 + msg
}

fn sender_thread(actor_raw: i64) -> i64 {
  let a: Handle = Handle(u64(actor_raw))
  let mut i: i64 = 1i64
  while i <= 100i64 {
    geis actor_send(a, i) == 1i64
    i = i + 1i64
  }
  return 100i64
}

fn main() -> i64 {
  // Actor 1: Stateful counter with send + ask + 4 concurrent sender threads + stop
  let a: Handle = actor_spawn(counter_handler, 100i64, 32i64)
  geis actor_send(a, 10i64) == 1i64
  geis actor_send(a, 25i64) == 1i64
  geis actor_send(a, -5i64) == 1i64
  // Synchronous ask observes all preceding sends in FIFO order
  let mid1: i64 = actor_ask(a, 0i64)
  geis mid1 == 130i64
  let mid2: i64 = actor_ask(a, 70i64)
  geis mid2 == 200i64

  let s1: Handle = r6_thread_spawn(u64(sender_thread), i64(u64(a)))
  let s2: Handle = r6_thread_spawn(u64(sender_thread), i64(u64(a)))
  let s3: Handle = r6_thread_spawn(u64(sender_thread), i64(u64(a)))
  let s4: Handle = r6_thread_spawn(u64(sender_thread), i64(u64(a)))
  let mut k: i64 = 0i64
  while k < 10i64 {
    let _st: i64 = actor_ask(a, 1i64)
    k = k + 1i64
  }
  geis r6_thread_join(s1) + r6_thread_join(s2) + r6_thread_join(s3) + r6_thread_join(s4) == 400i64

  // Stop drains any remaining queued sends and returns exact final state:
  // 200 + 4*(100*101/2) + 10 = 200 + 20200 + 10 = 20410
  let final_counter: i64 = actor_stop(a)
  geis final_counter == 20410i64

  // Actor 2: Non-commutative sequential state transition verifies strict FIFO mailbox order
  // start=1 -> *3+2 = 5 -> *3+4 = 19 -> *3+1 = 58
  let b: Handle = actor_spawn(poly_handler, 1i64, 8i64)
  geis actor_send(b, 2i64) == 1i64
  geis actor_send(b, 4i64) == 1i64
  geis actor_ask(b, 1i64) == 58i64
  geis actor_processed(b) == 3i64
  let final_poly: i64 = actor_stop(b)
  geis final_poly == 58i64

  r6_print_i64(final_counter)
  r6_print_i64(final_poly)
  let live: u64 = r6_vheap_live_handles()
  r6_print_u64(live)
  geis live == 0u64
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_actor', src, [modObjs.actor], [modRmis.actor]);
      assert.equal(res.status, 0, `test_actor failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), ['20410', '58', '0']);
    });

    await t.test('6. Deterministic exit-2 safety traps on invalid concurrency parameters', () => {
      const traps = [
        { name: 'trap_pool_0', mod: 'pool', src: 'program\nfn main() -> i64 { let _p: Handle = pool_new(0i64) return 0i64 }\n' },
        { name: 'trap_ring_0', mod: 'ring', src: 'program\nfn main() -> i64 { let _r: Handle = ring_new(0i64) return 0i64 }\n' },
        { name: 'trap_cb_0', mod: 'reactor', src: 'program\nfn main() -> i64 { let _c: Handle = cb_new(0i64, 100i64) return 0i64 }\n' },
        { name: 'trap_actor_0', mod: 'actor', src: 'program\nfn h(s: i64, m: i64) -> i64 { return s + m }\nfn main() -> i64 { let _a: Handle = actor_spawn(h, 0i64, 0i64) return 0i64 }\n' },
      ];
      for (const tc of traps) {
        const { res } = compileAndRun(rc6, rt6Obj, tmp, tc.name, tc.src, [modObjs[tc.mod]], [modRmis[tc.mod]]);
        assert.equal(res.status, 2, `${tc.name} must trap with exit 2, got ${res.status}`);
      }
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
