'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap/linux/x64/stage4');
const STDLIB4_DIR = path.join(REPO_ROOT, 'stdlib/stage4');
const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools/ci/stage4-cross-verify.js'));

const BIN_DIR = process.env.RUNELLE_BIN_DIR || path.join(os.homedir(), '.local/runelle/bin');
const NATIVE_SKIP = process.platform !== 'linux' || process.arch !== 'x64';

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    timeout: 30000,
    maxBuffer: 16 * 1024 * 1024,
    ...opts,
  });
  return {
    status: res.status,
    stdout: res.stdout ? res.stdout.toString('utf8') : '',
    stderr: res.stderr ? res.stderr.toString('utf8') : '',
    error: res.error,
  };
}

function lspFrame(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body]);
}

function parseLspFrames(raw) {
  const out = [];
  let pos = 0;
  while (pos < raw.length) {
    const hdrEnd = raw.indexOf('\r\n\r\n', pos);
    if (hdrEnd < 0) break;
    const hdr = raw.slice(pos, hdrEnd).toString('ascii');
    const m = /Content-Length:\s*(\d+)/i.exec(hdr);
    if (!m) break;
    const len = parseInt(m[1], 10);
    const start = hdrEnd + 4;
    if (start + len > raw.length) break;
    out.push(JSON.parse(raw.slice(start, start + len).toString('utf8')));
    pos = start + len;
  }
  return out;
}

