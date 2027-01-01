'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const STDLIB_S6_DIR = path.join(REPO_ROOT, 'stdlib', 'stage6');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STAGE6_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage6');
const RT4_SRC = path.join(STAGE4_DIR, 'runtime-stage4.c');
const RC4_OPT_SRC = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const RT6_VHEAP_SRC = path.join(STAGE6_DIR, 'runtime-stage6-vheap.c');
const RC6_SSA_SRC = path.join(STAGE6_DIR, 'runellec6-ssa.runelle');
const RC6_SELFHOST_SRC = path.join(STAGE6_DIR, 'runellec6-selfhost.runelle');

const SHARED_RC6 = '/tmp/rc6_shared/rc6_3';
const SHARED_RT6_OBJ = '/tmp/rc6_shared/runtime-stage6-vheap.o';
const TEST_BASE_DIR = '/tmp/test_s6_obs_jwt';

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

function runRc6(compiler, args) {
  return spawnSync(compiler, args, { env: CLEAN_ENV, maxBuffer: 32 * 1024 * 1024, timeout: 60000 });
}

function mustRunRc6(compiler, args) {
  const res = runRc6(compiler, args);
  assert.equal(
    res.status,
    0,
    `${path.basename(compiler)} ${args.join(' ')} failed (${res.status}): ${res.stderr ? res.stderr.toString() : ''}`
  );
  return res;
}

function ensureToolchain(tmp) {
  if (fs.existsSync(SHARED_RC6) && fs.existsSync(SHARED_RT6_OBJ)) {
    return { rc6: SHARED_RC6, rt6Obj: SHARED_RT6_OBJ };
  }
  const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));
  const rt4Obj = path.join(tmp, 'runtime-stage4.o');
  const rt6Obj = path.join(tmp, 'runtime-stage6-vheap.o');
  execFileSync('gcc', ['-std=c11', '-O2', '-c', RT4_SRC, '-o', rt4Obj], { env: CLEAN_ENV, timeout: 30000 });
  execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT6_VHEAP_SRC, '-o', rt6Obj], {
    env: CLEAN_ENV,
    timeout: 30000,
  });

  const boot = bootstrapStage4Compilers(path.join(tmp, 'boot'), ['linux-x64']);
  const rc4 = boot['linux-x64'];
  const c4 = (c, src, out) => {
    const r = spawnSync(c, [], { input: src, env: CLEAN_ENV, maxBuffer: 64 * 1024 * 1024, timeout: 60000 });
    assert.equal(r.status, 0);
    fs.writeFileSync(out, r.stdout);
  };
  const rc4optSrc = fs.readFileSync(RC4_OPT_SRC);
  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? rc4 : path.join(tmp, `rc4opt_${i - 1}`);
    c4(prev, rc4optSrc, path.join(tmp, `rc4opt_${i}.o`));
    execFileSync('gcc', ['-no-pie', path.join(tmp, `rc4opt_${i}.o`), rt4Obj, '-o', path.join(tmp, `rc4opt_${i}`)], {
      env: CLEAN_ENV,
      timeout: 30000,
    });
  }
  c4(path.join(tmp, 'rc4opt_3'), fs.readFileSync(RC6_SSA_SRC), path.join(tmp, 's0.o'));
  const s0 = path.join(tmp, 's0');
  execFileSync('gcc', ['-no-pie', path.join(tmp, 's0.o'), rt4Obj, '-o', s0], { env: CLEAN_ENV, timeout: 30000 });

  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? s0 : path.join(tmp, `rc6_${i - 1}`);
    const o = path.join(tmp, `rc6_${i}.o`);
    mustRunRc6(prev, [RC6_SELFHOST_SRC, '-o', o]);
    execFileSync('gcc', ['-no-pie', o, rt6Obj, '-o', path.join(tmp, `rc6_${i}`)], { env: CLEAN_ENV, timeout: 30000 });
  }
  return { rc6: path.join(tmp, 'rc6_3'), rt6Obj };
}

