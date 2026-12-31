'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const STAGE4_DIR = __dirname;
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');
const INSTALL_BIN = process.env.RUNELLE_BIN_DIR || path.join(os.homedir(), '.local', 'runelle', 'bin');

const {
  validateStage4Elf64,
  validateStage4Coff,
  validateStage4MachO,
} = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

const RT_STAGE4_C = path.join(STAGE4_DIR, 'runtime-stage4.c');
const RT_SYNERGY_C = path.join(STAGE4_DIR, 'runtime-stage4-synergy.c');
const RT_CUDA_C = path.join(STAGE4_DIR, 'runtime-stage4-cuda.c');
const PKG_SRC = path.join(STAGE4_DIR, 'runelle-pkg.runelle');

const RC4_OPT = path.join(INSTALL_BIN, 'rc4opt_3');
const RC4_WIN64 = path.join(INSTALL_BIN, 'rc4-win64');
const RC4_ARM64 = path.join(INSTALL_BIN, 'rc4-arm64');
const RUNELLE_CLI = path.join(INSTALL_BIN, 'runelle');

const stdlib = name => path.join(STDLIB_S4_DIR, `${name}.runelle`);

function runBounded(exe, args = [], opts = {}) {
  const r = spawnSync(exe, args, {
    cwd: opts.cwd,
    env: opts.env || CLEAN_ENV,
    input: opts.input,
    maxBuffer: 32 << 20,
    timeout: opts.timeout || 20000,
  });
  if (r.error) throw r.error;
  return r;
}

function assertCleanElfExe(exePath) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} must have non-executable GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  const needed = dyn.split('\n').filter(l => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `expected only libc.so.6 NEEDED in ${exePath}, got:\n${needed.join('\n')}`);
  assert.match(needed[0], /\[libc\.so\.6\]/);
}

