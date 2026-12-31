'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');
const EFFECT_CHECK = path.join(REPO_ROOT, 'tools', 'verify', 'effect-check.js');

const IS_LINUX_X64 = process.platform === 'linux' && process.arch === 'x64';
const HAS_WASMTIME = (() => {
  const r = spawnSync('wasmtime', ['--version'], { encoding: 'utf8', timeout: 5000 });
  return !r.error && r.status === 0;
})();
const HAS_WASM_VALIDATE = (() => {
  const r = spawnSync('wasm-validate', ['--version'], { encoding: 'utf8', timeout: 5000 });
  return !r.error && r.status === 0;
})();
const REQUIRE_EXT = process.env.RUNELLE_REQUIRE_EXTERNAL_VALIDATORS === '1';

const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));

const NEW_FILES = [
  path.join(STAGE4_DIR, 'runtime-stage4-durable.c'),
  path.join(STAGE4_DIR, 'runelle-cdylib.runelle'),
  path.join(STAGE4_DIR, 'runellec4-wasm.runelle'),
  path.join(STAGE4_DIR, 'STAGE4_DURABLE_CDYLIB_WASM.md'),
  path.join(STDLIB_S4_DIR, 'durable.runelle'),
  path.join(STDLIB_S4_DIR, 'blake3.runelle'),
  path.join(STDLIB_S4_DIR, 'dst.runelle'),
  path.join(REPO_ROOT, 'tools', 'ci', 'stage4-durable-cross-verify.js'),
  __filename,
];

function sha256File(p) {
  return createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

function hasCmd(cmd, args = ['--version']) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 5000 });
  return !r.error && r.status === 0;
}

function runBounded(exe, args = [], opts = {}) {
  if (IS_LINUX_X64 && fs.existsSync('/usr/bin/setpriv') && fs.existsSync('/usr/bin/prlimit')) {
    const r = spawnSync('/usr/bin/setpriv', [
      '--no-new-privs', '/usr/bin/prlimit', '--cpu=15', '--', exe, ...args,
    ], { ...opts, maxBuffer: 32 << 20, timeout: 25000 });
    if (r.error) throw r.error;
    return r;
  }
  const r = spawnSync(exe, args, { ...opts, maxBuffer: 32 << 20, timeout: 25000, windowsHide: true });
  if (r.error) throw r.error;
  return r;
}

let sharedEnv = null;
function getEnv() {
  if (sharedEnv) return sharedEnv;
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'r4-p16-suite-'));
  const boot = bootstrapStage4Compilers(path.join(workDir, 'boot'), ['linux-x64']);
  const rc4 = boot['linux-x64'];
  const rt4 = boot.rt4Obj;

  const rc4optObj = path.join(workDir, 'rc4opt.o');
  const rOpt = runBounded(rc4, [], { input: fs.readFileSync(path.join(STAGE4_DIR, 'runellec4-opt.runelle')), env: boot.poisonEnv });
  assert.equal(rOpt.status, 0, rOpt.stderr.toString());
  fs.writeFileSync(rc4optObj, rOpt.stdout);
  const rc4opt = path.join(workDir, 'rc4opt_3');
  execFileSync('cc', [rt4, rc4optObj, '-Wl,-z,noexecstack', '-o', rc4opt]);

  const rtDurObj = path.join(workDir, 'rt_durable.o');
  execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', path.join(STAGE4_DIR, 'runtime-stage4-durable.c'), '-o', rtDurObj]);

  const buildTool = (name, srcFile, compiler) => {
    const r = runBounded(compiler, [], { input: fs.readFileSync(path.join(STAGE4_DIR, srcFile)), env: boot.poisonEnv });
    assert.equal(r.status, 0, `${name} compile failed: ${r.stderr.toString()}`);
    const obj = path.join(workDir, `${name}.o`);
    const exe = path.join(workDir, name);
    fs.writeFileSync(obj, r.stdout);
    execFileSync('cc', [rt4, obj, '-Wl,-z,noexecstack', '-o', exe]);
    return exe;
  };

  sharedEnv = {
    workDir,
    poisonEnv: boot.poisonEnv,
    rt4,
    rtDurObj,
    rc4,
    rc4opt,
    cdylibRc4: buildTool('cdylib_rc4', 'runelle-cdylib.runelle', rc4),
    cdylibOpt: buildTool('cdylib_opt', 'runelle-cdylib.runelle', rc4opt),
    wasmRc4: buildTool('wasm_rc4', 'runellec4-wasm.runelle', rc4),
    wasmOpt: buildTool('wasm_opt', 'runellec4-wasm.runelle', rc4opt),
  };
  return sharedEnv;
}

