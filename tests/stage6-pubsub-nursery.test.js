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

const MODULES = ['pubsub', 'retry', 'nursery'];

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

test('Runelle Stage-6 Pub/Sub, Retry/Bulkhead & Structured Concurrency Nursery Suite', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-psn-'));
  try {
    const { rc6, rt6Obj } = acquireCompiler(tmp);
    const modObjs = {};
    const modRmis = {};

    await t.test('1. Hygiene + 4-target compile + .rmi validation + bit-identical ARM64 .text', () => {
      const forbiddenWord = String.fromCharCode(98, 108, 111, 111, 100);
      const forbiddenRe = new RegExp(forbiddenWord, 'i');
      const homePathRe = new RegExp('/home/' + 'antigravity');
      const stage4Re = new RegExp('r' + '4_');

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

    await t.test('2. s6_pubsub: wildcard */# matching, bounded backpressure, unsubscribe & 4-thread MT publish', () => {
      const src = `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_get64(h: Handle, idx: u64) -> i64
extern fn r6_set64(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_thread_spawn(fn_ptr: u64, arg: i64) -> Handle
extern fn r6_thread_join(th: Handle) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn drain_sum(sub: Handle) -> i64 {
  let mut acc: i64 = 0i64
  while true {
    let r: PubSubRecv = pubsub_try_recv(sub)
    let has_m: i64 = match r {
      PubSubRecv::Msg(_v) => 1i64,
      PubSubRecv::Empty => 0i64,
    }
    if has_m == 0i64 { break }
    let v: i64 = match r {
      PubSubRecv::Msg(x) => x,
      PubSubRecv::Empty => 0i64,
    }
    acc = acc + v
  }
  return acc
}

fn pub_worker(ctx_raw: i64) -> i64 {
  // ctx: [0]=broker, [1]=topic_str
  let ctx: Handle = Handle(u64(ctx_raw))
  let b: Handle = Handle(u64(r6_get64(ctx, 0u64)))
  let topic: Handle = Handle(u64(r6_get64(ctx, 1u64)))
  let mut i: i64 = 1i64
  while i <= 200i64 {
    let _d: i64 = pubsub_publish(b, topic, i)
    i = i + 1i64
  }
  return 200i64
}

fn main() -> i64 {
  // 1. Hierarchical wildcard topic matching
  let p_star: str = "orders.*.created"
  let p_hash: str = "orders.#"
  let p_mid: str = "metrics.#.latency"
  let p_all: str = "#"
  let t1: str = "orders.us.created"
  let t2: str = "orders.created"
  let t3: str = "orders.us.east.created"
  let t4: str = "orders"
  let t5: str = "metrics.latency"
  let t6: str = "metrics.http.v2.latency"
  let t7: str = "metrics.http.error"

  geis pubsub_topic_match(p_star, t1) == 1i64
  geis pubsub_topic_match(p_star, t2) == 0i64
  geis pubsub_topic_match(p_star, t3) == 0i64
  geis pubsub_topic_match(p_hash, t4) == 1i64
  geis pubsub_topic_match(p_hash, t1) == 1i64
  geis pubsub_topic_match(p_hash, t3) == 1i64
  geis pubsub_topic_match(p_hash, t7) == 0i64
  geis pubsub_topic_match(p_mid, t5) == 1i64
  geis pubsub_topic_match(p_mid, t6) == 1i64
  geis pubsub_topic_match(p_mid, t7) == 0i64
  geis pubsub_topic_match(p_all, t7) == 1i64

  // 2. Bounded queue backpressure & unsubscribe
  let b0: Handle = pubsub_new()
  let small_sub: Handle = pubsub_subscribe(b0, p_star, 3i64)
  geis pubsub_sub_count(b0) == 1i64
  geis pubsub_publish(b0, t1, 10i64) == 1i64
  geis pubsub_publish(b0, t1, 20i64) == 1i64
  geis pubsub_publish(b0, t1, 30i64) == 1i64
  // 4th & 5th overflow bounded cap=3 -> dropped
  geis pubsub_publish(b0, t1, 40i64) == 0i64
  geis pubsub_publish(b0, t1, 50i64) == 0i64
  geis pubsub_sub_len(small_sub) == 3i64
  geis pubsub_sub_dropped(small_sub) == 2i64
  geis drain_sum(small_sub) == 60i64
  geis pubsub_sub_len(small_sub) == 0i64
  geis pubsub_unsubscribe(b0, small_sub) == 1i64
  geis pubsub_sub_count(b0) == 0i64
  geis pubsub_publish(b0, t1, 99i64) == 0i64
  pubsub_free(b0)

  // 3. Live 4-thread concurrent publishing across 3 wildcard subscribers
  let b: Handle = pubsub_new()
  let sub_orders: Handle = pubsub_subscribe(b, p_star, 1024i64)
  let sub_metrics: Handle = pubsub_subscribe(b, p_mid, 1024i64)
  let sub_all: Handle = pubsub_subscribe(b, p_all, 1024i64)

  let t_eu: str = "orders.eu.created"
  let t_audit: str = "audit.login"

  let c1: Handle = r6_alloc(16u64) r6_set64(c1, 0u64, i64(u64(b))) r6_set64(c1, 1u64, i64(u64(t1)))
  let c2: Handle = r6_alloc(16u64) r6_set64(c2, 0u64, i64(u64(b))) r6_set64(c2, 1u64, i64(u64(t_eu)))
  let c3: Handle = r6_alloc(16u64) r6_set64(c3, 0u64, i64(u64(b))) r6_set64(c3, 1u64, i64(u64(t6)))
  let c4: Handle = r6_alloc(16u64) r6_set64(c4, 0u64, i64(u64(b))) r6_set64(c4, 1u64, i64(u64(t_audit)))

  let th1: Handle = r6_thread_spawn(u64(pub_worker), i64(u64(c1)))
  let th2: Handle = r6_thread_spawn(u64(pub_worker), i64(u64(c2)))
  let th3: Handle = r6_thread_spawn(u64(pub_worker), i64(u64(c3)))
  let th4: Handle = r6_thread_spawn(u64(pub_worker), i64(u64(c4)))
  geis r6_thread_join(th1) + r6_thread_join(th2) + r6_thread_join(th3) + r6_thread_join(th4) == 800i64
  r6_free(c1) r6_free(c2) r6_free(c3) r6_free(c4)

  geis pubsub_published_total(b) == 800i64
  geis pubsub_sub_len(sub_orders) == 400i64
  geis pubsub_sub_len(sub_metrics) == 200i64
  geis pubsub_sub_len(sub_all) == 800i64
  let sum_ord: i64 = drain_sum(sub_orders)
  let sum_met: i64 = drain_sum(sub_metrics)
  let sum_all: i64 = drain_sum(sub_all)
  geis sum_ord == 40200i64
  geis sum_met == 20100i64
  geis sum_all == 80400i64

  pubsub_free(b)
  r6_free(t_eu) r6_free(t_audit)
  r6_free(p_star) r6_free(p_hash) r6_free(p_mid) r6_free(p_all)
  r6_free(t1) r6_free(t2) r6_free(t3) r6_free(t4) r6_free(t5) r6_free(t6) r6_free(t7)

  r6_print_i64(sum_all)
  let live: u64 = r6_vheap_live_handles()
  r6_print_u64(live)
  geis live == 0u64
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_pubsub', src, [modObjs.pubsub], [modRmis.pubsub]);
      assert.equal(res.status, 0, `test_pubsub failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), ['80400', '0']);
    });

    await t.test('3. s6_retry: exponential backoff w/ jitter, deadline budget & 8-thread Semaphore/Bulkhead', () => {
      const src = `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_get64(h: Handle, idx: u64) -> i64
extern fn r6_set64(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_sleep_ms(ms: i64) -> i64
extern fn r6_thread_spawn(fn_ptr: u64, arg: i64) -> Handle
extern fn r6_thread_join(th: Handle) -> i64
extern fn r6_atomic_new(init: i64) -> Handle
extern fn r6_atomic_free(h: Handle) -> i64
extern fn r6_atomic_load(h: Handle) -> i64
extern fn r6_atomic_add(h: Handle, delta: i64) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn flaky_op(attempt: i64, ctx_raw: i64) -> i64 {
  // ctx: [0]=attempts_run, [1]=succeed_on_attempt
  let ctx: Handle = Handle(u64(ctx_raw))
  r6_set64(ctx, 0u64, r6_get64(ctx, 0u64) + 1i64)
  if attempt >= r6_get64(ctx, 1u64) {
    return 0i64
  }
  return 503i64
}

fn bulkhead_job(acc_raw: i64) -> i64 {
  let acc_a: Handle = Handle(u64(acc_raw))
  r6_sleep_ms(2i64)
  r6_atomic_add(acc_a, 1i64)
  return 1i64
}

fn bulkhead_worker(ctx_raw: i64) -> i64 {
  // ctx: [0]=sem, [1]=acc_a
  let ctx: Handle = Handle(u64(ctx_raw))
  let sem: Handle = Handle(u64(r6_get64(ctx, 0u64)))
  let acc_raw: i64 = r6_get64(ctx, 1u64)
  let mut i: i64 = 0i64
  let mut done: i64 = 0i64
  while i < 8i64 {
    done = done + bulkhead_run(sem, bulkhead_job, acc_raw)
    i = i + 1i64
  }
  return done
}

fn main() -> i64 {
  // 1. Pure exponential backoff (jitter=0, overflow-safe cap at attempt=50)
  let p0: Handle = retry_policy_new(10i64, 100i64, 6i64, 0i64, 1u64)
  geis retry_next_delay_ms(p0, 0i64) == 10i64
  geis retry_next_delay_ms(p0, 1i64) == 20i64
  geis retry_next_delay_ms(p0, 2i64) == 40i64
  geis retry_next_delay_ms(p0, 3i64) == 80i64
  geis retry_next_delay_ms(p0, 4i64) == 100i64
  geis retry_next_delay_ms(p0, 50i64) == 100i64
  retry_policy_free(p0)

  // 2. Deterministic equal jitter (50%) & full jitter (100%)
  let pe1: Handle = retry_policy_new(10i64, 200i64, 5i64, 50i64, 42u64)
  let pe2: Handle = retry_policy_new(10i64, 200i64, 5i64, 50i64, 42u64)
  let mut ji: i64 = 0i64
  while ji < 5i64 {
    let d1: i64 = retry_next_delay_ms(pe1, ji)
    let d2: i64 = retry_next_delay_ms(pe2, ji)
    geis d1 == d2
    geis d1 >= 0i64 && d1 <= 200i64
    ji = ji + 1i64
  }
  retry_policy_free(pe1)
  retry_policy_free(pe2)

  let pf: Handle = retry_policy_new(20i64, 100i64, 5i64, 100i64, 99u64)
  let mut fi: i64 = 0i64
  while fi < 10i64 {
    let df: i64 = retry_next_delay_ms(pf, 2i64) // raw = 80, full jitter in [0..80]
    geis df >= 0i64 && df <= 80i64
    fi = fi + 1i64
  }
  retry_policy_free(pf)

  // 3. Deadline budget (logical clock + live retry_run)
  let dl_log: Handle = deadline_from_ms(1000i64, 250i64)
  geis deadline_remaining_at(dl_log, 1000i64) == 250i64
  geis deadline_remaining_at(dl_log, 1100i64) == 150i64
  geis deadline_is_expired_at(dl_log, 1249i64) == 0i64
  geis deadline_is_expired_at(dl_log, 1250i64) == 1i64
  geis deadline_remaining_at(dl_log, 1500i64) == 0i64
  deadline_free(dl_log)

  // retry_run succeeds on attempt 3
  let pr: Handle = retry_policy_new(1i64, 4i64, 6i64, 0i64, 7u64)
  let ctx: Handle = r6_alloc(16u64)
  r6_set64(ctx, 0u64, 0i64)
  r6_set64(ctx, 1u64, 3i64)
  let dl_ok: Handle = deadline_after_ms(5000i64)
  geis retry_run(pr, dl_ok, flaky_op, i64(u64(ctx))) == 0i64
  geis r6_get64(ctx, 0u64) == 4i64
  deadline_free(dl_ok)

  // retry_run stops early when deadline budget is too small for next backoff
  let pr_slow: Handle = retry_policy_new(500i64, 2000i64, 5i64, 0i64, 7u64)
  r6_set64(ctx, 0u64, 0i64)
  r6_set64(ctx, 1u64, 10i64)
  let dl_tight: Handle = deadline_after_ms(20i64)
  geis retry_run(pr_slow, dl_tight, flaky_op, i64(u64(ctx))) == 503i64
  geis r6_get64(ctx, 0u64) == 1i64
  deadline_free(dl_tight)
  retry_policy_free(pr_slow)
  retry_policy_free(pr)
  r6_free(ctx)

  // 4. Thread-safe Counting Semaphore / Bulkhead (max_permits=3 across 8 OS threads)
  let sem: Handle = sem_new(3i64)
  geis sem_available(sem) == 3i64
  geis sem_try_acquire(sem) == 1i64
  geis sem_try_acquire(sem) == 1i64
  geis sem_try_acquire(sem) == 1i64
  geis sem_try_acquire(sem) == 0i64
  geis sem_rejected(sem) == 1i64
  // Timed acquire against exhausted semaphore times out cleanly
  let dl_sem: Handle = deadline_after_ms(3i64)
  geis sem_acquire_before(sem, dl_sem) == 0i64
  deadline_free(dl_sem)
  geis sem_release(sem) == 1i64
  geis sem_release(sem) == 2i64
  geis sem_release(sem) == 3i64
  geis sem_active(sem) == 0i64

  let acc_a: Handle = r6_atomic_new(0i64)
  let bctx: Handle = r6_alloc(16u64)
  r6_set64(bctx, 0u64, i64(u64(sem)))
  r6_set64(bctx, 1u64, i64(u64(acc_a)))

  let t1: Handle = r6_thread_spawn(u64(bulkhead_worker), i64(u64(bctx)))
  let t2: Handle = r6_thread_spawn(u64(bulkhead_worker), i64(u64(bctx)))
  let t3: Handle = r6_thread_spawn(u64(bulkhead_worker), i64(u64(bctx)))
  let t4: Handle = r6_thread_spawn(u64(bulkhead_worker), i64(u64(bctx)))
  let t5: Handle = r6_thread_spawn(u64(bulkhead_worker), i64(u64(bctx)))
  let t6: Handle = r6_thread_spawn(u64(bulkhead_worker), i64(u64(bctx)))
  let t7: Handle = r6_thread_spawn(u64(bulkhead_worker), i64(u64(bctx)))
  let t8: Handle = r6_thread_spawn(u64(bulkhead_worker), i64(u64(bctx)))

  let total: i64 = r6_thread_join(t1) + r6_thread_join(t2) + r6_thread_join(t3) + r6_thread_join(t4) +
                   r6_thread_join(t5) + r6_thread_join(t6) + r6_thread_join(t7) + r6_thread_join(t8)
  geis total == 64i64
  geis r6_atomic_load(acc_a) == 64i64
  geis sem_available(sem) == 3i64
  geis sem_active(sem) == 0i64
  // Bulkhead invariant: peak concurrent holders NEVER exceeded max_permits=3!
  let peak: i64 = sem_peak_active(sem)
  geis peak >= 1i64 && peak <= 3i64

  r6_free(bctx)
  r6_atomic_free(acc_a)
  sem_free(sem)

  r6_print_i64(total)
  let live: u64 = r6_vheap_live_handles()
  r6_print_u64(live)
  geis live == 0u64
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_retry', src, [modObjs.retry], [modRmis.retry]);
      assert.equal(res.status, 0, `test_retry failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), ['64', '0']);
    });

    await t.test('4. s6_nursery: structured concurrency TaskGroup, error cancellation & guaranteed join', () => {
      const src = `program
extern fn r6_sleep_ms(ms: i64) -> i64
extern fn r6_yield() -> i64
extern fn r6_atomic_new(init: i64) -> Handle
extern fn r6_atomic_free(h: Handle) -> i64
extern fn r6_atomic_load(h: Handle) -> i64
extern fn r6_atomic_add(h: Handle, delta: i64) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn ok_task(cancel_flag: Handle, acc_raw: i64) -> i64 {
  geis nursery_is_cancelled(cancel_flag) == 0i64
  r6_sleep_ms(2i64)
  r6_atomic_add(Handle(u64(acc_raw)), 1i64)
  return 0i64
}

fn fail_fast_task(cancel_flag: Handle, err_code: i64) -> i64 {
  let _c: i64 = nursery_is_cancelled(cancel_flag)
  r6_sleep_ms(3i64)
  return err_code
}

fn wait_cancel_task(cancel_flag: Handle, canceled_acc_raw: i64) -> i64 {
  let mut spins: i64 = 0i64
  while nursery_is_cancelled(cancel_flag) == 0i64 {
    if spins < 64i64 {
      r6_yield()
      spins = spins + 1i64
    } else {
      r6_sleep_ms(1i64)
    }
  }
  r6_atomic_add(Handle(u64(canceled_acc_raw)), 1i64)
  return 99i64
}

fn run_n_ok(cancel_flag: Handle, idx: i64) -> i64 {
  let _c: i64 = nursery_is_cancelled(cancel_flag)
  let _x: i64 = idx
  return 0i64
}

fn run_n_fail(cancel_flag: Handle, idx: i64) -> i64 {
  if idx == 2i64 {
    r6_sleep_ms(2i64)
    return 77i64
  }
  while nursery_is_cancelled(cancel_flag) == 0i64 {
    r6_yield()
  }
  return 0i64
}

fn main() -> i64 {
  // 1. All-success structured nursery (8 OS threads)
  let n1: Handle = nursery_new()
  let acc1: Handle = r6_atomic_new(0i64)
  let mut i: i64 = 0i64
  while i < 8i64 {
    geis nursery_spawn(n1, ok_task, i64(u64(acc1))) == i
    i = i + 1i64
  }
  geis nursery_task_count(n1) == 8i64
  geis nursery_join_all(n1) == 0i64
  geis nursery_completed_count(n1) == 8i64
  geis r6_atomic_load(acc1) == 8i64
  geis nursery_is_cancelled(nursery_cancel_flag(n1)) == 0i64
  let mut k: i64 = 0i64
  while k < 8i64 {
    geis nursery_result(n1, k) == 0i64
    k = k + 1i64
  }
  nursery_free(n1)
  r6_atomic_free(acc1)

  // 2. First-error cancellation: 1 failing task cancels 6 sibling waiters & all 7 join cleanly
  let n2: Handle = nursery_new()
  let canc_acc: Handle = r6_atomic_new(0i64)
  let mut j: i64 = 0i64
  while j < 6i64 {
    nursery_spawn(n2, wait_cancel_task, i64(u64(canc_acc)))
    j = j + 1i64
  }
  nursery_spawn(n2, fail_fast_task, 42i64)
  let err2: i64 = nursery_join_all(n2)
  geis err2 == 42i64
  geis nursery_is_cancelled(nursery_cancel_flag(n2)) == 1i64
  geis nursery_completed_count(n2) == 7i64
  geis r6_atomic_load(canc_acc) == 6i64
  geis nursery_result(n2, 6i64) == 42i64
  geis nursery_result(n2, 0i64) == 99i64
  nursery_free(n2)
  r6_atomic_free(canc_acc)

  // 3. Guaranteed join even if caller calls nursery_free() without explicit nursery_join_all()
  let n3: Handle = nursery_new()
  let acc3: Handle = r6_atomic_new(0i64)
  nursery_spawn(n3, ok_task, i64(u64(acc3)))
  nursery_spawn(n3, ok_task, i64(u64(acc3)))
  nursery_spawn(n3, ok_task, i64(u64(acc3)))
  nursery_spawn(n3, ok_task, i64(u64(acc3)))
  nursery_free(n3)
  // Every child MUST have completed before nursery_free returned!
  geis r6_atomic_load(acc3) == 4i64
  r6_atomic_free(acc3)

  // 4. Scoped one-shot nursery_run_n
  geis nursery_run_n(6i64, run_n_ok) == 0i64
  geis nursery_run_n(6i64, run_n_fail) == 77i64

  r6_print_i64(42i64)
  let live: u64 = r6_vheap_live_handles()
  r6_print_u64(live)
  geis live == 0u64
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_nursery', src, [modObjs.nursery], [modRmis.nursery]);
      assert.equal(res.status, 0, `test_nursery failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), ['42', '0']);
    });

    await t.test('5. Combined 3-module link (s6_pubsub + s6_retry + s6_nursery) + exit-2 safety traps', () => {
      const combinedSrc = `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_get64(h: Handle, idx: u64) -> i64
extern fn r6_set64(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_sleep_ms(ms: i64) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn publish_one(pkt_raw: i64) -> i64 {
  // pkt: [0]=broker, [1]=topic, [2]=val
  let pkt: Handle = Handle(u64(pkt_raw))
  let b: Handle = Handle(u64(r6_get64(pkt, 0u64)))
  let topic: Handle = Handle(u64(r6_get64(pkt, 1u64)))
  let val: i64 = r6_get64(pkt, 2u64)
  r6_sleep_ms(1i64)
  return pubsub_publish(b, topic, val)
}

fn worker_task(cancel_flag: Handle, ctx_raw: i64) -> i64 {
  // ctx: [0]=broker, [1]=sem, [2]=topic, [3]=worker_id
  let ctx: Handle = Handle(u64(ctx_raw))
  let b: Handle = Handle(u64(r6_get64(ctx, 0u64)))
  let sem: Handle = Handle(u64(r6_get64(ctx, 1u64)))
  let topic: Handle = Handle(u64(r6_get64(ctx, 2u64)))
  let wid: i64 = r6_get64(ctx, 3u64)
  r6_free(ctx)

  let pkt: Handle = r6_alloc(24u64)
  r6_set64(pkt, 0u64, i64(u64(b)))
  r6_set64(pkt, 1u64, i64(u64(topic)))
  let mut i: i64 = 1i64
  while i <= 5i64 && nursery_is_cancelled(cancel_flag) == 0i64 {
    r6_set64(pkt, 2u64, wid * 10i64 + i)
    let _d: i64 = bulkhead_run(sem, publish_one, i64(u64(pkt)))
    i = i + 1i64
  }
  r6_free(pkt)
  return 0i64
}

fn main() -> i64 {
  let b: Handle = pubsub_new()
  let pat: str = "jobs.#"
  let topic: str = "jobs.worker.done"
  let sub: Handle = pubsub_subscribe(b, pat, 64i64)
  let sem: Handle = sem_new(2i64)
  let n: Handle = nursery_new()

  let mut w: i64 = 1i64
  while w <= 4i64 {
    let ctx: Handle = r6_alloc(32u64)
    r6_set64(ctx, 0u64, i64(u64(b)))
    r6_set64(ctx, 1u64, i64(u64(sem)))
    r6_set64(ctx, 2u64, i64(u64(topic)))
    r6_set64(ctx, 3u64, w)
    nursery_spawn(n, worker_task, i64(u64(ctx)))
    w = w + 1i64
  }
  geis nursery_join_all(n) == 0i64
  nursery_free(n)

  geis sem_peak_active(sem) <= 2i64
  geis sem_available(sem) == 2i64
  sem_free(sem)

  geis pubsub_sub_len(sub) == 20i64
  let mut sum: i64 = 0i64
  while true {
    let r: PubSubRecv = pubsub_try_recv(sub)
    let has_m: i64 = match r {
      PubSubRecv::Msg(_v) => 1i64,
      PubSubRecv::Empty => 0i64,
    }
    if has_m == 0i64 { break }
    let v: i64 = match r {
      PubSubRecv::Msg(x) => x,
      PubSubRecv::Empty => 0i64,
    }
    sum = sum + v
  }
  // 4 workers (1..4) x 5 msgs (1..5): sum = 5*(10+20+30+40) + 4*(1+2+3+4+5) = 500 + 60 = 560
  geis sum == 560i64
  pubsub_free(b)
  r6_free(pat)
  r6_free(topic)

  r6_print_i64(sum)
  let live: u64 = r6_vheap_live_handles()
  r6_print_u64(live)
  geis live == 0u64
  return 0i64
}
`;
      const { res } = compileAndRun(
        rc6,
        rt6Obj,
        tmp,
        'test_combined_psn',
        combinedSrc,
        [modObjs.pubsub, modObjs.retry, modObjs.nursery],
        [modRmis.pubsub, modRmis.retry, modRmis.nursery]
      );
      assert.equal(res.status, 0, `test_combined_psn failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), ['560', '0']);

      // Safety traps (exit 2)
      const trapSem = `program
fn main() -> i64 {
  let s: Handle = sem_new(2i64)
  sem_release(s)
  return 0i64
}
`;
      assert.equal(compileAndRun(rc6, rt6Obj, tmp, 'trap_sem_overrelease', trapSem, [modObjs.retry], [modRmis.retry]).res.status, 2);

      const trapNursery = `program
fn t(c: Handle, a: i64) -> i64 { let _x: Handle = c return a }
fn main() -> i64 {
  let n: Handle = nursery_new()
  nursery_join_all(n)
  nursery_spawn(n, t, 0i64)
  return 0i64
}
`;
      assert.equal(compileAndRun(rc6, rt6Obj, tmp, 'trap_nursery_after_join', trapNursery, [modObjs.nursery], [modRmis.nursery]).res.status, 2);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