function buildToolchain(tmpDir) {
  const cc = process.env.RUNELLE_CC || 'cc';
  let binDir = BIN_DIR;
  let rc4Opt = path.join(binDir, 'rc4opt_3');
  let rt4Obj = path.join(binDir, 'runtime-stage4.o');
  let rt4CliObj = path.join(binDir, 'runtime-stage4-cli.o');

  if (!fs.existsSync(rt4Obj)) {
    rt4Obj = path.join(tmpDir, 'runtime-stage4.o');
    const r = run(cc, ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', path.join(STAGE4_DIR, 'runtime-stage4.c'), '-o', rt4Obj]);
    assert.equal(r.status, 0, r.stderr);
  }
  if (!fs.existsSync(rt4CliObj)) {
    rt4CliObj = path.join(tmpDir, 'runtime-stage4-cli.o');
    const r = run(cc, ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', path.join(STAGE4_DIR, 'runtime-stage4-cli.c'), '-o', rt4CliObj]);
    assert.equal(r.status, 0, r.stderr);
  }
  if (!fs.existsSync(rc4Opt)) {
    const boot = bootstrapStage4Compilers(path.join(tmpDir, 's4-boot'), ['linux-x64']);
    const optSrc = fs.readFileSync(path.join(STAGE4_DIR, 'runellec4-opt.runelle'));
    const optObj = path.join(tmpDir, 'rc4opt_3.o');
    rc4Opt = path.join(tmpDir, 'rc4opt_3');
    const comp = spawnSync(boot['linux-x64'], [], { input: optSrc, maxBuffer: 32 * 1024 * 1024, timeout: 60000 });
    assert.equal(comp.status, 0, (comp.stderr || '').toString('utf8'));
    fs.writeFileSync(optObj, comp.stdout);
    const link = run(cc, ['-Wl,-z,noexecstack', rt4Obj, optObj, '-o', rc4Opt]);
    assert.equal(link.status, 0, link.stderr);
    binDir = tmpDir;
  }

  const scalarObj = path.join(tmpDir, 'runtime-stage4-scalar.o');
  const sys64Obj = path.join(tmpDir, 'runtime-stage4-sys64.o');
  let r = run(cc, ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', path.join(STAGE4_DIR, 'runtime-stage4-scalar.c'), '-o', scalarObj]);
  assert.equal(r.status, 0, r.stderr);
  r = run(cc, ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', path.join(STAGE4_DIR, 'runtime-stage4-sys64.c'), '-o', sys64Obj]);
  assert.equal(r.status, 0, r.stderr);

  const compileStage4 = (srcPath, extraObjs, outBin, libs = []) => {
    let inputBuf;
    if (libs.length > 0) {
      inputBuf = Buffer.concat([
        ...libs.map((l) => Buffer.concat([fs.readFileSync(path.join(STDLIB4_DIR, `${l}.runelle`)), Buffer.from('\n')])),
        fs.readFileSync(srcPath),
      ]);
    } else {
      inputBuf = fs.readFileSync(srcPath);
    }
    const objPath = `${outBin}.o`;
    const comp = spawnSync(rc4Opt, [], { input: inputBuf, maxBuffer: 32 * 1024 * 1024, timeout: 60000 });
    assert.equal(comp.status, 0, (comp.stderr || '').toString('utf8'));
    fs.writeFileSync(objPath, comp.stdout);
    const link = run(cc, ['-Wl,-z,noexecstack', rt4Obj, ...extraObjs, objPath, '-o', outBin, '-lm']);
    assert.equal(link.status, 0, link.stderr);
    return outBin;
  };

  const frontBin = compileStage4(path.join(STAGE4_DIR, 'runellec4-front.runelle'), [], path.join(tmpDir, 'runellec4-front'));
  const lspBin = compileStage4(
    path.join(STAGE4_DIR, 'runelle-lsp.runelle'),
    [],
    path.join(tmpDir, 'runelle-lsp'),
    ['mem', 'vec', 'str', 'hashmap', 'io', 'buf', 'path', 'json_dom']
  );
  const cliBin = compileStage4(
    path.join(STAGE4_DIR, 'runelle-cli.runelle'),
    [rt4CliObj],
    path.join(tmpDir, 'runelle-cli'),
    ['mem', 'vec', 'str', 'hashmap', 'io', 'buf', 'path', 'hash']
  );
  return { cc, binDir, rc4Opt, rt4Obj, rt4CliObj, scalarObj, sys64Obj, frontBin, lspBin, cliBin };
}

function compileAndRunFront(tc, tmpDir, name, source, opts = {}) {
  const srcPath = opts.filePath || path.join(tmpDir, `${name}.runelle`);
  if (!opts.filePath) fs.writeFileSync(srcPath, source);
  const libs = opts.libs || [];
  const frontArgs = opts.useStdin ? [] : [srcPath];
  const lowered = spawnSync(tc.frontBin, frontArgs, {
    input: opts.useStdin ? source : undefined,
    timeout: 30000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (opts.expectFrontFail) {
    assert.notEqual(lowered.status, 0, `${name}: expected front-end failure`);
    return { status: lowered.status, stderr: lowered.stderr.toString('utf8'), stdout: lowered.stdout.toString('utf8') };
  }
  assert.equal(lowered.status, 0, `${name} front-end failed:\n${lowered.stderr.toString('utf8')}`);
  const combined = Buffer.concat([
    ...libs.map((l) => Buffer.concat([fs.readFileSync(path.join(STDLIB4_DIR, `${l}.runelle`)), Buffer.from('\n')])),
    lowered.stdout,
  ]);
  const s4Path = path.join(tmpDir, `${name}.s4.runelle`);
  fs.writeFileSync(s4Path, combined);
  const objPath = path.join(tmpDir, `${name}.o`);
  const binPath = path.join(tmpDir, `${name}.bin`);
  const comp = spawnSync(tc.rc4Opt, [], { input: combined, maxBuffer: 16 * 1024 * 1024, timeout: 30000 });
  if (opts.expectCompileFail) {
    assert.notEqual(comp.status, 0, `${name}: expected rc4opt_3 failure\n--- lowered ---\n${lowered.stdout.toString('utf8')}`);
    return { status: comp.status, stderr: comp.stderr.toString('utf8'), lowered: lowered.stdout.toString('utf8') };
  }
  assert.equal(comp.status, 0, `${name} rc4opt_3 failed:\n${comp.stderr.toString('utf8')}\n--- lowered ---\n${lowered.stdout.toString('utf8')}`);
  fs.writeFileSync(objPath, comp.stdout);
  const extra = opts.withScalar ? [tc.sys64Obj, tc.scalarObj] : [];
  const link = run(tc.cc, ['-Wl,-z,noexecstack', tc.rt4Obj, ...extra, objPath, '-o', binPath, '-lm']);
  assert.equal(link.status, 0, `${name} link failed:\n${link.stderr}`);
  const execRes = run(binPath, []);
  assert.equal(execRes.status, opts.expectExit ?? 0, `${name} exit=${execRes.status} stderr=${execRes.stderr}`);
  return { ...execRes, lowered: lowered.stdout.toString('utf8') };
}

test('Stage-4 Spell & Standard ergonomics, distinct Fate features, LSP, and CLI', { skip: NATIVE_SKIP }, async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-erg-'));
  let tc;
  try {
    tc = buildToolchain(tmpDir);

    await t.test('1. for & trace loops (.., ..=, continue, INT_MAX inclusive, Vec & VecOf<T>)', () => {
      const src = `
system
extern art r4_print_h(h: Int) -> Int
extern art r4_write(b: Int) -> Int

art main() -> Int {
  bind mut s1 = 0
  for i in 0..5 {
    if i == 2 { continue }
    s1 = s1 + i
  }
  bind mut s2 = 0
  trace j in 1..=4 {
    s2 = s2 + j
  }
  bind mut s3 = 0
  trace hi in 2147483647..=2147483647 {
    s3 = s3 + 1
  }
  bind v = vec_new()
  vec_push(v, 10)
  vec_push(v, 20)
  vec_push(v, 30)
  bind mut s4 = 0
  trace x in v {
    s4 = s4 + x
  }
  bind mut vo = vec_new()
  vec_push(vo, 3)
  vec_push(vo, 4)
  bind mut s5 = 0
  for y in vo {
    s5 = s5 + y
  }
  r4_print_h(aria"s1={s1},s2={s2},s3={s3},s4={s4},s5={s5}")
  r4_write(10)
  return 0
}
`;
      const res = compileAndRunFront(tc, tmpDir, 'loops', src, { libs: ['mem', 'vec'] });
      assert.equal(res.stdout, 's1=8,s2=10,s3=1,s4=60,s5=7\n');
    });

    await t.test('2. trait/impl/impl T for Type & sigil/attune/attune Type with T (positive + negative)', () => {
      const src = `
program
extern fn r4_print_h(h: Int) -> Int
extern fn r4_write(b: Int) -> Int

trait Scorer {
  fn score(self, bonus: Int) -> Int
}
struct Item { base: Int }
impl Item {
  fn new(b: Int) -> Self { return Item { base: b } }
  fn doubled(self) -> Int { return self.base * 2 }
}
impl Scorer for Item {
  fn score(self, bonus: Int) -> Int { return self.doubled() + bonus }
}

sigil Tag {
  art tag(self) -> Int
}
form Relic { v: Int }
attune Relic with Tag {
  art tag(self) -> Int { return self.v + 100 }
}

attune Int {
  art inc(self) -> Int { return self + 1 }
}

fn main() -> Int {
  let it = Item::new(7)
  let r = generate Relic { v: 23 }
  let n = 41
  r4_print_h(f"sc={it.score(5)},tag={r.tag()},inc={n.inc()}")
  r4_write(10)
  return 0
}
`;
      const res = compileAndRunFront(tc, tmpDir, 'traits_ok', src);
      assert.equal(res.stdout, 'sc=19,tag=123,inc=42\n');

      // Missing trait method
      const miss = compileAndRunFront(tc, tmpDir, 'traits_miss', `
program
trait T {
  fn a(self) -> Int
  fn b(self) -> Int
}
struct S { x: Int }
impl T for S {
  fn a(self) -> Int { return self.x }
}
fn main() -> Int { return 0 }
`, { expectFrontFail: true });
      assert.match(miss.stderr, /missing/i);

      // Arity mismatch
      const arity = compileAndRunFront(tc, tmpDir, 'traits_arity', `
system
sigil T {
  art a(self, x: Int) -> Int
}
form S { v: Int }
attune S with T {
  art a(self) -> Int { return self.v }
}
art main() -> Int { return 0 }
`, { expectFrontFail: true });
      assert.match(arity.stderr, /arity|param|count|argument/i);
    });

    await t.test('3. f"..." & aria"..." interpolation, {{}} escapes, raw plain "...", and verse"..." rejected', () => {
      const src = `
system
extern art r4_print_h(h: Int) -> Int
extern art r4_write(b: Int) -> Int

art main() -> Int {
  bind name = "Runelle"
  bind a = 3
  bind b = 4
  bind ok = true
  bind raw = "Hello {name}"
  bind f_val: f64 = 3 into f64 / 2 into f64
  bind u_val: u64 = 42 into u64
  r4_print_h(aria"aria:{name}:{a + b}:{ok}:{{esc}}:{f_val}:{u_val}|")
  r4_print_h(f"f:{a * b}|")
  r4_print_h(raw)
  r4_write(10)
  return 0
}
`;
      const res = compileAndRunFront(tc, tmpDir, 'interp_ok', src, { withScalar: true });
      assert.equal(res.stdout, 'aria:Runelle:7:true:{esc}:1.5:42|f:12|Hello {name}\n');

      // Verify verse"..." is NOT accepted as an interpolated string
      const vFail = compileAndRunFront(tc, tmpDir, 'interp_verse_fail', `
system
extern art r4_print_h(h: Int) -> Int
art main() -> Int {
  r4_print_h(verse"nope")
  return 0
}
`, { expectCompileFail: true });
      assert.ok(!vFail.lowered.includes('__r4_interp_cat'), 'verse must not lower to interpolation');
    });

    await t.test('4. import/access dot-paths, quoted relative paths with alias, dedup, and cycle detection', () => {
      const impDir = path.join(tmpDir, 'imp');
      fs.mkdirSync(path.join(impDir, 'math'), { recursive: true });
      fs.writeFileSync(path.join(impDir, 'util.runelle'), `
domain util
art helper(x: Int) -> Int { return x + 10 }
`);
      fs.writeFileSync(path.join(impDir, 'math/vec.runelle'), `
module vec
struct Vec2 { x: Int, y: Int }
fn dot(a: Vec2, b: Vec2) -> Int { return a.x * b.x + a.y * b.y }
`);
      const mainImp = path.join(impDir, 'main.runelle');
      fs.writeFileSync(mainImp, `
system
extern art r4_print_h(h: Int) -> Int
extern art r4_write(b: Int) -> Int
access "./util.runelle" as u
access "./util.runelle"
import math.vec::{dot, Vec2}

art main() -> Int {
  bind v1 = Vec2 { x: 2, y: 3 }
  bind v2 = Vec2 { x: 4, y: 5 }
  bind d = dot(v1, v2)
  r4_print_h(aria"h={helper(5)},d={d}")
  r4_write(10)
  return 0
}
`);
      const res = compileAndRunFront(tc, tmpDir, 'imports_ok', '', { filePath: mainImp });
      assert.equal(res.stdout, 'h=15,d=23\n');

      // Direct cycle detection
      const cycDir = path.join(tmpDir, 'cyc');
      fs.mkdirSync(cycDir, { recursive: true });
      const ca = path.join(cycDir, 'a.runelle');
      const cb = path.join(cycDir, 'b.runelle');
      fs.writeFileSync(ca, `system\naccess "./b.runelle"\nart main() -> Int { return 0 }\n`);
      fs.writeFileSync(cb, `system\naccess "./a.runelle"\nart f() -> Int { return 1 }\n`);
      const cyc = compileAndRunFront(tc, tmpDir, 'imports_cyc', '', { filePath: ca, expectFrontFail: true });
      assert.match(cyc.stderr, /cycl/i);
    });

    await t.test('5. Projection (..base / project Type from base / project base), zero-collision, and errors', () => {
      const src = `
system
extern art r4_alloc(bytes: Int) -> Int
extern art r4_get32(h: Int, idx: Int) -> Int
extern art r4_set32(h: Int, idx: Int, v: Int) -> Int
extern art r4_print_h(h: Int) -> Int
extern art r4_write(b: Int) -> Int

form Blade { power: Int, years: Int, edge: Int }

art make_blade(cnt: Int) -> Blade {
  r4_set32(cnt, 0, r4_get32(cnt, 0) + 1)
  return generate Blade { power: 5, years: 1, edge: 9 }
}

art main() -> Int {
  bind project = 7
  bind cnt = r4_alloc(4)
  r4_set32(cnt, 0, 0)
  bind base = make_blade(cnt)
  bind p1 = project Blade from make_blade(cnt) { years: 10 }
  bind p2 = project base { edge: 99 }
  bind p3 = Blade { power: 12, ..base }
  r4_print_h(aria"p={project},calls={r4_get32(cnt, 0)},p1={p1.power}:{p1.years}:{p1.edge},p2={p2.power}:{p2.edge},p3={p3.power}:{p3.years}")
  r4_write(10)
  return 0
}
`;
      const res = compileAndRunFront(tc, tmpDir, 'proj_ok', src);
      assert.equal(res.stdout, 'p=7,calls=2,p1=5:10:9,p2=5:99,p3=12:1\n');

      // Unknown field in projection
      compileAndRunFront(tc, tmpDir, 'proj_bad_field', `
system
form Blade { power: Int }
art main() -> Int {
  bind b = generate Blade { power: 5 }
  bind c = project Blade from b { nope: 1 }
  return c.power
}
`, { expectFrontFail: true });
    });

    await t.test('6. Explicit scalar conversion (as / into), cast |...| Spell closures, and zero-collision', () => {
      const src = `
system
extern art r4_print_h(h: Int) -> Int
extern art r4_write(b: Int) -> Int

art cast_fn(x: Int) -> Int { return x + 2 }

art main() -> Int {
  bind into = 5
  bind lift = cast |x: Int| -> f64 { x into f64 }
  bind a = 7
  bind b = 2
  bind q1: f64 = a into f64 / b into f64
  bind q2: f64 = (a + 1) as f64 / 4 as f64
  bind q3: f64 = lift(9) / 2 into f64
  bind back: Int = q1 into i32
  bind f32v: f32 = 3 into f32
  bind f64_from_f32: f64 = f32v into f64
  bind u: u64 = into into u64
  bind bl: Bool = 1 into bool
  r4_print_h(aria"q1={q1},q2={q2},q3={q3},back={back},f={f64_from_f32},u={u},bl={bl},c={cast_fn(into)}")
  r4_write(10)
  return 0
}
`;
      const res = compileAndRunFront(tc, tmpDir, 'into_cast_ok', src, { withScalar: true });
      assert.equal(res.stdout, 'q1=3.5,q2=2,q3=4.5,back=3,f=3,u=5,bl=true,c=7\n');

      // Verify `fn cast(...)` works with zero collision
      const fnCast = compileAndRunFront(tc, tmpDir, 'fn_cast_ok', `
program
fn cast(x: Int) -> Int { return x * 3 }
fn main() -> Int { return cast(14) - 42 }
`);
      assert.equal(fnCast.status, 0);

      // Verify `x cast f64` is NOT accepted as infix scalar conversion
      const cFail = compileAndRunFront(tc, tmpDir, 'cast_infix_fail', `
system
art main() -> Int {
  bind x = 3
  bind y: f64 = x cast f64
  return 0
}
`, { expectCompileFail: true, withScalar: true });
      assert.ok(!cFail.lowered.includes('r4_f64_from_i32'), 'cast must not lower to scalar conversion');

      // Unsupported String as f64
      compileAndRunFront(tc, tmpDir, 'cast_str_fail', `
program
fn main() -> Int {
  let s = "abc"
  let y: f64 = s as f64
  return 0
}
`, { expectFrontFail: true, withScalar: true });
    });

    await t.test('6b. Full 64-bit u64 <-> f64 / f32 conversions & edge clamping', () => {
      const src = `
system
extern art r4_print_h(h: Int) -> Int
extern art r4_write(b: Int) -> Int

art main() -> Int {
  // f64 <-> u64 full 64-bit range
  bind f_5b: f64 = 5000000000u64 into f64
  bind u_5b: u64 = 5000000000.0 into u64
  geis f_5b == 5000000000.0
  geis u_5b == 5000000000u64
  bind f_max: f64 = 18446744073709551615u64 into f64
  bind u_max_back: u64 = f_max into u64
  geis f_max == 18446744073709551616.0
  geis u_max_back == 18446744073709551615u64
  bind u_neg: u64 = (-5.0) into u64
  bind u_nan: u64 = (0.0 / 0.0) into u64
  geis u_neg == 0u64
  geis u_nan == 0u64

  // f32 <-> u64 full 64-bit range
  bind f32_5b: f32 = 5000000000u64 into f32
  bind u_from_f32_5b: u64 = f32_5b into u64
  geis u_from_f32_5b > 4999000000u64 && u_from_f32_5b < 5001000000u64
  bind f32_max: f32 = 18446744073709551615u64 into f32
  bind u_from_f32_max: u64 = f32_max into u64
  geis u_from_f32_max == 18446744073709551615u64
  bind u_f32_neg: u64 = (-5.0f32) into u64
  bind u_f32_nan: u64 = (0.0f32 / 0.0f32) into u64
  geis u_f32_neg == 0u64
  geis u_f32_nan == 0u64

  r4_print_h(aria"u5b={u_5b},fmax={f_max},umax={u_max_back},neg={u_neg},nan={u_nan},f32max={u_from_f32_max},f32neg={u_f32_neg},f32nan={u_f32_nan}")
  r4_write(10)
  return 0
}
`;
      const res = compileAndRunFront(tc, tmpDir, 'u64_float64_32', src, { withScalar: true });
      assert.equal(
        res.stdout,
        'u5b=5000000000,fmax=1.8446744073709552e+19,umax=18446744073709551615,neg=0,nan=0,f32max=18446744073709551615,f32neg=0,f32nan=0\n'
      );

      // Verify scalar64.runelle wrapper symbols compile cleanly alongside into casts (zero duplicate externs)
      const wrapSrc = `
program
extern fn r4_print_h(h: Int) -> Int
extern fn r4_write(b: Int) -> Int
fn main() -> Int {
  let u: u64 = 5000000000u64
  let fh = f64_from_u64(u)
  let ub = f64_to_u64(fh)
  geis ub == 5000000000u64
  let fb = f32_from_u64(18446744073709551615u64)
  let ufb = f32_to_u64(fb)
  geis ufb == 18446744073709551615u64
  let _cast_back: u64 = (fh as f64) as u64
  r4_print_h("SCALAR64_WRAP_OK")
  r4_write(10)
  return 0
}
`;
      const wrapRes = compileAndRunFront(tc, tmpDir, 'u64_float_wrap', wrapSrc, { libs: ['scalar64'], withScalar: true });
      assert.equal(wrapRes.stdout, 'SCALAR64_WRAP_OK\n');
    });

    await t.test('7. sealed/seal encapsulation across module/domain boundaries + element/aspect parity', () => {
      const sealDir = path.join(tmpDir, 'seal');
      fs.mkdirSync(sealDir, { recursive: true });
      fs.writeFileSync(path.join(sealDir, 'vault.runelle'), `
domain vault
seal form Token { v: Int }
seal sigil Key { art id(self) -> Int }
attune Token {
  art mint(v: Int) -> Self { return generate Token { v: v } }
}
attune Token with Key {
  art id(self) -> Int { return self.v }
}
aspect ModeA { On, Off }
element ModeB { Fast, Slow }
`);
      const okMain = path.join(sealDir, 'ok.runelle');
      fs.writeFileSync(okMain, `
system
extern art r4_print_h(h: Int) -> Int
extern art r4_write(b: Int) -> Int
access "./vault.runelle"
art main() -> Int {
  bind seal = 9
  bind sealed = 1
  bind t = Token::mint(seal + sealed)
  r4_print_h(aria"tok={t.id()}")
  r4_write(10)
  return 0
}
`);
      const okRes = compileAndRunFront(tc, tmpDir, 'seal_ok', '', { filePath: okMain });
      assert.equal(okRes.stdout, 'tok=10\n');

      // Cross-module construct sealed struct fails
      const badCtor = path.join(sealDir, 'bad_ctor.runelle');
      fs.writeFileSync(badCtor, `
domain attacker
access "./vault.runelle"
art main() -> Int {
  bind t = generate Token { v: 1 }
  return t.v
}
`);
      const bc = compileAndRunFront(tc, tmpDir, 'seal_bad_ctor', '', { filePath: badCtor, expectFrontFail: true });
      assert.match(bc.stderr, /sealed/i);

      // Cross-module projection of sealed struct fails
      const badProj = path.join(sealDir, 'bad_proj.runelle');
      fs.writeFileSync(badProj, `
domain attacker
access "./vault.runelle"
art main() -> Int {
  bind t = Token::mint(1)
  bind t2 = project Token from t { v: 2 }
  return t2.v
}
`);
      const bp = compileAndRunFront(tc, tmpDir, 'seal_bad_proj', '', { filePath: badProj, expectFrontFail: true });
      assert.match(bp.stderr, /sealed/i);

      // Cross-module impl sealed trait fails
      const badImpl = path.join(sealDir, 'bad_impl.runelle');
      fs.writeFileSync(badImpl, `
domain attacker
access "./vault.runelle"
form Fake { v: Int }
attune Fake with Key {
  art id(self) -> Int { return self.v }
}
art main() -> Int { return 0 }
`);
      const bi = compileAndRunFront(tc, tmpDir, 'seal_bad_impl', '', { filePath: badImpl, expectFrontFail: true });
      assert.match(bi.stderr, /sealed/i);
    });

    await t.test('8. Side-by-side examples from docs/SPELL_THAUMATURGY.md compile & match output', () => {
      const doc = fs.readFileSync(path.join(REPO_ROOT, 'docs/SPELL_THAUMATURGY.md'), 'utf8');
      const blocks = [...doc.matchAll(/```runelle\n([\s\S]*?)```/g)].map((m) => m[1]);
      assert.ok(blocks.length >= 2, 'expected at least 2 runelle code blocks in SPELL_THAUMATURGY.md');
      const spellRes = compileAndRunFront(tc, tmpDir, 'doc_spell', blocks[0], { withScalar: true });
      const stdRes = compileAndRunFront(tc, tmpDir, 'doc_std', blocks[1], { withScalar: true });
      assert.equal(spellRes.stdout, stdRes.stdout);
      assert.equal(spellRes.stdout, 'rank=15, sum=6, ratio=10.5 {ok}\n');
    });

    await t.test('9. Native runelle-lsp completions, hover, documentSymbol, and diagnostics', () => {
      const uri = `file://${path.join(tmpDir, 'lsp_sample.runelle')}`;
      const sample = [
        'system',
        'seal form Blade { power: Int, years: Int }',
        'seal sigil Relic { art rank(self) -> Int }',
        'attune Blade with Relic {',
        '  art rank(self) -> Int { return self.power + self.years }',
        '}',
        'art main() -> Int {',
        '  bind b = generate Blade { power: 5, years: 1 }',
        '  bind p = project Blade from b { years: 10 }',
        '  bind f = cast |x: Int| -> f64 { x into f64 }',
        '  trace i in 0..3 { bind s = aria"i={i} {{ok}}" }',
        '  return 0',
        '}',
        '',
      ].join('\n');
      const input = Buffer.concat([
        lspFrame({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { rootUri: `file://${tmpDir}`, capabilities: {} } }),
        lspFrame({ jsonrpc: '2.0', method: 'initialized', params: {} }),
        lspFrame({ jsonrpc: '2.0', method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'runelle', version: 1, text: sample } } }),
        lspFrame({ jsonrpc: '2.0', id: 2, method: 'textDocument/completion', params: { textDocument: { uri }, position: { line: 11, character: 2 } } }),
        lspFrame({ jsonrpc: '2.0', id: 3, method: 'textDocument/hover', params: { textDocument: { uri }, position: { line: 9, character: 14 } } }), // cast
        lspFrame({ jsonrpc: '2.0', id: 4, method: 'textDocument/hover', params: { textDocument: { uri }, position: { line: 9, character: 39 } } }), // into
        lspFrame({ jsonrpc: '2.0', id: 5, method: 'textDocument/documentSymbol', params: { textDocument: { uri } } }),
        lspFrame({ jsonrpc: '2.0', id: 6, method: 'shutdown', params: null }),
        lspFrame({ jsonrpc: '2.0', method: 'exit', params: null }),
      ]);
      const res = spawnSync(tc.lspBin, [], { input, maxBuffer: 16 * 1024 * 1024, timeout: 15000 });
      assert.equal(res.status, 0, res.stderr.toString('utf8'));
      const msgs = parseLspFrames(res.stdout);
      const diags = msgs.find((m) => m.method === 'textDocument/publishDiagnostics');
      assert.ok(diags, 'expected publishDiagnostics');
      assert.equal(diags.params.diagnostics.length, 0, `unexpected diagnostics: ${JSON.stringify(diags.params.diagnostics)}`);

      const comp = msgs.find((m) => m.id === 2);
      const labels = new Set(comp.result.items.map((x) => x.label));
      for (const kw of ['trace', 'sigil', 'attune', 'with', 'aria', 'project', 'from', 'cast', 'into', 'seal', 'sealed', 'for', 'in', 'trait', 'impl', 'as']) {
        assert.ok(labels.has(kw), `missing completion keyword: ${kw}`);
      }
      assert.ok(!labels.has('verse'), 'verse must not be in completions');
      assert.ok(!labels.has('crest'), 'crest must not be in completions');

      const hoverCast = msgs.find((m) => m.id === 3);
      assert.match(hoverCast.result.contents.value, /Closure/i);
      const hoverInto = msgs.find((m) => m.id === 4);
      assert.match(hoverInto.result.contents.value, /as.*into/i);

      const syms = msgs.find((m) => m.id === 5).result;
      assert.ok(syms.some((s) => s.name === 'Relic' && s.kind === 11), 'expected Relic interface symbol');
      assert.ok(syms.some((s) => s.name.includes('attune Blade with Relic') && s.kind === 11), 'expected attune interface symbol');
    });

    await t.test('10. Native runelle-cli fmt, check, doc, and idempotent bidirectional migrate', () => {
      const env = { ...process.env, RUNELLE_BIN_DIR: tc.binDir };
      const fmtFile = path.join(tmpDir, 'fmt_test.runelle');
      fs.writeFileSync(fmtFile, 'system\nart main() -> Int {\nbind s = aria"x={Foo::bar(1..=3)} {{ok}}"\nreturn 0\n}\n');
      assert.equal(run(tc.cliBin, ['fmt', fmtFile], { env }).status, 0);
      assert.equal(run(tc.cliBin, ['fmt', fmtFile, '--check'], { env }).status, 0);
      const fmtOut = fs.readFileSync(fmtFile, 'utf8');
      assert.ok(fmtOut.includes('  bind s = aria"x={Foo::bar(1..=3)} {{ok}}"'));

      // check: valid, missing trait method, import cycle, bad interp
      assert.equal(run(tc.cliBin, ['check', fmtFile], { env }).status, 0);
      const badTrait = path.join(tmpDir, 'bad_trait.runelle');
      fs.writeFileSync(badTrait, 'system\nsigil S {\n  art m(self, x: Int) -> Int\n}\nform F { v: Int }\nattune F with S {\n  art m(self) -> Int { return self.v }\n}\n');
      assert.equal(run(tc.cliBin, ['check', badTrait], { env }).status, 2);

      const cycA = path.join(tmpDir, 'cli_cyc_a.runelle');
      const cycB = path.join(tmpDir, 'cli_cyc_b.runelle');
      fs.writeFileSync(cycA, 'system\naccess "./cli_cyc_b.runelle"\n');
      fs.writeFileSync(cycB, 'system\naccess "./cli_cyc_a.runelle"\n');
      const cycRes = run(tc.cliBin, ['check', cycA], { env });
      assert.equal(cycRes.status, 2);
      assert.match(cycRes.stderr, /circular import/i);

      const badInterp = path.join(tmpDir, 'bad_interp.runelle');
      fs.writeFileSync(badInterp, 'system\nart main() -> Int {\n  bind s = aria"oops }"\n  return 0\n}\n');
      assert.equal(run(tc.cliBin, ['check', badInterp], { env }).status, 2);

      // doc emits trait/sigil/impl/attune/sealed/seal
      const docFile = path.join(tmpDir, 'doc_test.runelle');
      fs.writeFileSync(docFile, 'system\nseal form Blade { p: Int }\nseal sigil Relic { art r(self) -> Int }\nattune Blade with Relic {\n  art r(self) -> Int { return self.p }\n}\n');
      const docRes = run(tc.cliBin, ['doc', docFile], { env });
      assert.equal(docRes.status, 0);
      assert.match(docRes.stdout, /seal form Blade/);
      assert.match(docRes.stdout, /seal sigil Relic/);
      assert.match(docRes.stdout, /attune Blade with Relic/);

      // migrate strict 1-to-1 idempotent round-trip (Standard -> Spell -> Standard)
      const stdOrig = [
        'program',
        'module forge',
        'import "./util.runelle" as util',
        '// fn for impl sealed as stays untouched in comment',
        'const BASE: Int = 5',
        'sealed struct Blade { power: Int, years: Int }',
        'enum Mode { On, Off }',
        'sealed trait Relic { fn rank(self) -> Int }',
        'impl Relic for Blade {',
        '  fn rank(self) -> Int { return self.power + self.years }',
        '}',
        'impl Blade {',
        '  fn forge(p: Int) -> Blade { return Blade { power: p, years: 1 } }',
        '}',
        'fn main() -> Int {',
        '  let into = 5',
        '  let b = Blade::forge(BASE)',
        '  let c = Blade { years: 10, ..b }',
        '  let lift = cast |x: Int| -> f64 { x as f64 }',
        '  let mut s = 0',
        '  for i in 0..3 { s = s + i }',
        '  let msg = f"val={s as f64} {{raw}}"',
        '  let raw = "for impl sealed as f\\"x\\""',
        '  return into',
        '}',
        '',
      ].join('\n');
      const migFile = path.join(tmpDir, 'mig.runelle');
      fs.writeFileSync(migFile, stdOrig);
      assert.equal(run(tc.cliBin, ['migrate', migFile, '--write', '--to-spell'], { env }).status, 0);
      const spellOut = fs.readFileSync(migFile, 'utf8');
      assert.match(spellOut, /^system$/m);
      assert.match(spellOut, /^domain forge$/m);
      assert.match(spellOut, /^access "\.\/util\.runelle" as util$/m);
      assert.match(spellOut, /^rune BASE: Int = 5$/m);
      assert.match(spellOut, /^seal form Blade/m);
      assert.match(spellOut, /^aspect Mode/m);
      assert.match(spellOut, /^seal sigil Relic/m);
      assert.match(spellOut, /^attune Blade with Relic \{/m);
      assert.match(spellOut, /^attune Blade \{/m);
      assert.match(spellOut, /bind c = project Blade from b \{ years: 10 \}/);
      assert.match(spellOut, /bind lift = cast \|x: Int\| -> f64 \{ x into f64 \}/);
      assert.match(spellOut, /trace i in 0\.\.3/);
      assert.match(spellOut, /aria"val=\{s into f64\} \{\{raw\}\}"/);
      assert.match(spellOut, /bind into = 5/);
      assert.match(spellOut, /\/\/ fn for impl sealed as stays untouched in comment/);
      assert.match(spellOut, /"for impl sealed as f\\"x\\""/);
      assert.equal(run(tc.cliBin, ['migrate', migFile, '--check', '--to-spell'], { env }).status, 0, 'to-spell must be idempotent');

      assert.equal(run(tc.cliBin, ['migrate', migFile, '--write', '--to-standard'], { env }).status, 0);
      const stdRound = fs.readFileSync(migFile, 'utf8');
      assert.equal(stdRound, stdOrig);
      assert.equal(run(tc.cliBin, ['migrate', migFile, '--check', '--to-standard'], { env }).status, 0, 'to-standard must be idempotent');
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('tmLanguage.json is valid JSON and excludes verse/crest', () => {
  const raw = fs.readFileSync(path.join(REPO_ROOT, 'editors/vscode/syntaxes/runelle.tmLanguage.json'), 'utf8');
  const g = JSON.parse(raw);
  assert.ok(g.repository['interpolated-strings']);
  assert.doesNotMatch(raw, /\b(verse|crest)\b/);
  for (const tok of ['aria', 'trace', 'sigil', 'attune', 'with', 'access', 'project', 'from', 'cast', 'into', 'seal', 'sealed']) {
    assert.ok(raw.includes(tok), `grammar missing ${tok}`);
  }
});