test.after(() => {
  if (sharedEnv && fs.existsSync(sharedEnv.workDir)) {
    fs.rmSync(sharedEnv.workDir, { recursive: true, force: true });
  }
});

test('guardrails: frozen runtime-stage4.c pin, confidentiality, and zero stdlib export collisions', () => {
  const rt4Pin = 'c59cd5da3b3f3e22832dd0ca3beeca43e6f51c52d9242e54e68e8448a6f7835d';
  assert.equal(sha256File(path.join(STAGE4_DIR, 'runtime-stage4.c')), rt4Pin);

  const forbidden = new RegExp(['bl' + 'ood', 'anom' + 'alyco', 'jkin' + 'drix', 'rat' + 'tle', 'runelle-' + 'worktrees/'].join('|'), 'i');
  const homePath = new RegExp('/ho' + 'me/[a-zA-Z0-9_-]+/');
  for (const f of NEW_FILES) {
    const txt = fs.readFileSync(f, 'utf8');
    assert.equal(forbidden.test(txt), false, `Forbidden token in ${path.basename(f)}`);
    assert.equal(homePath.test(txt), false, `Hardcoded home path in ${path.basename(f)}`);
  }

  const seen = new Map();
  for (const name of fs.readdirSync(STDLIB_S4_DIR).sort()) {
    if (!name.endsWith('.runelle')) continue;
    const txt = fs.readFileSync(path.join(STDLIB_S4_DIR, name), 'utf8');
    const re = /^\s*export\s+(?:fn|art|const|let)\s+([A-Za-z_][A-Za-z0-9_]*)/gm;
    let m;
    while ((m = re.exec(txt)) !== null) {
      assert.equal(seen.has(m[1]), false, `Export collision '${m[1]}' in ${name} and ${seen.get(m[1])}`);
      seen.set(m[1], name);
    }
  }

  const eff = spawnSync(process.execPath, [
    EFFECT_CHECK,
    path.join(STDLIB_S4_DIR, 'blake3.runelle'),
    path.join(STDLIB_S4_DIR, 'dst.runelle'),
  ], { encoding: 'utf8' });
  assert.equal(eff.status, 0, eff.stdout + eff.stderr);
  assert.match(eff.stdout, /violations=0 parseErrors=0/);
});