test.describe('Runelle 1.2 Synergy Runtime, Stdlib, CUDA IPC, Workspace & 4-Target Cross-Compile', { skip: SKIP }, () => {
  let tmp;
  let rt4Obj;
  let synObj;
  let cudaObj;
  let pkgExe;
  const spawnedChildren = new Set();

  function trackChild(child) {
    spawnedChildren.add(child);
    child.on('exit', () => spawnedChildren.delete(child));
    return child;
  }

  function compileRunelle(name, libs, entrySrc, opts = {}) {
    const combined = libs.map(p => fs.readFileSync(p, 'utf8')).join('\n') + '\n' + entrySrc + '\n';
    const srcPath = path.join(tmp, `${name}.runelle`);
    const objPath = path.join(tmp, `${name}.o`);
    const exePath = path.join(tmp, name);
    fs.writeFileSync(srcPath, combined);
    const comp = spawnSync(opts.compiler || RC4_OPT, opts.compilerArgs || [], {
      input: combined,
      maxBuffer: 32 << 20,
      timeout: 20000,
    });
    assert.equal(comp.status, 0, `compile ${name} failed (${comp.status}): ${comp.stderr.toString()}`);
    fs.writeFileSync(objPath, comp.stdout);
    if (opts.objOnly) return objPath;
    const linkObjs = [rt4Obj, ...(opts.extraObjs || []), objPath];
    execFileSync('cc', [...linkObjs, '-Wl,-z,noexecstack', '-o', exePath], { env: CLEAN_ENV, timeout: 20000 });
    return exePath;
  }

  test.before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s4-synergy-test-'));
    rt4Obj = path.join(tmp, 'runtime-stage4.o');
    synObj = path.join(tmp, 'runtime-stage4-synergy.o');
    cudaObj = path.join(tmp, 'runtime-stage4-cuda.o');

    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT_STAGE4_C, '-o', rt4Obj], { env: CLEAN_ENV, timeout: 15000 });
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT_SYNERGY_C, '-o', synObj], { env: CLEAN_ENV, timeout: 15000 });
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT_CUDA_C, '-o', cudaObj], { env: CLEAN_ENV, timeout: 15000 });

    // Rebuild runelle-pkg natively with rc4opt_3
    const pkgLibs = ['mem', 'vec', 'str', 'hashmap', 'io', 'buf', 'path', 'hash'].map(stdlib);
    pkgExe = compileRunelle('runelle-pkg', pkgLibs, fs.readFileSync(PKG_SRC, 'utf8'));
  });

  test.after(() => {
    for (const ch of spawnedChildren) {
      try { ch.kill('SIGKILL'); } catch { /* ignore */ }
    }
    spawnedChildren.clear();
    if (tmp && fs.existsSync(tmp)) {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('1. json_raw.runelle: roundtrip, escaped strings, surrogates, CI lookup, buf interop, and depth-64 fail-closed guard', () => {
    const exe = compileRunelle('test_json_raw', [stdlib('str'), stdlib('buf'), stdlib('io'), stdlib('json_raw')], `
      program
      extern fn r4_alloc(bytes: Int) -> Int
      extern fn r4_free(h: Int) -> Int
      extern fn r4_len(h: Int) -> Int
      extern fn r4_get8(h: Int, idx: Int) -> Int

      fn chk_err(src: Int) -> Int {
        let v = jr_parse(src)
        geis jr_is_err(v) == 1
        geis jr_kind(v) == JR_ERR
        geis jr_err_pos(v) >= 0
        geis jr_err_msg(v) > 0
        jr_free(v)
        return 0
      }

      fn main() -> Int {
        let input = " { \\"Name\\": \\"Runelle\\\\n\\\\t\\\\\\"1.2\\\\\\"\\", \\"count\\": -2147483648, \\"maxI32\\": 2147483647, \\"pi\\": 3.14159, \\"exp\\": 1e-5, \\"big\\": 9999999999999, \\"emoji\\": \\"\\\\uD83D\\\\uDE00\\", \\"arr\\": [true, false, null, []], \\"empty\\": {} } "
        let doc = jr_parse(input)
        geis jr_is_err(doc) == 0
        geis jr_kind(doc) == JR_OBJ

        // Case-sensitive and case-insensitive lookups (consume key literal)
        let nm_node = jr_obj_get_lit(doc, "Name")
        geis nm_node > 0 && jr_kind(nm_node) == JR_STR
        let nm_ci = jr_obj_get_str_ci(doc, "nAmE")
        geis nm_ci > 0 && str_eq(nm_ci, jr_str_val(nm_node)) == 1
        geis jr_obj_get_str_ci(doc, "missing") == 0

        geis jr_obj_get_i32_ci(doc, "COUNT", 99) == -2147483648
        geis jr_obj_get_i32_ci(doc, "maxi32", 0) == 2147483647
        geis jr_obj_get_i32_ci(doc, "pi", 77) == 77
        geis jr_obj_get_i32_ci(doc, "big", 88) == 88

        // Raw number fidelity
        let pi_node = jr_obj_get_lit(doc, "pi")
        geis jr_num_is_i32(pi_node) == 0
        geis str_eq(jr_num_raw(pi_node), "3.14159") == 1
        let exp_node = jr_obj_get_lit(doc, "exp")
        geis str_eq(jr_num_raw(exp_node), "1e-5") == 1

        // Surrogate pair U+1F600 -> UTF-8 F0 9F 98 80
        let em_node = jr_obj_get_lit(doc, "emoji")
        let em = jr_str_val(em_node)
        geis r4_len(em) == 4
        geis r4_get8(em, 0) == 0xF0 && r4_get8(em, 1) == 0x9F && r4_get8(em, 2) == 0x98 && r4_get8(em, 3) == 0x80

        // Roundtrip stringify
        let s1 = jr_stringify(doc)
        let doc2 = jr_parse(s1)
        geis jr_is_err(doc2) == 0
        let s2 = jr_stringify(doc2)
        geis str_eq(s1, s2) == 1
        io_println(s1)
        str_free(s1)
        str_free(s2)
        jr_free(doc2)
        jr_free(doc)

        // jr_write_escaped_str interoperates directly with stdlib/stage4/buf.runelle
        let b = buf_new()
        let raw_esc = r4_alloc(6)
        r4_set8(raw_esc, 0, 34)
        r4_set8(raw_esc, 1, 92)
        r4_set8(raw_esc, 2, 10)
        r4_set8(raw_esc, 3, 9)
        r4_set8(raw_esc, 4, 1)
        r4_set8(raw_esc, 5, 65)
        jr_write_escaped_str(b, raw_esc)
        let qs_buf = buf_to_str(b)
        let qs = jr_quote_str(raw_esc)
        geis str_eq(qs_buf, qs) == 1
        geis str_eq(qs, "\\"\\\\\\"\\\\\\\\\\\\n\\\\t\\\\u0001A\\"") == 1
        r4_free(raw_esc)
        str_free(qs_buf)
        str_free(qs)
        buf_free(b)

        // Malformed rejection
        chk_err("")
        chk_err("[1,]")
        chk_err("{\\"a\\":1,}")
        chk_err("true false")
        chk_err("01")
        chk_err("\\"\\\\uD800\\"")
        chk_err("\\"\\\\uDC00\\"")
        chk_err("\\"\\\\uD800\\\\u0041\\"")
        chk_err("\\"raw\\nctrl\\"")

        // Depth 64 must SUCCEED
        let d64 = buf_new()
        let mut i = 0
        while i < 64 { buf_push_byte(d64, 91) i = i + 1 }
        i = 0
        while i < 64 { buf_push_byte(d64, 93) i = i + 1 }
        let d64_s = buf_to_str(d64)
        let d64_v = jr_parse(d64_s)
        geis jr_is_err(d64_v) == 0
        jr_free(d64_v)
        str_free(d64_s)
        buf_free(d64)

        // Depth 65 must FAIL CLOSED cleanly with JR_ERR
        let d65 = buf_new()
        i = 0
        while i < 65 { buf_push_byte(d65, 91) i = i + 1 }
        i = 0
        while i < 65 { buf_push_byte(d65, 93) i = i + 1 }
        let d65_s = buf_to_str(d65)
        chk_err(d65_s)
        str_free(d65_s)
        buf_free(d65)

        // Mixed object/array depth 65 must also fail closed
        let m65 = buf_new()
        i = 0
        while i < 65 { buf_push_str(m65, "{\\"a\\":") i = i + 1 }
        buf_push_str(m65, "1")
        i = 0
        while i < 65 { buf_push_byte(m65, 125) i = i + 1 }
        let m65_s = buf_to_str(m65)
        chk_err(m65_s)
        str_free(m65_s)
        buf_free(m65)

        io_println("JSON_RAW_OK")
        return 0
      }
    `);
    assertCleanElfExe(exe);
    const res = runBounded(exe);
    assert.equal(res.status, 0, `test_json_raw exited ${res.status}: ${res.stderr.toString()}`);
    const lines = res.stdout.toString().trim().split('\n');
    const parsed = JSON.parse(lines[0]);
    assert.equal(parsed.Name, 'Runelle\n\t"1.2"');
    assert.equal(parsed.count, -2147483648);
    assert.equal(parsed.maxI32, 2147483647);
    assert.equal(parsed.pi, 3.14159);
    assert.equal(parsed.emoji, '😀');
    assert.deepEqual(parsed.arr, [true, false, null, []]);
    assert.deepEqual(parsed.empty, {});
    assert.equal(lines[1], 'JSON_RAW_OK');
  });

  test('2. shm_ring.runelle: real cross-process parent<->child zero-copy RGBA8 & BGRA8 transfer + name validation', () => {
    const childExe = compileRunelle('shm_child', [stdlib('io'), stdlib('shm_ring')], `
      program
      extern fn r4_alloc(bytes: Int) -> Int
      extern fn r4_free(h: Int) -> Int
      extern fn r4_get8(h: Int, idx: Int) -> Int
      extern fn r4_set8(h: Int, idx: Int, v: Int) -> Int

      fn main() -> Int {
        geis io_argc() == 2
        let name = io_argv(1)
        let shm = shm_open(name)
        geis shm > 0

        let meta = shm_meta_new()
        let pix = r4_alloc(4)
        let n = shm_read_frame(shm, meta, pix)
        // Expect 4x2 RGBA8 = 32 bytes, seq=7
        geis n == 32
        geis shm_meta_seq(meta) == 7
        geis shm_meta_width(meta) == 4
        geis shm_meta_height(meta) == 2
        geis shm_meta_fmt(meta) == SHM_FMT_RGBA8
        geis shm_meta_stride(meta) == 16
        geis shm_meta_len(meta) == 32
        geis shm_seq(shm) == 7

        // Verify RGBA8 pattern and transform to BGRA8 in-place for reply frame seq=8
        let mut i = 0
        while i < 8 {
          let base = i * 4
          let r = r4_get8(pix, base)
          let g = r4_get8(pix, base + 1)
          let b = r4_get8(pix, base + 2)
          let a = r4_get8(pix, base + 3)
          geis r == (i * 10 + 1) && g == (i * 10 + 2) && b == (i * 10 + 3) && a == 255
          r4_set8(pix, base, b)
          r4_set8(pix, base + 1, g)
          r4_set8(pix, base + 2, r)
          r4_set8(pix, base + 3, 200)
          i = i + 1
        }
        let wn = shm_write_bgra(shm, 4, 2, 8, pix)
        geis wn == 32

        r4_free(pix)
        r4_free(meta)
        shm_close(shm)
        r4_free(name)
        io_println("CHILD_SHM_OK")
        return 0
      }
    `, { extraObjs: [synObj] });

    const parentExe = compileRunelle('shm_parent', [stdlib('str'), stdlib('buf'), stdlib('io'), stdlib('shm_ring'), stdlib('proc_ipc')], `
      program
      extern fn r4_alloc(bytes: Int) -> Int
      extern fn r4_free(h: Int) -> Int
      extern fn r4_get8(h: Int, idx: Int) -> Int
      extern fn r4_set8(h: Int, idx: Int, v: Int) -> Int

      fn main() -> Int {
        geis io_argc() == 3
        let child_path = io_argv(1)
        let shm_name = io_argv(2)

        // Reject invalid POSIX names
        geis shm_create("../bad", 64) == -1
        geis shm_create("a/b", 64) == -1
        geis shm_create("", 64) == -1

        let shm = shm_create(shm_name, 1024)
        geis shm > 0

        let rgba = r4_alloc(32)
        let mut i = 0
        while i < 8 {
          let base = i * 4
          r4_set8(rgba, base, i * 10 + 1)
          r4_set8(rgba, base + 1, i * 10 + 2)
          r4_set8(rgba, base + 2, i * 10 + 3)
          r4_set8(rgba, base + 3, 255)
          i = i + 1
        }
        geis shm_write_rgba(shm, 4, 2, 7, rgba) == 32
        geis shm_seq(shm) == 7

        // Spawn child process with 0x1F separator
        let ab = buf_new()
        buf_push_str(ab, child_path)
        buf_push_byte(ab, PROC_ARG_SEP)
        buf_push_str(ab, shm_name)
        let argv_sep = buf_to_str(ab)
        buf_free(ab)
        let ph = proc_spawn(argv_sep, "", 0)
        str_free(argv_sep)
        geis ph > 0
        let out = proc_read_stdout(ph, 256, 5000)
        geis out > 0 && str_eq(out, "CHILD_SHM_OK\\n") == 1
        r4_free(out)
        geis proc_wait(ph, 5000) == 0
        proc_close(ph)

        // Read back BGRA8 frame written by child
        let meta = shm_meta_new()
        let out_pix = r4_alloc(1)
        let rn = shm_read_frame(shm, meta, out_pix)
        geis rn == 32
        geis shm_meta_seq(meta) == 8
        geis shm_meta_width(meta) == 4
        geis shm_meta_height(meta) == 2
        geis shm_meta_fmt(meta) == SHM_FMT_BGRA8
        geis shm_meta_stride(meta) == 16
        geis shm_meta_len(meta) == 32
        i = 0
        while i < 8 {
          let base = i * 4
          geis r4_get8(out_pix, base) == (i * 10 + 3)
          geis r4_get8(out_pix, base + 1) == (i * 10 + 2)
          geis r4_get8(out_pix, base + 2) == (i * 10 + 1)
          geis r4_get8(out_pix, base + 3) == 200
          i = i + 1
        }

        r4_free(rgba)
        r4_free(out_pix)
        r4_free(meta)
        shm_close(shm)
        geis shm_unlink(shm_name) == 0
        geis shm_open(shm_name) == -1
        r4_free(child_path)
        r4_free(shm_name)
        io_println("PARENT_SHM_OK")
        return 0
      }
    `, { extraObjs: [synObj] });

    assertCleanElfExe(childExe);
    assertCleanElfExe(parentExe);
    const shmName = `r4_syn_test_${process.pid}_${Date.now()}`;
    try {
      const res = runBounded(parentExe, [childExe, shmName]);
      assert.equal(res.status, 0, `shm_parent exited ${res.status}: ${res.stderr.toString()}`);
      assert.equal(res.stdout.toString().trim(), 'PARENT_SHM_OK');
    } finally {
      try { fs.unlinkSync(`/dev/shm/${shmName}`); } catch { /* ignore */ }
    }
  });

  test('3. proc_ipc.runelle: bidirectional pipes, custom env, timeout/EOF, zombie-aware watchdog, dir_lock contention, atomic_write_sync, mono clock & eco JSON', () => {
    const lockDir = path.join(tmp, 'lock_dir');
    fs.mkdirSync(lockDir);
    const atomicFile = path.join(lockDir, 'state.json');

    const lockProbeExe = compileRunelle('lock_probe', [stdlib('io'), stdlib('proc_ipc')], `
      program
      fn main() -> Int {
        let dir = io_argv(1)
        let lk = dir_lock(dir)
        io_println(if lk > 0 { "LOCKED" } else { "BUSY" })
        if lk > 0 { dir_unlock(lk) }
        io_file_exists(dir)
        return 0
      }
    `, { extraObjs: [synObj] });

    const exe = compileRunelle('test_proc_ipc', [stdlib('str'), stdlib('buf'), stdlib('io'), stdlib('proc_ipc')], `
      program
      extern fn r4_alloc(bytes: Int) -> Int
      extern fn r4_free(h: Int) -> Int
      extern fn r4_len(h: Int) -> Int

      fn main() -> Int {
        let lock_dir = io_argv(1)
        let atomic_path = io_argv(2)
        let probe_exe = io_argv(3)

        // Nonexistent spawn fails cleanly
        geis proc_spawn("/nonexistent/runelle_missing_bin", "", 0) == -1

        // Bidirectional pipe + custom env + stdout/stderr + timeout + EOF
        let ab = buf_new()
        buf_push_str(ab, "/bin/sh")
        buf_push_byte(ab, PROC_ARG_SEP)
        buf_push_str(ab, "-c")
        buf_push_byte(ab, PROC_ARG_SEP)
        buf_push_str(ab, "IFS= read -r line; printf 'OUT:%s:%s\\\\n' \\"$line\\" \\"$R4_TAG\\"; printf 'ERR:%s\\\\n' \\"$line\\" >&2")
        let argv_s = buf_to_str(ab)
        buf_free(ab)
        let ph = proc_spawn(argv_s, "R4_TAG=synergy12", 0)
        str_free(argv_s)
        geis ph > 0
        geis proc_pid(ph) > 0
        geis proc_alive(ph) == 1

        // Timeout read returns positive 0-byte handle
        let tmo = proc_read_stdout(ph, 64, 40)
        geis tmo > 0 && r4_len(tmo) == 0
        r4_free(tmo)

        geis proc_write(ph, "ping\\n") == 5
        proc_close_stdin(ph)
        let so = proc_read_stdout(ph, 256, 5000)
        geis so > 0 && str_eq(so, "OUT:ping:synergy12\\n") == 1
        r4_free(so)
        let se = proc_read_stderr(ph, 256, 5000)
        geis se > 0 && str_eq(se, "ERR:ping\\n") == 1
        r4_free(se)
        // Subsequent reads hit EOF -> -1
        geis proc_read_stdout(ph, 256, 500) == -1
        geis proc_read_stderr(ph, 256, 500) == -1
        geis proc_wait(ph, 5000) == 0
        geis proc_alive(ph) == 0
        proc_close(ph)

        // New process group kill test
        let kb = buf_new()
        buf_push_str(kb, "/bin/sleep")
        buf_push_byte(kb, PROC_ARG_SEP)
        buf_push_str(kb, "30")
        let kcmd = buf_to_str(kb)
        buf_free(kb)
        let kp = proc_spawn(kcmd, "", PROC_FLAG_NEW_GROUP)
        str_free(kcmd)
        geis kp > 0
        geis proc_alive(kp) == 1
        geis proc_kill(kp) == 0
        let krc = proc_wait(kp, 5000)
        geis krc == 137
        proc_close(kp)

        // Zombie-aware parent_alive test
        geis parent_alive(0) == 0
        geis parent_alive(-5) == 0
        geis parent_alive(99999999) == 0
        let zb = buf_new()
        buf_push_str(zb, "/bin/sh")
        buf_push_byte(zb, PROC_ARG_SEP)
        buf_push_str(zb, "-c")
        buf_push_byte(zb, PROC_ARG_SEP)
        buf_push_str(zb, "exit 0")
        let zcmd = buf_to_str(zb)
        buf_free(zb)
        let zp = proc_spawn(zcmd, "", 0)
        str_free(zcmd)
        geis zp > 0
        let zpid = proc_pid(zp)
        // Wait for child to terminate into zombie state without reaping it yet
        let start_z = mono_ms()
        while parent_alive(zpid) == 1 && mono_diff_ms(start_z, mono_ms()) < 3000 {
          io_sleep_ms(10)
        }
        geis parent_alive(zpid) == 0
        geis proc_wait(zp, 5000) == 0
        proc_close(zp)

        // dir_lock intra-process & cross-process contention
        let lk1 = dir_lock(lock_dir)
        geis lk1 > 0
        geis dir_lock(lock_dir) == -1
        let pb = buf_new()
        buf_push_str(pb, probe_exe)
        buf_push_byte(pb, PROC_ARG_SEP)
        buf_push_str(pb, lock_dir)
        let pcmd = buf_to_str(pb)
        buf_free(pb)
        let pp = proc_spawn(pcmd, "", 0)
        str_free(pcmd)
        geis pp > 0
        let pout = proc_read_stdout(pp, 64, 5000)
        geis pout > 0 && str_eq(pout, "BUSY\\n") == 1
        r4_free(pout)
        geis proc_wait(pp, 5000) == 0
        proc_close(pp)
        dir_unlock(lk1)
        let lk2 = dir_lock(lock_dir)
        geis lk2 > 0
        dir_unlock(lk2)

        // atomic_write_sync: create, overwrite, empty
        geis atomic_write_sync(atomic_path, "first") == 0
        let c1 = io_file_read(atomic_path)
        geis str_eq(c1, "first") == 1
        str_free(c1)
        geis atomic_write_sync(atomic_path, "second_payload") == 0
        let c2 = io_file_read(atomic_path)
        geis str_eq(c2, "second_payload") == 1
        str_free(c2)
        geis atomic_write_sync(atomic_path, "") == 0
        let c3 = io_file_read(atomic_path)
        geis r4_len(c3) == 0
        str_free(c3)

        // Wrap-safe monotonic clock diff
        geis mono_diff_ms(0x7ffffffe, -2147483646) == 4
        let t0 = mono_ms()
        io_sleep_ms(15)
        let t1 = mono_ms()
        geis mono_diff_ms(t0, t1) >= 10

        // Ecosystem JSON helpers
        let vj = eco_version_json("runelle", "1.2.0", "r4-synergy/\\"v1\\"")
        io_println(vj)
        str_free(vj)
        let hj1 = eco_health_json("svc", 1, 42, "ok\\nready")
        io_println(hj1)
        str_free(hj1)
        let hj2 = eco_health_json("svc", 0, 99, "down")
        io_println(hj2)
        str_free(hj2)

        r4_free(lock_dir)
        r4_free(atomic_path)
        r4_free(probe_exe)
        return 0
      }
    `, { extraObjs: [synObj] });

    assertCleanElfExe(exe);
    const res = runBounded(exe, [lockDir, atomicFile, lockProbeExe]);
    assert.equal(res.status, 0, `test_proc_ipc exited ${res.status}: ${res.stderr.toString()}`);
    const lines = res.stdout.toString().trim().split('\n');
    assert.deepEqual(JSON.parse(lines[0]), { name: 'runelle', version: '1.2.0', protocol: 'r4-synergy/"v1"' });
    assert.deepEqual(JSON.parse(lines[1]), { name: 'svc', status: 'ok', ok: true, uptime_ms: 42, detail: 'ok\nready' });
    assert.deepEqual(JSON.parse(lines[2]), { name: 'svc', status: 'degraded', ok: false, uptime_ms: 99, detail: 'down' });
    const leftovers = fs.readdirSync(lockDir).filter(f => f.startsWith('.r4tmp.'));
    assert.deepEqual(leftovers, [], 'atomic_write_sync must leave zero temp files');
  });

  test('4. gpu.runelle CUDA IPC symbols link cleanly and return -1 cleanly on CPU-only host', () => {
    const syms = execFileSync('nm', ['-g', '--defined-only', cudaObj], { encoding: 'utf8', env: CLEAN_ENV });
    const cudaSyms = syms.split('\n').filter(l => /\sT\sr4_cuda_/.test(l));
    assert.equal(cudaSyms.length, 31, `expected 31 r4_cuda_* symbols (25 existing + 6 IPC), got ${cudaSyms.length}`);

    const exe = compileRunelle('test_gpu_ipc', [stdlib('io'), stdlib('gpu')], `
      program
      extern fn r4_alloc(bytes: Int) -> Int
      extern fn r4_free(h: Int) -> Int
      fn main() -> Int {
        let h64 = r4_alloc(64)
        geis gpu_ipc_export(0, h64) == -1
        geis gpu_ipc_import(h64, 128) == -1
        geis gpu_ipc_close(0) == -1
        geis gpu_d2d_async(0, 0, 128, 0) == -1
        geis gpu_dev_ptr_lo(0) == -1
        geis gpu_dev_ptr_hi(0) == -1
        r4_free(h64)
        io_println("GPU_IPC_OK")
        return 0
      }
    `, { extraObjs: [cudaObj] });

    assertCleanElfExe(exe);
    const res = runBounded(exe);
    assert.equal(res.status, 0, `test_gpu_ipc exited ${res.status}: ${res.stderr.toString()}`);
    assert.equal(res.stdout.toString().trim(), 'GPU_IPC_OK');
  });

  test('5. runelle-pkg: quoted manifest values and workspace command validation', () => {
    assertCleanElfExe(pkgExe);

    const wsRoot = path.join(tmp, 'ws_root');
    const pkgCore = path.join(wsRoot, 'core');
    const pkgApp = path.join(wsRoot, 'app');
    fs.mkdirSync(path.join(pkgCore, 'src'), { recursive: true });
    fs.mkdirSync(path.join(pkgApp, 'src'), { recursive: true });
    fs.mkdirSync(path.join(pkgApp, 'tests'), { recursive: true });

    fs.writeFileSync(path.join(pkgCore, 'src', 'lib.runelle'), 'module core\nexport fn c_one()->Int { return 1 }\n');
    fs.writeFileSync(path.join(pkgCore, 'runelle.pkg'), [
      'name = "core"',
      'version = "0.2.0"',
      'edition = "2026"',
      'min_runelle = "1.1.0"',
      'lib = "src/lib.runelle"',
      '',
    ].join('\n'));

    fs.writeFileSync(path.join(pkgApp, 'src', 'main.runelle'), 'program\nfn main()->Int { return 0 }\n');
    fs.writeFileSync(path.join(pkgApp, 'tests', 't.runelle'), 'program\nfn main()->Int { return 0 }\n');
    fs.writeFileSync(path.join(pkgApp, 'runelle.pkg'), [
      'name = "folio"',
      'version = 1.0.0',
      'edition = "2026"',
      'min_runelle = 1.1.0',
      'entry = "src/main.runelle"',
      'dep "core" = "../core"',
      'test = "tests/t.runelle"',
      '',
    ].join('\n'));

    fs.writeFileSync(path.join(wsRoot, 'runelle.workspace'), [
      '# Mixed quoted & unquoted workspace members',
      'member = "core"',
      'member = app',
      '',
    ].join('\n'));

    const rRes = runBounded(pkgExe, ['resolve', pkgApp]);
    assert.equal(rRes.status, 0, `resolve quoted failed: ${rRes.stderr.toString()}`);
    assert.match(rRes.stdout.toString(), /LIB .*core\/src\/lib\.runelle/);
    assert.match(rRes.stdout.toString(), /ENTRY .*app\/src\/main\.runelle/);

    const rWs = runBounded(pkgExe, ['workspace', wsRoot]);
    assert.equal(rWs.status, 0, `workspace failed: ${rWs.stderr.toString()}`);
    const wsLines = rWs.stdout.toString().trim().split('\n');
    assert.match(wsLines[0], /^MEMBER core version=0\.2\.0 edition=2026 min_runelle=1\.1\.0 dir=/);
    assert.match(wsLines[1], /^MEMBER folio version=1\.0\.0 edition=2026 min_runelle=1\.1\.0 dir=/);
    assert.equal(wsLines[2], 'workspace verified (2 members OK)');

    // Reject unmatched quote
    const badQ = path.join(tmp, 'bad_quote');
    fs.mkdirSync(badQ, { recursive: true });
    fs.writeFileSync(path.join(badQ, 'runelle.pkg'), 'name = "oops\n');
    assert.equal(runBounded(pkgExe, ['resolve', badQ]).status, 2);

    // Reject wrong quoted edition
    const badEd = path.join(tmp, 'bad_ed');
    fs.mkdirSync(badEd, { recursive: true });
    fs.writeFileSync(path.join(badEd, 'runelle.pkg'), 'name = "x"\nedition = "2025"\n');
    assert.equal(runBounded(pkgExe, ['resolve', badEd]).status, 2);

    // Reject empty workspace
    const emptyWs = path.join(tmp, 'empty_ws');
    fs.mkdirSync(emptyWs, { recursive: true });
    fs.writeFileSync(path.join(emptyWs, 'runelle.workspace'), '# empty\n');
    assert.equal(runBounded(pkgExe, ['workspace', emptyWs]).status, 2);
  });

  test('6. 4-target cross-compile check (linux-x64, win64, linux-arm64, darwin-arm64) for all 3 new stdlib modules + gpu.runelle', () => {
    const libs = [stdlib('json_raw'), stdlib('shm_ring'), stdlib('proc_ipc'), stdlib('gpu')];
    const prog = `
      program
      fn main() -> Int {
        let doc = jr_parse("{\\"k\\":1}")
        let ok = jr_is_err(doc) == 0
        jr_free(doc)
        let t = mono_ms()
        let _d = mono_diff_ms(t, t)
        let _v = eco_version_json("x", "1", "p")
        let _m = shm_meta_new()
        let _s = shm_meta_seq(_m)
        let _g = gpu_available()
        return if ok { 0 } else { 1 }
      }
    `;

    const x64Obj = compileRunelle('cross_x64', libs, prog, { compiler: RC4_OPT, objOnly: true });
    const winObj = compileRunelle('cross_win64', libs, prog, { compiler: RC4_WIN64, objOnly: true });
    const armElfObj = compileRunelle('cross_arm64_elf', libs, prog, { compiler: RC4_ARM64, objOnly: true });
    const armMachoObj = compileRunelle('cross_arm64_macho', libs, prog, { compiler: RC4_ARM64, compilerArgs: ['--format', 'macho'], objOnly: true });

    validateStage4Elf64(fs.readFileSync(x64Obj), 'x86_64');
    validateStage4Coff(fs.readFileSync(winObj));
    validateStage4Elf64(fs.readFileSync(armElfObj), 'aarch64');
    validateStage4MachO(fs.readFileSync(armMachoObj));

    // Confirm runelle check passes on all 3 new modules and gpu.runelle
    for (const m of ['json_raw', 'shm_ring', 'proc_ipc', 'gpu']) {
      const r = runBounded(RUNELLE_CLI, ['check', stdlib(m)]);
      assert.equal(r.status, 0, `runelle check ${m} failed: ${r.stderr.toString()}`);
    }
  });
});