function assertCleanElfExe(exePath) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} missing GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  const needed = [...dyn.matchAll(/\(NEEDED\)\s+Shared library:\s+\[([^\]]+)\]/g)].map((m) => m[1]);
  assert.deepEqual(needed, ['libc.so.6'], `${exePath} must only link libc.so.6, got: ${JSON.stringify(needed)}`);
  const nmOut = execFileSync('nm', [exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.doesNotMatch(nmOut, /\br4_/, `${exePath} must not reference any Stage-4 r4_* symbols`);
}

function compileAndRun(rc6, rt6Obj, tmp, name, src, extraObjs = [], extraFlags = []) {
  const sp = path.join(tmp, `${name}.runelle`);
  const op = path.join(tmp, `${name}.o`);
  const ep = path.join(tmp, name);
  fs.writeFileSync(sp, src);
  mustRunRc6(rc6, [sp, ...extraFlags, '-o', op]);
  execFileSync('gcc', ['-no-pie', '-Wl,-z,noexecstack', op, ...extraObjs, rt6Obj, '-o', ep], { env: CLEAN_ENV, timeout: 30000 });
  assertCleanElfExe(ep);
  const r = spawnSync(ep, [], { env: CLEAN_ENV, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 20000 });
  return { res: r, objPath: op, exePath: ep };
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

test('Runelle Stage-6 Observability & JWT Auth Stdlib: s6_log, s6_metrics & s6_jwt', { skip: SKIP, timeout: 240000 }, async (t) => {
  fs.mkdirSync(TEST_BASE_DIR, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(TEST_BASE_DIR, 'run-'));
  try {
    const { rc6, rt6Obj } = ensureToolchain(tmp);

    const mods = ['log', 'metrics', 'jwt'];
    const built = {};

    await t.test('1. Compile all 3 stdlib/stage6 modules (--lib --emit-rmi) across 4 OS targets with bit-identical ARM64 .text & zero r4_*', () => {
      for (const m of mods) {
        const srcPath = path.join(STDLIB_S6_DIR, `${m}.runelle`);
        assert.ok(fs.existsSync(srcPath), `missing ${srcPath}`);
        const objPath = path.join(tmp, `s6_${m}.o`);
        const rmiPath = path.join(tmp, `s6_${m}.rmi`);
        mustRunRc6(rc6, [srcPath, '--lib', '--emit-rmi', rmiPath, '-o', objPath]);

        const rmi = fs.readFileSync(rmiPath, 'utf8');
        assert.match(rmi, /^RMI1$/m, `missing RMI1 header for ${m}`);
        assert.match(rmi, /^HASH [0-9a-f]{16}$/m, `missing RMI HASH for ${m}`);
        assert.match(rmi, new RegExp(`^MODULE s6_${m}$`, 'm'), `unexpected RMI module name for ${m}:\n${rmi}`);

        const nmOut = execFileSync('nm', [objPath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
        assert.doesNotMatch(nmOut, /\br4_/, `s6_${m}.o must not reference any Stage-4 r4_* symbols`);

        const x64Buf = fs.readFileSync(objPath);
        assert.equal(x64Buf.readUInt32BE(0), 0x7f454c46, `s6_${m}.o invalid ELF magic`);
        assert.equal(x64Buf.readUInt16LE(18), 62, `s6_${m}.o expected EM_X86_64`);

        const winObj = path.join(tmp, `s6_${m}.obj`);
        const a64Elf = path.join(tmp, `s6_${m}.arm64.o`);
        const a64Macho = path.join(tmp, `s6_${m}.macho.o`);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'win64-coff', '-o', winObj]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'arm64-elf', '-o', a64Elf]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'arm64-macho', '-o', a64Macho]);

        const winBuf = fs.readFileSync(winObj);
        assert.equal(winBuf.readUInt16LE(0), 0x8664, `s6_${m}.obj expected IMAGE_FILE_MACHINE_AMD64`);
        const a64ElfBuf = fs.readFileSync(a64Elf);
        assert.equal(a64ElfBuf.readUInt32BE(0), 0x7f454c46, `s6_${m}.arm64.o invalid ELF magic`);
        assert.equal(a64ElfBuf.readUInt16LE(18), 183, `s6_${m}.arm64.o expected EM_AARCH64`);
        const a64MachoBuf = fs.readFileSync(a64Macho);
        assert.equal(a64MachoBuf.readUInt32LE(0), 0xfeedfacf, `s6_${m}.macho.o invalid MH_MAGIC_64`);

        const elfText = extractTextSection('arm64-elf', a64ElfBuf);
        const machoText = extractTextSection('arm64-macho', a64MachoBuf);
        assert.ok(elfText.length > 0 && (elfText.length % 4) === 0, `s6_${m}: invalid AArch64 .text size ${elfText.length}`);
        assert.ok(elfText.equals(machoText), `s6_${m}: arm64-elf vs arm64-macho .text mismatch`);

        built[m] = { srcPath, objPath, rmiPath, rmi, arm64TextBytes: elfText.length };
      }
      assert.match(built.log.rmi, /^SERVICE LogSink 1 write_record:\d+:2:i64:Handle->i64$/m);
    });

    await t.test('2. s6_log: JSON & logfmt formatting, TRACE..ERROR filtering, provide/channel LogSink injection & exit-2 guard', () => {
      // 2a: Standard Runelle consumer with custom capturing sink, nested provide override, JSON + logfmt escaping
      const stdSrc = `program
import s6_log

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_root_set(h: Handle) -> i64
extern fn r6_sget(idx: u64) -> i64
extern fn r6_sput(idx: u64, v: i64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn sink_count_and_print(level: i64, line: Handle) -> i64 {
  r6_sput(0u64, r6_sget(0u64) + 1i64)
  r6_sput(1u64, r6_sget(1u64) + level)
  r6_print_str(line)
  return 0i64
}

fn main() -> i64 {
  let state: Handle = r6_alloc(16u64)
  r6_root_set(state)
  r6_sput(0u64, 0i64)
  r6_sput(1u64, 0i64)

  // Level parsing (case-insensitive)
  let s_tr: Handle = "TRACE"
  let s_db: Handle = "debug"
  let s_in: Handle = "Info"
  let s_wn: Handle = "WARNING"
  let s_er: Handle = "error"
  let s_no: Handle = "fatal"
  r6_print_i64(log_level_parse(s_tr))
  r6_print_i64(log_level_parse(s_db))
  r6_print_i64(log_level_parse(s_in))
  r6_print_i64(log_level_parse(s_wn))
  r6_print_i64(log_level_parse(s_er))
  r6_print_i64(log_level_parse(s_no))
  r6_free(s_tr)
  r6_free(s_db)
  r6_free(s_in)
  r6_free(s_wn)
  r6_free(s_er)
  r6_free(s_no)

  // Pure record formatting with escapes (quote, backslash, newline, tab, control byte 0x07 & 0x1b)
  let ctrl_v: Handle = r6_alloc(4u64)
  r6_set8(ctrl_v, 0u64, 65i64)
  r6_set8(ctrl_v, 1u64, 7i64)
  r6_set8(ctrl_v, 2u64, 27i64)
  r6_set8(ctrl_v, 3u64, 90i64)

  let m0: Handle = "hello \\"world\\"\\nline2"
  let rec0: Handle = log_record_new(log_level_warn(), 1700000001i64, m0)
  let k_ctrl: Handle = "ctrl"
  let k_code: Handle = "code"
  let k_ok: Handle = "ok"
  let k_empty: Handle = "empty"
  let v_empty: Handle = ""
  log_field_str(rec0, k_ctrl, ctrl_v)
  log_field_i64(rec0, k_code, -42i64)
  log_field_bool(rec0, k_ok, 1i64)
  log_field_str(rec0, k_empty, v_empty)

  let j0: Handle = log_format_json(rec0)
  let lf0: Handle = log_format_logfmt(rec0)
  r6_print_str(j0)
  r6_print_str(lf0)
  r6_free(j0)
  r6_free(lf0)
  log_record_free(rec0)
  r6_free(ctrl_v)
  r6_free(m0)
  r6_free(k_ctrl)
  r6_free(k_code)
  r6_free(k_ok)
  r6_free(k_empty)
  r6_free(v_empty)

  // Stateful logger with min_level=INFO, JSON format, persistent context fields
  let lg: Handle = logger_new(log_level_info(), log_fmt_json())
  let ck1: Handle = "svc"
  let cv1: Handle = "auth-gw"
  let ck2: Handle = "pid"
  logger_with_str(lg, ck1, cv1)
  logger_with_i64(lg, ck2, 1024i64)
  r6_free(ck1)
  r6_free(cv1)
  r6_free(ck2)

  provide LogSink { write_record: sink_count_and_print } {
    // TRACE & DEBUG should be filtered out (dropped=2, sink NOT called)
    let m_tr: Handle = "trace noise"
    let m_db: Handle = "debug noise"
    let m_in: Handle = "listening"
    let m_er: Handle = "disk full"
    logger_log(lg, log_level_trace(), 100i64, m_tr)
    logger_log(lg, log_level_debug(), 101i64, m_db)

    let r_in: Handle = log_record_new(log_level_info(), 102i64, m_in)
    let kp: Handle = "port"
    let kt: Handle = "tls"
    log_field_i64(r_in, kp, 8443i64)
    log_field_bool(r_in, kt, 1i64)
    logger_emit(lg, r_in)
    log_record_free(r_in)

    // Nested override with log_sink_noop should NOT increment outer counter
    provide LogSink { write_record: log_sink_noop } {
      logger_log(lg, log_level_warn(), 103i64, m_er)
    }

    // Switch to logfmt and emit ERROR back on outer sink
    logger_set_format(lg, log_fmt_logfmt())
    let r_er: Handle = log_record_new(log_level_error(), 104i64, m_er)
    let kr: Handle = "retry"
    log_field_bool(r_er, kr, 0i64)
    logger_emit(lg, r_er)
    log_record_free(r_er)

    r6_free(kp)
    r6_free(kt)
    r6_free(kr)
    r6_free(m_tr)
    r6_free(m_db)
    r6_free(m_in)
    r6_free(m_er)
  }

  r6_print_i64(logger_emitted_count(lg))
  r6_print_i64(logger_dropped_count(lg))
  r6_print_i64(r6_sget(0u64))
  r6_print_i64(r6_sget(1u64))

  logger_free(lg)
  r6_free(state)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_log_std', stdSrc, [built.log.objPath], ['--import-rmi', built.log.rmiPath]);
      assert.equal(res.status, 0, `test_log_std failed (${res.status}): ${res.stderr}`);
      const lines = res.stdout.trim().split('\n');
      assert.deepEqual(lines.slice(0, 6), ['0', '1', '2', '3', '4', '-1']);

      const parsed0 = JSON.parse(lines[6]);
      assert.deepEqual(parsed0, {
        ts: 1700000001,
        level: 'WARN',
        msg: 'hello "world"\nline2',
        ctrl: 'A\x07\x1bZ',
        code: -42,
        ok: true,
        empty: '',
      });
      assert.equal(
        lines[7],
        'ts=1700000001 level=WARN msg="hello \\"world\\"\\nline2" ctrl="A\\u0007\\u001bZ" code=-42 ok=true empty=""'
      );

      const parsedInfo = JSON.parse(lines[8]);
      assert.deepEqual(parsedInfo, {
        ts: 102,
        level: 'INFO',
        msg: 'listening',
        svc: 'auth-gw',
        pid: 1024,
        port: 8443,
        tls: true,
      });
      assert.equal(lines[9], 'ts=104 level=ERROR msg="disk full" svc=auth-gw pid=1024 retry=false');
      // emitted=3 (INFO + noop WARN + ERROR), dropped=2 (TRACE + DEBUG), outer sink calls=2, level sum=2+4=6
      assert.deepEqual(lines.slice(10), ['3', '2', '2', '6', '0']);

      // 2b: Spell syntax consumer using `spell`, `channel LogSink`, `art`, `bind`, `ward`
      const spellSrc = `spell
import s6_log

extern fn r6_free(h: Handle) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

art spell_sink(level: i64, line: Handle) -> i64 {
  ward level >= 0i64
  r6_print_str(line)
  return 0i64
}

art main() -> i64 {
  bind lg: Handle = logger_new(log_level_debug(), log_fmt_json())
  bind k: Handle = "realm"
  bind v: Handle = "spell"
  logger_with_str(lg, k, v)
  r6_free(k)
  r6_free(v)

  channel LogSink { write_record: spell_sink } {
    bind m: Handle = "channel ready"
    logger_log(lg, log_level_info(), 777i64, m)
    r6_free(m)
  }

  logger_free(lg)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res: spellRes } = compileAndRun(rc6, rt6Obj, tmp, 'test_log_spell', spellSrc, [built.log.objPath], ['--import-rmi', built.log.rmiPath]);
      assert.equal(spellRes.status, 0, `test_log_spell failed (${spellRes.status}): ${spellRes.stderr}`);
      const spellLines = spellRes.stdout.trim().split('\n');
      assert.deepEqual(JSON.parse(spellLines[0]), { ts: 777, level: 'INFO', msg: 'channel ready', realm: 'spell' });
      assert.equal(spellLines[1], '0');

      // 2c: Negative capability guard — emitting without `provide`/`channel LogSink` MUST trap with exit 2
      const trapSrc = `program
import s6_log
extern fn r6_free(h: Handle) -> i64
fn main() -> i64 {
  let lg: Handle = logger_new(log_level_info(), log_fmt_json())
  let m: Handle = "unhandled"
  logger_log(lg, log_level_error(), 1i64, m)
  r6_free(m)
  logger_free(lg)
  return 0i64
}
`;
      const { res: trapRes } = compileAndRun(rc6, rt6Obj, tmp, 'test_log_trap', trapSrc, [built.log.objPath], ['--import-rmi', built.log.rmiPath]);
      assert.equal(trapRes.status, 2, `unhandled LogSink emit must trap with exit 2, got ${trapRes.status}`);
    });

    await t.test('3. s6_metrics: Counter/Gauge/Histogram, cumulative buckets, labels, negative/NaN rejection & Prometheus exposition', () => {
      const src = `program
import s6_metrics

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_setf64(h: Handle, idx: u64, v: f64) -> i64
extern fn r6_bits_to_f64(bits: u64) -> f64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  let reg: Handle = metrics_registry_new()

  // 1) Monotonic Counter with labels + negative/NaN rejection
  let cn: Handle = "http_requests_total"
  let ch: Handle = "Total HTTP\\nrequests \\\\ served"
  let cl: Handle = "method=\\"POST\\",status=\\"200\\""
  let cid: i64 = metrics_counter_new(reg, cn, ch)
  metrics_set_labels(reg, cid, cl)
  r6_free(cn)
  r6_free(ch)
  r6_free(cl)

  let ok1: i64 = metrics_counter_inc(reg, cid, 40.0)
  let ok2: i64 = metrics_counter_inc(reg, cid, 2.5)
  let bad_neg: i64 = metrics_counter_inc(reg, cid, -1.0)
  let nan_v: f64 = r6_bits_to_f64(0x7FF8000000000000u64)
  let bad_nan: i64 = metrics_counter_inc(reg, cid, nan_v)

  // 2) Bidirectional Gauge
  let gn: Handle = "active_connections"
  let gh: Handle = "Current active connections"
  let gid: i64 = metrics_gauge_new(reg, gn, gh)
  r6_free(gn)
  r6_free(gh)
  metrics_gauge_set(reg, gid, 10.0)
  metrics_gauge_add(reg, gid, -13.25)

  // 3) Custom-bucket Histogram + non-ascending bound rejection
  let bad_b: Handle = r6_alloc(16u64)
  r6_setf64(bad_b, 0u64, 0.5)
  r6_setf64(bad_b, 1u64, 0.5)
  let hn_bad: Handle = "bad_hist"
  let hh_bad: Handle = "bad"
  let bad_hid: i64 = metrics_histogram_new(reg, hn_bad, hh_bad, bad_b, 2i64)
  r6_free(bad_b)
  r6_free(hn_bad)
  r6_free(hh_bad)

  let bounds: Handle = r6_alloc(24u64)
  r6_setf64(bounds, 0u64, 0.05)
  r6_setf64(bounds, 1u64, 0.1)
  r6_setf64(bounds, 2u64, 0.5)
  let hn: Handle = "http_latency_seconds"
  let hh: Handle = "Request latency in seconds"
  let hl: Handle = "route=\\"/api\\""
  let hid: i64 = metrics_histogram_new(reg, hn, hh, bounds, 3i64)
  metrics_set_labels(reg, hid, hl)
  r6_free(bounds)
  r6_free(hn)
  r6_free(hh)
  r6_free(hl)

  // Observe 4 values: 0.02 (<=0.05), 0.1 (exact boundary <=0.1), 0.305 (<=0.5), 1.0 (+Inf only) -> sum = 1.425
  metrics_histogram_observe(reg, hid, 0.02)
  metrics_histogram_observe(reg, hid, 0.1)
  metrics_histogram_observe(reg, hid, 0.305)
  metrics_histogram_observe(reg, hid, 1.0)

  // Also test default histogram helper (11 standard latency buckets)
  let dhn: Handle = "default_rpc_seconds"
  let dhh: Handle = "Default buckets"
  let dhid: i64 = metrics_histogram_default(reg, dhn, dhh)
  r6_free(dhn)
  r6_free(dhh)
  metrics_histogram_observe(reg, dhid, 0.004)
  let dh_b0: i64 = metrics_histogram_bucket(reg, dhid, 0i64)
  let dh_inf: i64 = metrics_histogram_bucket(reg, dhid, 11i64)

  // Print scalar checks
  r6_print_i64(metrics_registry_count(reg))
  r6_print_i64(ok1)
  r6_print_i64(ok2)
  r6_print_i64(bad_neg)
  r6_print_i64(bad_nan)
  r6_print_i64(bad_hid)
  r6_print_i64(metrics_histogram_count(reg, hid))
  r6_print_i64(metrics_histogram_bucket(reg, hid, 0i64))
  r6_print_i64(metrics_histogram_bucket(reg, hid, 1i64))
  r6_print_i64(metrics_histogram_bucket(reg, hid, 2i64))
  r6_print_i64(metrics_histogram_bucket(reg, hid, 3i64))
  r6_print_i64(dh_b0)
  r6_print_i64(dh_inf)

  let prom: Handle = metrics_render_prometheus(reg)
  let sep: Handle = "---PROM---"
  r6_print_str(sep)
  r6_print_str(prom)
  r6_free(sep)
  r6_free(prom)

  metrics_registry_free(reg)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_metrics', src, [built.metrics.objPath], ['--import-rmi', built.metrics.rmiPath]);
      assert.equal(res.status, 0, `test_metrics failed (${res.status}): ${res.stderr}`);
      const [headPart, promPart] = res.stdout.split('---PROM---\n');
      assert.deepEqual(headPart.trim().split('\n'), [
        '4',  // registry count
        '0',  // ok1
        '0',  // ok2
        '-1', // bad_neg
        '-1', // bad_nan
        '-1', // bad_hid (non-ascending)
        '4',  // hist count
        '1',  // le=0.05
        '2',  // le=0.1
        '3',  // le=0.5
        '4',  // +Inf
        '1',  // default hist le=0.005
        '1',  // default hist +Inf
      ]);
      const promLines = promPart.trimEnd().split('\n');
      const liveHandlesLine = promLines.pop();
      assert.equal(liveHandlesLine, '0', 'r6_vheap_live_handles() must be 0');
      const promText = promLines.join('\n');
      assert.ok(promText.includes('# HELP http_requests_total Total HTTP\\nrequests \\\\ served\n# TYPE http_requests_total counter\nhttp_requests_total{method="POST",status="200"} 42.5'));
      assert.ok(promText.includes('# HELP active_connections Current active connections\n# TYPE active_connections gauge\nactive_connections -3.25'));
      assert.ok(promText.includes(
        '# HELP http_latency_seconds Request latency in seconds\n' +
        '# TYPE http_latency_seconds histogram\n' +
        'http_latency_seconds_bucket{route="/api",le="0.05"} 1\n' +
        'http_latency_seconds_bucket{route="/api",le="0.1"} 2\n' +
        'http_latency_seconds_bucket{route="/api",le="0.5"} 3\n' +
        'http_latency_seconds_bucket{route="/api",le="+Inf"} 4\n' +
        'http_latency_seconds_sum{route="/api"} 1.425\n' +
        'http_latency_seconds_count{route="/api"} 4'
      ));
      assert.ok(promText.includes('default_rpc_seconds_bucket{le="0.005"} 1'));
      assert.ok(promText.includes('default_rpc_seconds_bucket{le="+Inf"} 1'));
      assert.ok(promText.includes('default_rpc_seconds_sum 0.004'));
      assert.ok(promText.includes('default_rpc_seconds_count 1'));
    });

    await t.test('4. s6_jwt: RFC 7515 A.1 vector, Node crypto cross-check, base64url, ct_eq, alg=none block & exp/nbf checks', () => {
      const shortSecret = 'runelle-stage6-hs256-secret-key!';
      const longSecret = 'L'.repeat(80) + '-over-64-byte-hmac-key-path-verification';
      const payload1 = '{"sub":"agent-42","role":"admin","nested":{"exp":1,"sub":"decoy"},"nbf":1700000050,"exp":1700000100}';
      const expectedHdrB64 = Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url');
      const expectedPayB64 = Buffer.from(payload1).toString('base64url');
      const expectedTokShort = `${expectedHdrB64}.${expectedPayB64}.${crypto.createHmac('sha256', shortSecret).update(`${expectedHdrB64}.${expectedPayB64}`).digest('base64url')}`;
      const expectedTokLong = `${expectedHdrB64}.${expectedPayB64}.${crypto.createHmac('sha256', longSecret).update(`${expectedHdrB64}.${expectedPayB64}`).digest('base64url')}`;

      // Construct forged alg=none token with real HMAC signature to prove strict alg pinning rejects it BEFORE sig accept
      const noneHdrB64 = Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url');
      const forgedNoneSig = crypto.createHmac('sha256', shortSecret).update(`${noneHdrB64}.${expectedPayB64}`).digest('base64url');
      const forgedNoneTok = `${noneHdrB64}.${expectedPayB64}.${forgedNoneSig}`;

      const hs512HdrB64 = Buffer.from('{"alg":"HS512","typ":"JWT"}').toString('base64url');
      const hs512Tok = `${hs512HdrB64}.${expectedPayB64}.${forgedNoneSig}`;

      const src = `program
import s6_jwt

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_get8(h: Handle, idx: u64) -> i64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  // 1) Base64URL edge cases: binary bytes producing '-' and '_', no '=' padding, reject invalid
  let raw3: Handle = r6_alloc(3u64)
  r6_set8(raw3, 0u64, 0xFBi64)
  r6_set8(raw3, 1u64, 0xFFi64)
  r6_set8(raw3, 2u64, 0xFEi64)
  let b64_3: Handle = jwt_b64url_encode(raw3)
  let dec_3: Handle = jwt_b64url_decode(b64_3)
  r6_print_str(b64_3)
  r6_print_i64(jwt_ct_eq(raw3, dec_3))
  r6_free(raw3)
  r6_free(b64_3)
  r6_free(dec_3)

  let bad_pad: Handle = "YWJj="
  let bad_std: Handle = "ab+c"
  let bad_len: Handle = "abcde"
  let bad_bits: Handle = "AB" // rem=2, v1='B'=1 has low 4 bits non-zero
  r6_print_u64(u64(jwt_b64url_decode(bad_pad)))
  r6_print_u64(u64(jwt_b64url_decode(bad_std)))
  r6_print_u64(u64(jwt_b64url_decode(bad_len)))
  r6_print_u64(u64(jwt_b64url_decode(bad_bits)))
  r6_free(bad_pad)
  r6_free(bad_std)
  r6_free(bad_len)
  r6_free(bad_bits)

  // 2) Constant-time comparison checks
  let ca: Handle = "abcdef01"
  let cb: Handle = "abcdef01"
  let cc: Handle = "abcdef02"
  let cd: Handle = "abcdef0"
  r6_print_i64(jwt_ct_eq(ca, cb))
  r6_print_i64(jwt_ct_eq(ca, cc))
  r6_print_i64(jwt_ct_eq(ca, cd))
  r6_free(ca)
  r6_free(cb)
  r6_free(cc)
  r6_free(cd)

  // 3) Official RFC 7515 Appendix A.1 HS256 vector
  let rfc_kb64: Handle = "AyM1SysPpbyDfgZld3umj1qzKObwVMkoqQ-EstJQLr_T-1qS0gZH75aKtMN3Yj0iPS4hcgUuTwjAzZr1Z9CAow"
  let rfc_key: Handle = jwt_b64url_decode(rfc_kb64)
  let rfc_hdr: Handle = "{\\"typ\\":\\"JWT\\",\\r\\n \\"alg\\":\\"HS256\\"}"
  let rfc_pay: Handle = "{\\"iss\\":\\"joe\\",\\r\\n \\"exp\\":1300819380,\\r\\n \\"http://example.com/is_root\\":true}"
  let rfc_tok: Handle = jwt_sign_hs256_custom_header(rfc_hdr, rfc_pay, rfc_key)
  r6_print_str(rfc_tok)
  // Verify before exp (1300819379 -> OK=0) and at exact exp (1300819380 -> EXPIRED=4)
  r6_print_i64(jwt_verify_hs256(rfc_tok, rfc_key, 1300819379i64))
  r6_print_i64(jwt_verify_hs256(rfc_tok, rfc_key, 1300819380i64))
  r6_free(rfc_kb64)
  r6_free(rfc_key)
  r6_free(rfc_hdr)
  r6_free(rfc_pay)
  r6_free(rfc_tok)

  // 4) Sign & verify with short secret and >64-byte secret (cross-checked against Node crypto)
  let sec_short: Handle = ${JSON.stringify(shortSecret)}
  let sec_long: Handle = ${JSON.stringify(longSecret)}
  let sec_wrong: Handle = "wrong-secret-key"
  let pay1: Handle = ${JSON.stringify(payload1)}

  let tok_s: Handle = jwt_sign_hs256(pay1, sec_short)
  let tok_l: Handle = jwt_sign_hs256(pay1, sec_long)
  r6_print_str(tok_s)
  r6_print_str(tok_l)

  // Temporal boundaries: nbf=1700000050, exp=1700000100
  r6_print_i64(jwt_verify_hs256(tok_s, sec_short, 1700000049i64)) // 5 (NOT_BEFORE)
  r6_print_i64(jwt_verify_hs256(tok_s, sec_short, 1700000050i64)) // 0 (OK)
  r6_print_i64(jwt_verify_hs256(tok_s, sec_short, 1700000099i64)) // 0 (OK)
  r6_print_i64(jwt_verify_hs256(tok_s, sec_short, 1700000100i64)) // 4 (EXPIRED)
  r6_print_i64(jwt_verify_hs256(tok_l, sec_long, 1700000075i64))  // 0 (OK)

  // Wrong secret -> 3 (INVALID_SIG)
  r6_print_i64(jwt_verify_hs256(tok_s, sec_wrong, 1700000075i64))

  // Tamper 1 byte in signature -> 3 (INVALID_SIG)
  let tlen: u64 = r6_len(tok_s)
  let last_b: i64 = r6_get8(tok_s, tlen - 1u64)
  r6_set8(tok_s, tlen - 1u64, if last_b == 65i64 { 66i64 } else { 65i64 })
  r6_print_i64(jwt_verify_hs256(tok_s, sec_short, 1700000075i64))
  r6_set8(tok_s, tlen - 1u64, last_b)

  // Verify & decode payload + claim extraction (top-level only, ignoring nested decoy)
  let dec_p: Handle = jwt_verify_and_decode_payload(tok_s, sec_short, 1700000075i64)
  let k_sub: Handle = "sub"
  let k_role: Handle = "role"
  let k_exp: Handle = "exp"
  let k_miss: Handle = "missing"
  let v_sub: Handle = jwt_claim_str(dec_p, k_sub)
  let v_role: Handle = jwt_claim_str(dec_p, k_role)
  r6_print_str(v_sub)
  r6_print_str(v_role)
  r6_print_i64(jwt_claim_i64(dec_p, k_exp, -1i64))
  r6_print_i64(jwt_claim_has(dec_p, k_miss))
  r6_free(v_sub)
  r6_free(v_role)
  r6_free(k_sub)
  r6_free(k_role)
  r6_free(k_exp)
  r6_free(k_miss)
  r6_free(dec_p)

  // Security attacks: alg=none, alg=HS512, malformed tokens
  let tok_none: Handle = ${JSON.stringify(forgedNoneTok)}
  let tok_512: Handle = ${JSON.stringify(hs512Tok)}
  let tok_bad1: Handle = "only.two"
  let tok_bad2: Handle = "a.b.c.d"
  r6_print_i64(jwt_verify_hs256(tok_none, sec_short, 1700000075i64)) // 2 (UNSUPPORTED_ALG)
  r6_print_i64(jwt_verify_hs256(tok_512, sec_short, 1700000075i64))  // 2 (UNSUPPORTED_ALG)
  r6_print_i64(jwt_verify_hs256(tok_bad1, sec_short, 1700000075i64)) // 1 (MALFORMED)
  r6_print_i64(jwt_verify_hs256(tok_bad2, sec_short, 1700000075i64)) // 1 (MALFORMED)
  r6_free(tok_none)
  r6_free(tok_512)
  r6_free(tok_bad1)
  r6_free(tok_bad2)

  r6_free(sec_short)
  r6_free(sec_long)
  r6_free(sec_wrong)
  r6_free(pay1)
  r6_free(tok_s)
  r6_free(tok_l)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_jwt', src, [built.jwt.objPath], ['--import-rmi', built.jwt.rmiPath]);
      assert.equal(res.status, 0, `test_jwt failed (${res.status}): ${res.stderr}`);
      const rfcExpected =
        'eyJ0eXAiOiJKV1QiLA0KICJhbGciOiJIUzI1NiJ9.' +
        'eyJpc3MiOiJqb2UiLA0KICJleHAiOjEzMDA4MTkzODAsDQogImh0dHA6Ly9leGFtcGxlLmNvbS9pc19yb290Ijp0cnVlfQ.' +
        'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
      assert.deepEqual(res.stdout.trim().split('\n'), [
        '-__-',
        '1',
        '0', '0', '0', '0',
        '1', '0', '0',
        rfcExpected,
        '0',
        '4',
        expectedTokShort,
        expectedTokLong,
        '5',
        '0',
        '0',
        '4',
        '0',
        '3',
        '3',
        'agent-42',
        'admin',
        '1700000100',
        '0',
        '2',
        '2',
        '1',
        '1',
        '0', // r6_vheap_live_handles() == 0
      ]);
    });

    await t.test('5. Integrated 3-module Auth Gateway (s6_jwt + s6_log + s6_metrics) & Wave-8B hygiene check', () => {
      const pipeSrc = `program
import s6_log
import s6_metrics
import s6_jwt

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_setf64(h: Handle, idx: u64, v: f64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn handle_auth(lg: Handle, reg: Handle, c_ok: i64, c_rej: i64, h_lat: i64, tok: Handle, secret: Handle, now: i64, lat_s: f64) -> i64 {
  let rc: i64 = jwt_verify_hs256(tok, secret, now)
  metrics_histogram_observe(reg, h_lat, lat_s)
  if rc == 0i64 {
    metrics_counter_inc(reg, c_ok, 1.0)
    let pay: Handle = jwt_verify_and_decode_payload(tok, secret, now)
    let ks: Handle = "sub"
    let sub: Handle = jwt_claim_str(pay, ks)
    let msg: Handle = "auth ok"
    let rec: Handle = log_record_new(log_level_info(), now, msg)
    log_field_str(rec, ks, sub)
    logger_emit(lg, rec)
    log_record_free(rec)
    r6_free(msg)
    r6_free(sub)
    r6_free(ks)
    r6_free(pay)
    return 1i64
  }
  metrics_counter_inc(reg, c_rej, 1.0)
  let msg: Handle = "auth rejected"
  let kc: Handle = "jwt_err"
  let rec: Handle = log_record_new(log_level_warn(), now, msg)
  log_field_i64(rec, kc, rc)
  logger_emit(lg, rec)
  log_record_free(rec)
  r6_free(msg)
  r6_free(kc)
  return 0i64
}

fn main() -> i64 {
  let lg: Handle = logger_new(log_level_info(), log_fmt_json())
  let ck: Handle = "component"
  let cv: Handle = "gateway"
  logger_with_str(lg, ck, cv)
  r6_free(ck)
  r6_free(cv)

  let reg: Handle = metrics_registry_new()
  let n_ok: Handle = "gw_auth_ok_total"
  let h_ok: Handle = "Accepted JWT requests"
  let c_ok: i64 = metrics_counter_new(reg, n_ok, h_ok)
  r6_free(n_ok)
  r6_free(h_ok)

  let n_rej: Handle = "gw_auth_rejected_total"
  let h_rej: Handle = "Rejected JWT requests"
  let c_rej: i64 = metrics_counter_new(reg, n_rej, h_rej)
  r6_free(n_rej)
  r6_free(h_rej)

  let b: Handle = r6_alloc(16u64)
  r6_setf64(b, 0u64, 0.01)
  r6_setf64(b, 1u64, 0.05)
  let n_lat: Handle = "gw_auth_seconds"
  let h_lat_s: Handle = "Auth verification latency"
  let h_lat: i64 = metrics_histogram_new(reg, n_lat, h_lat_s, b, 2i64)
  r6_free(b)
  r6_free(n_lat)
  r6_free(h_lat_s)

  let secret: Handle = "gw-signing-secret"
  let bad_sec: Handle = "attacker-secret"
  let p_ok: Handle = "{\\"sub\\":\\"alice\\",\\"exp\\":2000}"
  let p_exp: Handle = "{\\"sub\\":\\"bob\\",\\"exp\\":1500}"
  let t1: Handle = jwt_sign_hs256(p_ok, secret)
  let t2: Handle = jwt_sign_hs256(p_exp, secret)
  let t3: Handle = jwt_sign_hs256(p_ok, bad_sec)

  provide LogSink { write_record: log_sink_stdout } {
    handle_auth(lg, reg, c_ok, c_rej, h_lat, t1, secret, 1800i64, 0.005)
    handle_auth(lg, reg, c_ok, c_rej, h_lat, t2, secret, 1800i64, 0.02)
    handle_auth(lg, reg, c_ok, c_rej, h_lat, t3, secret, 1800i64, 0.08)
  }

  let sep: Handle = "---METRICS---"
  let prom: Handle = metrics_render_prometheus(reg)
  r6_print_str(sep)
  r6_print_str(prom)
  r6_free(sep)
  r6_free(prom)

  r6_free(secret)
  r6_free(bad_sec)
  r6_free(p_ok)
  r6_free(p_exp)
  r6_free(t1)
  r6_free(t2)
  r6_free(t3)
  logger_free(lg)
  metrics_registry_free(reg)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const allObjs = [built.log.objPath, built.metrics.objPath, built.jwt.objPath];
      const allRmiFlags = [
        '--import-rmi', built.log.rmiPath,
        '--import-rmi', built.metrics.rmiPath,
        '--import-rmi', built.jwt.rmiPath,
      ];
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_obs_jwt_pipeline', pipeSrc, allObjs, allRmiFlags);
      assert.equal(res.status, 0, `test_obs_jwt_pipeline failed (${res.status}): ${res.stderr}`);
      const [logPart, metPart] = res.stdout.split('---METRICS---\n');
      const logLines = logPart.trim().split('\n').map((l) => JSON.parse(l));
      assert.deepEqual(logLines, [
        { ts: 1800, level: 'INFO', msg: 'auth ok', component: 'gateway', sub: 'alice' },
        { ts: 1800, level: 'WARN', msg: 'auth rejected', component: 'gateway', jwt_err: 4 },
        { ts: 1800, level: 'WARN', msg: 'auth rejected', component: 'gateway', jwt_err: 3 },
      ]);
      const metLines = metPart.trimEnd().split('\n');
      assert.equal(metLines.pop(), '0', 'r6_vheap_live_handles() must be 0');
      const metText = metLines.join('\n');
      assert.ok(metText.includes('gw_auth_ok_total 1'));
      assert.ok(metText.includes('gw_auth_rejected_total 2'));
      assert.ok(metText.includes('gw_auth_seconds_bucket{le="0.01"} 1'));
      assert.ok(metText.includes('gw_auth_seconds_bucket{le="0.05"} 2'));
      assert.ok(metText.includes('gw_auth_seconds_bucket{le="+Inf"} 3'));
      assert.ok(metText.includes('gw_auth_seconds_sum 0.105'));
      assert.ok(metText.includes('gw_auth_seconds_count 3'));

      // Source hygiene across all 4 owned Wave-8B files
      const forbiddenLang = new RegExp(['b', 'l', 'o', 'o', 'd'].join(''), 'i');
      const forbiddenHome = '/' + ['home', 'antigravity'].join('/');
      const ownedFiles = [
        path.join(STDLIB_S6_DIR, 'log.runelle'),
        path.join(STDLIB_S6_DIR, 'metrics.runelle'),
        path.join(STDLIB_S6_DIR, 'jwt.runelle'),
        __filename,
      ];
      for (const fp of ownedFiles) {
        const text = fs.readFileSync(fp, 'utf8');
        assert.doesNotMatch(text, forbiddenLang, `forbidden identifier found in ${fp}`);
        assert.ok(!text.includes(forbiddenHome), `hardcoded home path found in ${fp}`);
        if (fp.endsWith('.runelle')) {
          assert.doesNotMatch(text, /\br4_/, `Stage-4 r4_* reference found in ${fp}`);
        }
      }
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