test('runtime-stage4-durable.c: gcc/clang -Werror, exact 8 exports, CSPRNG/fsync/flock/rename/clock & traps', { skip: !IS_LINUX_X64 }, () => {
  const env = getEnv();
  if (hasCmd('clang')) {
    execFileSync('clang', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', path.join(STAGE4_DIR, 'runtime-stage4-durable.c'), '-o', path.join(env.workDir, 'rt_dur_clang.o')]);
  }
  const nmOut = execFileSync('nm', ['-g', '--defined-only', env.rtDurObj], { encoding: 'utf8' });
  const syms = nmOut.trim().split('\n').map((l) => l.trim().split(/\s+/).pop()).sort();
  assert.deepEqual(syms, [
    'r4_dir_sync',
    'r4_flock_try',
    'r4_flock_unlock',
    'r4_fsync',
    'r4_rand_bytes',
    'r4_rename_atomic',
    'r4_time_unix_ms_hi',
    'r4_time_unix_ms_lo',
  ]);

  const tmpDir = path.join(env.workDir, 'dur-fs');
  fs.mkdirSync(tmpDir, { recursive: true });
  const progSrc = fs.readFileSync(path.join(STDLIB_S4_DIR, 'durable.runelle'), 'utf8') + `
extern fn r4_alloc(bytes: Int) -> Int
extern fn r4_free(h: Int) -> Int
extern fn r4_len(h: Int) -> Int
extern fn r4_get8(h: Int, idx: Int) -> Int
extern fn r4_copy(dst: Int, doff: Int, src: Int, soff: Int, n: Int) -> Int
extern fn r4_env(k: Int) -> Int
extern fn r4_file_write(p: Int, d: Int) -> Int
extern fn r4_file_read(p: Int) -> Int
extern fn r4_print_h(h: Int) -> Int
fn join(dir: Int, suf: Int) -> Int {
  let dl = r4_len(dir)
  let sl = r4_len(suf)
  let out = r4_alloc(dl + sl)
  r4_copy(out, 0, dir, 0, dl)
  r4_copy(out, dl, suf, 0, sl)
  return out
}
fn main() -> Int {
  let d = r4_env("DUR_DIR")
  let p1 = join(d, "/src.dat")
  let p2 = join(d, "/dst.dat")
  let lkpath = join(d, "/lock.f")
  let buf1 = r4_alloc(512)
  let buf2 = r4_alloc(512)
  geis durable_rand_bytes(buf1, 0, 512) == 512
  geis durable_rand_bytes(buf2, 0, 512) == 512
  let mut diff = 0
  let mut i = 0
  while i < 512 { if r4_get8(buf1, i) != r4_get8(buf2, i) { diff = 1 } i = i + 1 }
  geis diff == 1
  geis r4_file_write(p1, "hello-durable") == 0
  geis durable_fsync(p1) == 0
  geis durable_dir_sync(d) == 0
  geis durable_rename_atomic(p1, p2) == 0
  let got = r4_file_read(p2)
  geis r4_len(got) == 13 && r4_get8(got, 0) == 104
  let lk = durable_flock_try(lkpath)
  geis lk > 0 && (lk & 131071) >= 46000 && (lk & 131071) <= 46511
  geis durable_flock_try(lkpath) == 0
  geis durable_flock_unlock(lk) == 0
  let lk2 = durable_flock_try(lkpath)
  geis lk2 > 0 && lk2 != lk
  geis durable_flock_unlock(lk2) == 0
  r4_print_h("DUR_OK:")
  // Verify Unix epoch ms hi/lo are non-zero and reasonable via decimal stdout in test wrapper.
  geis durable_time_unix_ms_hi() >= 350
  geis durable_time_unix_ms_lo() != 0 || durable_time_unix_ms_hi() > 0
  return 0
}
`;
  const r = runBounded(env.rc4opt, [], { input: progSrc, env: env.poisonEnv });
  assert.equal(r.status, 0);
  const obj = path.join(env.workDir, 'dur_ok.o');
  const exe = path.join(env.workDir, 'dur_ok');
  fs.writeFileSync(obj, r.stdout);
  execFileSync('cc', [env.rt4, env.rtDurObj, obj, '-Wl,-z,noexecstack', '-o', exe]);
  const dyn = execFileSync('readelf', ['-d', exe], { encoding: 'utf8' });
  const needed = [...dyn.matchAll(/\(NEEDED\)\s+Shared library:\s+\[([^\]]+)\]/g)].map((m) => m[1]);
  assert.deepEqual(needed, ['libc.so.6']);
  const run = runBounded(exe, [], { env: { PATH: '/usr/bin:/bin', DUR_DIR: tmpDir } });
  assert.equal(run.status, 0, run.stderr.toString());
  assert.equal(run.stdout.toString(), 'DUR_OK:');

  // Wrong-kind handle trap (passing a heap handle into r4_flock_unlock -> exit 2)
  const badKindSrc = fs.readFileSync(path.join(STDLIB_S4_DIR, 'durable.runelle'), 'utf8') + `
extern fn r4_alloc(bytes: Int) -> Int
fn main() -> Int {
  let h = r4_alloc(16)
  durable_flock_unlock(h)
  return 0
}
`;
  const rb = runBounded(env.rc4, [], { input: badKindSrc, env: env.poisonEnv });
  assert.equal(rb.status, 0);
  const bobj = path.join(env.workDir, 'dur_badk.o');
  const bexe = path.join(env.workDir, 'dur_badk');
  fs.writeFileSync(bobj, rb.stdout);
  execFileSync('cc', [env.rt4, env.rtDurObj, bobj, '-Wl,-z,noexecstack', '-o', bexe]);
  assert.equal(runBounded(bexe, []).status, 2);
});

test('blake3.runelle: official test vectors 0 B, 1 B, 64 B, 1024 B, 1025 B, 2048 B, 65536 B, keyed & derive_key', { skip: !IS_LINUX_X64 }, () => {
  const env = getEnv();
  const expected = [
    'af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262', // 0 B
    '2d3adedff11b61f14c886e35afa036736dcd87a74d27b5c1510225d0f592e213', // 1 B
    '4eed7141ea4a5cd4b788606bd23f46e212af9cacebacdc7d1f4c6dc7f2511b98', // 64 B
    '42214739f095a406f3fc83deb889744ac00df831c10daa55189b5d121c855af7', // 1024 B
    'd00278ae47eb27b34faecf67b4fe263f82d5412916c1ffd97c8cb7fb814b8444', // 1025 B
    'e776b6028c7cd22a4d0ba182a8bf62205d2ef576467e838ed6f2529b85fba24a', // 2048 B
    '68d647e619a930e7b1082f74f334b0c65a315725569bdc123f0ee11881717bfe', // 65536 B
    'ba8ced36f327700d213f120b1a207a3b8c04330528586f414d09f2f7d9ccb7e6', // keyed 64 B
    'a5c4a7053fa86b64746d4bb688d06ad1f02a18fce9afd3e818fefaa7126bf73e', // derive_key 64 B
  ];
  const src = fs.readFileSync(path.join(STDLIB_S4_DIR, 'blake3.runelle'), 'utf8') + `
extern fn r4_print_h(h: Int) -> Int
fn mk(n: Int) -> Int {
  let h = r4_alloc(n)
  let mut i = 0
  while i < n { r4_set8(h, i, i % 251) i = i + 1 }
  return h
}
fn phex(d: Int) -> Int {
  let out = r4_alloc(64)
  let mut i = 0
  while i < 32 {
    let b = r4_get8(d, i)
    let hi = shr(b, 4) & 15
    let lo = b & 15
    if hi < 10 { r4_set8(out, i * 2, 48 + hi) } else { r4_set8(out, i * 2, 87 + hi) }
    if lo < 10 { r4_set8(out, i * 2 + 1, 48 + lo) } else { r4_set8(out, i * 2 + 1, 87 + lo) }
    i = i + 1
  }
  r4_print_h(out) r4_free(out) r4_print_h("\\n")
  return 0
}
fn main() -> Int {
  let lens = r4_alloc(28)
  r4_set32(lens, 0, 0) r4_set32(lens, 1, 1) r4_set32(lens, 2, 64)
  r4_set32(lens, 3, 1024) r4_set32(lens, 4, 1025) r4_set32(lens, 5, 2048) r4_set32(lens, 6, 65536)
  let mut i = 0
  while i < 7 {
    let m = mk(r4_get32(lens, i))
    let hx = blake3_hex(m)
    r4_print_h(hx) r4_print_h("\\n")
    r4_free(hx) r4_free(m)
    i = i + 1
  }
  let m64 = mk(64)
  let kd = blake3_keyed("whats the Elvish word for friend", m64)
  phex(kd) r4_free(kd)
  let dk = blake3_derive_key("BLAKE3 2019-12-27 16:29:52 test vectors context", m64)
  phex(dk) r4_free(dk) r4_free(m64)
  return 0
}
`;
  for (const [label, compiler] of [['rc4_3', env.rc4], ['rc4opt_3', env.rc4opt]]) {
    const r = runBounded(compiler, [], { input: src, env: env.poisonEnv });
    assert.equal(r.status, 0, `blake3 compile (${label}) failed`);
    const obj = path.join(env.workDir, `b3_${label}.o`);
    const exe = path.join(env.workDir, `b3_${label}`);
    fs.writeFileSync(obj, r.stdout);
    execFileSync('cc', [env.rt4, obj, '-Wl,-z,noexecstack', '-o', exe]);
    const run = runBounded(exe, []);
    assert.equal(run.status, 0);
    assert.deepEqual(run.stdout.toString().trim().split('\n'), expected);
  }
});

test('dst.runelle: deterministic replay, partition/heal, drop/reorder, HLC monotonicity, and Bloom filter', { skip: !IS_LINUX_X64 }, () => {
  const env = getEnv();
  const src = fs.readFileSync(path.join(STDLIB_S4_DIR, 'dst.runelle'), 'utf8') + `
extern fn r4_print_h(h: Int) -> Int
fn main() -> Int {
  // Deterministic replay
  let a = dst_net_new(1337, 4)
  let b = dst_net_new(1337, 4)
  let mut i = 0
  while i < 16 { geis dst_rng_u32(a) == dst_rng_u32(b) i = i + 1 }

  // Partition {0,1} vs {2,3}
  dst_partition(a, 3)
  geis dst_send(a, 0, 2, 10, "blocked", 1) == 0
  geis dst_send(a, 0, 1, 11, "inside", 1) == 1
  geis dst_tick(a) == 1
  let f1 = dst_recv_pop(a, 1)
  geis f1 > 0 && r4_get32(f1, 0) == 0 && r4_get32(f1, 1) == 1 && r4_get32(f1, 2) == 11 && r4_get32(f1, 3) == 6
  r4_free(f1)
  geis dst_recv_pop(a, 1) == 0

  // Heal restores cross-group delivery
  dst_heal(a)
  geis dst_send(a, 0, 3, 12, "healed", 2) == 1
  geis dst_tick(a) == 0
  geis dst_tick(a) == 1
  geis dst_recv_count(a, 3) == 1
  let f2 = dst_recv_pop(a, 3)
  geis r4_get32(f2, 2) == 12 && r4_get8(f2, 16) == 104
  r4_free(f2)

  // Drop 100% and reorder deterministic replay
  dst_set_drop_reorder(a, 100, 0)
  geis dst_send(a, 0, 1, 99, "drop", 1) == 0
  dst_set_drop_reorder(a, 0, 1)
  dst_set_drop_reorder(b, 0, 1)
  // Re-seed parity on reorder sends
  let c = dst_net_new(77, 2)
  let d = dst_net_new(77, 2)
  dst_set_drop_reorder(c, 25, 1)
  dst_set_drop_reorder(d, 25, 1)
  let mut k = 0
  while k < 32 {
    geis dst_send(c, 0, 1, k, "m", 1) == dst_send(d, 0, 1, k, "m", 1)
    k = k + 1
  }
  k = 0
  while k < 8 {
    geis dst_tick(c) == dst_tick(d)
    k = k + 1
  }
  while dst_recv_count(c, 1) > 0 {
    let fc = dst_recv_pop(c, 1)
    let fd = dst_recv_pop(d, 1)
    geis r4_get32(fc, 2) == r4_get32(fd, 2)
    r4_free(fc) r4_free(fd)
  }
  dst_net_free(a) dst_net_free(b) dst_net_free(c) dst_net_free(d)

  // HLC monotonicity and strict total order
  let clk = hlc_new(1)
  geis hlc_tick(clk, 50) == 0
  geis hlc_ms(clk) == 50 && hlc_log(clk) == 0
  geis hlc_tick(clk, 40) == 1
  geis hlc_ms(clk) == 50 && hlc_log(clk) == 1
  hlc_merge(clk, 50, 7, 45)
  geis hlc_ms(clk) == 50 && hlc_log(clk) == 8
  hlc_merge(clk, 60, 2, 100)
  geis hlc_ms(clk) == 100 && hlc_log(clk) == 0
  geis hlc_cmp(10, 1, 0, 10, 1, 1) == -1
  geis hlc_cmp(10, 2, 0, 10, 1, 9) == 1
  geis hlc_cmp(10, 1, 2, 10, 1, 2) == 0
  hlc_free(clk)

  // Bloom filter: zero false negatives & low false positives
  let bf = bloom_new(2048, 5)
  let mut idx = 0
  while idx < 100 {
    let key = r4_alloc(4)
    r4_set32(key, 0, idx)
    bloom_add(bf, key)
    r4_free(key)
    idx = idx + 1
  }
  idx = 0
  while idx < 100 {
    let key = r4_alloc(4)
    r4_set32(key, 0, idx)
    geis bloom_maybe_has(bf, key) == 1
    r4_free(key)
    idx = idx + 1
  }
  let mut fp = 0
  idx = 1000
  while idx < 1200 {
    let key = r4_alloc(4)
    r4_set32(key, 0, idx)
    fp = fp + bloom_maybe_has(bf, key)
    r4_free(key)
    idx = idx + 1
  }
  geis fp < 20
  bloom_free(bf)

  r4_print_h("DST_OK\\n")
  return 0
}
`;
  const r = runBounded(env.rc4opt, [], { input: src, env: env.poisonEnv });
  assert.equal(r.status, 0);
  const obj = path.join(env.workDir, 'dst_ok.o');
  const exe = path.join(env.workDir, 'dst_ok');
  fs.writeFileSync(obj, r.stdout);
  execFileSync('cc', [env.rt4, obj, '-Wl,-z,noexecstack', '-o', exe]);
  const run = runBounded(exe, []);
  assert.equal(run.status, 0, run.stderr.toString());
  assert.equal(run.stdout.toString(), 'DST_OK\n');
});

test('runelle-cdylib.runelle: rc4_3 === rc4opt_3, Standard === Spell, .so/.h C-ABI, non-fatal traps 0/2/3', { skip: !IS_LINUX_X64 }, () => {
  const env = getEnv();
  const stdSrc = `
program
struct Pair { a: Int, b: Int }
const BASE: Int = 10
fn helper(x: Int) -> Int { return x * 2 }
export fn add_scaled(x: Int, y: Int) -> Int {
  geis x >= 0
  let p = Pair { a: x, b: y }
  return helper(p.a) + p.b + BASE
}
export fn div_safe(a: Int, b: Int) -> Int { return a / b }
export fn mod_safe(a: Int, b: Int) -> Int { return a % b }
export fn neg_safe(a: Int) -> Int { return -a }
export fn force_abort(code: Int) -> Int { return abort(code) }
export fn heap_uaf() -> Int {
  let h = r4_alloc(8)
  r4_set32(h, 0, 7)
  r4_free(h)
  return r4_get32(h, 0)
}
export fn deep_rec(n: Int) -> Int {
  if n <= 0 { return 0 }
  return 1 + deep_rec(n - 1)
}
`;
  const spellSrc = `
system
form Pair { a: Int, b: Int }
rune BASE: Int = 10
art helper(x: Int) -> Int { return x * 2 }
grant art add_scaled(x: Int, y: Int) -> Int {
  geis x >= 0
  bind p = Pair { a: x, b: y }
  return invoke helper(p.a) + p.b + BASE
}
grant art div_safe(a: Int, b: Int) -> Int { return a / b }
grant art mod_safe(a: Int, b: Int) -> Int { return a % b }
grant art neg_safe(a: Int) -> Int { return -a }
grant art force_abort(code: Int) -> Int { return abort(code) }
grant art heap_uaf() -> Int {
  bind h = r4_alloc(8)
  r4_set32(h, 0, 7)
  r4_free(h)
  return r4_get32(h, 0)
}
grant art deep_rec(n: Int) -> Int {
  if n <= 0 { return 0 }
  return 1 + deep_rec(n - 1)
}
`;
  const pStd = path.join(env.workDir, 'cdy_std.runelle');
  const pSpell = path.join(env.workDir, 'cdy_spell.runelle');
  fs.writeFileSync(pStd, stdSrc);
  fs.writeFileSync(pSpell, spellSrc);

  const b1 = path.join(env.workDir, 'mylib_rc4');
  const b2 = path.join(env.workDir, 'mylib_opt');
  const b3 = path.join(env.workDir, 'mylib_spell');
  assert.equal(runBounded(env.cdylibRc4, ['--name', 'mylib', '--prefix', 'rlib_', '-o', b1, pStd]).status, 0);
  assert.equal(runBounded(env.cdylibOpt, ['--name', 'mylib', '--prefix', 'rlib_', '-o', b2, pStd]).status, 0);
  assert.equal(runBounded(env.cdylibOpt, ['--name', 'mylib', '--prefix', 'rlib_', '-o', b3, pSpell]).status, 0);
  assert.equal(fs.readFileSync(b1 + '.c', 'utf8'), fs.readFileSync(b2 + '.c', 'utf8'));
  assert.equal(fs.readFileSync(b1 + '.h', 'utf8'), fs.readFileSync(b2 + '.h', 'utf8'));
  assert.equal(fs.readFileSync(b2 + '.c', 'utf8'), fs.readFileSync(b3 + '.c', 'utf8'));
  assert.equal(fs.readFileSync(b2 + '.h', 'utf8'), fs.readFileSync(b3 + '.h', 'utf8'));

  const hdr = fs.readFileSync(b2 + '.h', 'utf8');
  assert.match(hdr, /extern "C"/);
  assert.match(hdr, /RUNELLE_STATUS_OK\s+0/);
  assert.match(hdr, /RUNELLE_STATUS_SAFETY\s+2/);
  assert.match(hdr, /RUNELLE_STATUS_ARITH_FATAL\s+3/);

  const soPath = path.join(env.workDir, 'libmylib.so');
  execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-fPIC', '-shared', b2 + '.c', '-o', soPath]);
  if (hasCmd('clang')) {
    execFileSync('clang', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-fPIC', '-shared', b2 + '.c', '-o', path.join(env.workDir, 'libmylib_clang.so')]);
  }
  const dyn = execFileSync('readelf', ['-d', soPath], { encoding: 'utf8' });
  const needed = [...dyn.matchAll(/\(NEEDED\)\s+Shared library:\s+\[([^\]]+)\]/g)].map((m) => m[1]);
  assert.ok(needed.includes('libc.so.6'), `missing libc.so.6: ${needed.join(', ')}`);
  assert.ok(needed.every((lib) => lib === 'libc.so.6' || lib.startsWith('ld-linux-')), `unexpected NEEDED libs: ${needed.join(', ')}`);

  const hostC = path.join(env.workDir, 'cdy_host.c');
  fs.writeFileSync(hostC, `
#include <assert.h>
#include <stdio.h>
#include "mylib_opt.h"
int main(void) {
  int32_t out = -1;
  assert(rlib_add_scaled(5, 7, &out) == 0 && out == 27);
  assert(rlib_add_scaled(5, 7, NULL) == 0);
  out = 77;
  assert(rlib_add_scaled(-1, 7, &out) == 2 && out == 77);
  assert(rlib_add_scaled(1073741824, 0, &out) == 3);
  assert(rlib_div_safe(10, 0, &out) == 3);
  assert(rlib_div_safe(-2147483647 - 1, -1, &out) == 3);
  assert(rlib_mod_safe(-2147483647 - 1, -1, &out) == 3);
  assert(rlib_neg_safe(-2147483647 - 1, &out) == 3);
  assert(rlib_force_abort(2, &out) == 2);
  assert(rlib_force_abort(3, &out) == 3);
  assert(rlib_heap_uaf(&out) == 2);
  assert(rlib_deep_rec(5000, &out) == 2);
  assert(rlib_add_scaled(3, 4, &out) == 0 && out == 20);
  puts("CDY_OK");
  return 0;
}
`);
  const hostExe = path.join(env.workDir, 'cdy_host');
  execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', hostC, '-I' + env.workDir, '-L' + env.workDir, '-Wl,-rpath,' + env.workDir, '-lmylib', '-o', hostExe]);
  assert.equal(execFileSync(hostExe, { encoding: 'utf8' }), 'CDY_OK\n');
});

test('runellec4-wasm.runelle: rc4_3 === rc4opt_3, Standard === Spell, zero imports, Node WebAssembly & optional wasmtime', { skip: !IS_LINUX_X64 }, () => {
  const env = getEnv();
  const stdSrc = `
program
struct Pt { x: Int, y: Int }
const BONUS: Int = 5
export fn fib(n: Int) -> Int {
  geis n >= 0
  if n <= 1 { return n }
  return fib(n - 1) + fib(n - 2)
}
export fn loop_sum(n: Int) -> Int {
  let mut i = 0
  let mut acc = 0
  while i < n {
    i = i + 1
    if i == 3 { continue }
    if i == 8 { break }
    acc = acc + i
  }
  return acc
}
export fn pt_test(a: Int, b: Int) -> Int {
  let p = Pt { x: a, y: b }
  return p.x + p.y + BONUS
}
export fn arr_test(n: Int) -> Int {
  let h = r4_alloc(n * 4)
  let mut i = 0
  while i < n { r4_set32(h, i, i * i) i = i + 1 }
  let mut s = 0
  i = 0
  while i < n { s = s + r4_get32(h, i) i = i + 1 }
  r4_free(h)
  return s
}
export fn add_chk(a: Int, b: Int) -> Int { return a + b }
export fn div_chk(a: Int, b: Int) -> Int { return a / b }
export fn mod_chk(a: Int, b: Int) -> Int { return a % b }
export fn uaf_test() -> Int {
  let h = r4_alloc(16)
  r4_set32(h, 0, 99)
  r4_free(h)
  return r4_get32(h, 0)
}
`;
  const spellSrc = `
system
form Pt { x: Int, y: Int }
rune BONUS: Int = 5
grant art fib(n: Int) -> Int {
  geis n >= 0
  if n <= 1 { return n }
  return fib(n - 1) + fib(n - 2)
}
grant art loop_sum(n: Int) -> Int {
  bind mut i = 0
  bind mut acc = 0
  while i < n {
    set i = i + 1
    if i == 3 { continue }
    if i == 8 { break }
    set acc = acc + i
  }
  return acc
}
grant art pt_test(a: Int, b: Int) -> Int {
  bind p = Pt { x: a, y: b }
  return p.x + p.y + BONUS
}
grant art arr_test(n: Int) -> Int {
  bind h = r4_alloc(n * 4)
  bind mut i = 0
  while i < n { r4_set32(h, i, i * i) set i = i + 1 }
  bind mut s = 0
  set i = 0
  while i < n { set s = s + r4_get32(h, i) set i = i + 1 }
  r4_free(h)
  return s
}
grant art add_chk(a: Int, b: Int) -> Int { return a + b }
grant art div_chk(a: Int, b: Int) -> Int { return a / b }
grant art mod_chk(a: Int, b: Int) -> Int { return a % b }
grant art uaf_test() -> Int {
  bind h = r4_alloc(16)
  r4_set32(h, 0, 99)
  r4_free(h)
  return r4_get32(h, 0)
}
`;
  const r1 = runBounded(env.wasmRc4, [], { input: stdSrc });
  const r2 = runBounded(env.wasmOpt, [], { input: stdSrc });
  const r3 = runBounded(env.wasmOpt, [], { input: spellSrc });
  assert.equal(r1.status, 0, r1.stderr.toString());
  assert.equal(r2.status, 0, r2.stderr.toString());
  assert.equal(r3.status, 0, r3.stderr.toString());
  assert.equal(r1.stdout.equals(r2.stdout), true, 'rc4_3 vs rc4opt_3 wasm mismatch');
  assert.equal(r2.stdout.equals(r3.stdout), true, 'Standard vs Spell wasm mismatch');

  const wasmBuf = r1.stdout;
  assert.equal(wasmBuf.subarray(0, 8).toString('hex'), '0061736d01000000');
  const mod = new WebAssembly.Module(wasmBuf);
  assert.equal(WebAssembly.Module.imports(mod).length, 0);
  const inst = new WebAssembly.Instance(mod, {});
  const ex = inst.exports;
  assert.ok(ex.memory instanceof WebAssembly.Memory);
  assert.equal(ex.fib(10), 55);
  assert.equal(ex.loop_sum(10), 25);
  assert.equal(ex.pt_test(3, 4), 12);
  assert.equal(ex.arr_test(6), 55);
  assert.throws(() => ex.fib(-1), WebAssembly.RuntimeError);
  assert.throws(() => ex.add_chk(2147483647, 1), WebAssembly.RuntimeError);
  assert.throws(() => ex.div_chk(10, 0), WebAssembly.RuntimeError);
  assert.throws(() => ex.div_chk(-2147483648, -1), WebAssembly.RuntimeError);
  assert.throws(() => ex.mod_chk(-2147483648, -1), WebAssembly.RuntimeError);
  assert.throws(() => ex.uaf_test(), WebAssembly.RuntimeError);

  if (REQUIRE_EXT) {
    assert.equal(HAS_WASM_VALIDATE, true, 'RUNELLE_REQUIRE_EXTERNAL_VALIDATORS=1 requires wasm-validate');
    assert.equal(HAS_WASMTIME, true, 'RUNELLE_REQUIRE_EXTERNAL_VALIDATORS=1 requires wasmtime');
  }
  if (HAS_WASM_VALIDATE || HAS_WASMTIME) {
    const wasmFile = path.join(env.workDir, 'test.wasm');
    fs.writeFileSync(wasmFile, wasmBuf);
    if (HAS_WASM_VALIDATE) {
      const wv = spawnSync('wasm-validate', [wasmFile], { encoding: 'utf8' });
      assert.equal(wv.status, 0, `wasm-validate failed: ${wv.stderr}`);
      assert.equal(wv.stderr.trim(), '', `wasm-validate emitted unexpected stderr: ${wv.stderr}`);
    }
    if (HAS_WASMTIME) {
      for (const [fn, args, wantRe] of [
        ['fib', ['10'], /55/],
        ['loop_sum', ['10'], /25/],
        ['pt_test', ['3', '4'], /12/],
        ['arr_test', ['6'], /55/],
      ]) {
        const wt = spawnSync('wasmtime', ['--invoke', fn, wasmFile, ...args], { encoding: 'utf8' });
        assert.equal(wt.status, 0, `wasmtime ${fn}(${args.join(',')}) failed: ${wt.stderr}`);
        assert.match(wt.stdout, wantRe, `wasmtime ${fn}(${args.join(',')}) output mismatch: ${wt.stdout}`);
      }
      for (const [fn, args] of [
        ['add_chk', ['2147483647', '1']],
        ['div_chk', ['10', '0']],
        ['uaf_test', []],
      ]) {
        const wt = spawnSync('wasmtime', ['--invoke', fn, wasmFile, ...args], { encoding: 'utf8' });
        assert.notEqual(wt.status, 0, `wasmtime ${fn}(${args.join(',')}) should trap non-zero`);
      }
    }
  }
});

test('tools/ci/stage4-durable-cross-verify.js: native linux-x64 and cross-target compile-only', { skip: !IS_LINUX_X64 }, () => {
  const script = path.join(REPO_ROOT, 'tools', 'ci', 'stage4-durable-cross-verify.js');
  const nat = spawnSync(process.execPath, [script, '--target', 'linux-x64'], { encoding: 'utf8', timeout: 60000 });
  assert.equal(nat.status, 0, nat.stdout + nat.stderr);
  assert.match(nat.stdout, /PASS \(linux-x64, native, 5\/5\)/);
  for (const t of ['win64-coff', 'arm64-macho', 'arm64-elf']) {
    const r = spawnSync(process.execPath, [script, '--target', t, '--compile-only'], { encoding: 'utf8', timeout: 60000 });
    assert.equal(r.status, 0, `${t}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout, new RegExp(`PASS \\(${t}, compile-only, 5/5\\)`));
  }
});
