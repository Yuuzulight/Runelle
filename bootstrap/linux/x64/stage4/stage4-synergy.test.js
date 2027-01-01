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
  bootstrapStage4Compilers,
} = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

const RT_STAGE4_C = path.join(STAGE4_DIR, 'runtime-stage4.c');
const RT_SYNERGY_C = path.join(STAGE4_DIR, 'runtime-stage4-synergy.c');
const RT_SYS64_C = path.join(STAGE4_DIR, 'runtime-stage4-sys64.c');
const RT_AGENT_C = path.join(STAGE4_DIR, 'runtime-stage4-agent-portable.c');
const RT_CUDA_C = path.join(STAGE4_DIR, 'runtime-stage4-cuda.c');
const PKG_SRC = path.join(STAGE4_DIR, 'runelle-pkg.runelle');
const WASM_SRC = path.join(STAGE4_DIR, 'runellec4-wasm.runelle');
const CLI_SRC = path.join(STAGE4_DIR, 'runelle-cli.runelle');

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
  let synShmObj;
  let sys64Obj;
  let agentObj;
  let cudaObj;
  let pkgExe;
  let wasmExe;
  let rc4OptBin;
  let rc4Win64Bin;
  let rc4Arm64Bin;
  let runelleCliBin;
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
    const comp = spawnSync(opts.compiler || rc4OptBin, opts.compilerArgs || [], {
      input: combined,
      maxBuffer: 32 << 20,
      timeout: opts.timeout || 20000,
    });
    assert.equal(comp.status, 0, `compile ${name} failed (${comp.status}): ${(comp.stderr || '').toString()}`);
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
    synShmObj = path.join(tmp, 'runtime-stage4-synergy-shm.o');
    sys64Obj = path.join(tmp, 'runtime-stage4-sys64.o');
    agentObj = path.join(tmp, 'runtime-stage4-agent-portable.o');
    cudaObj = path.join(tmp, 'runtime-stage4-cuda.o');

    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT_STAGE4_C, '-o', rt4Obj], { env: CLEAN_ENV, timeout: 15000 });
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT_SYNERGY_C, '-o', synObj], { env: CLEAN_ENV, timeout: 15000 });
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-DR4_SYNERGY_SHM_ONLY', '-c', RT_SYNERGY_C, '-o', synShmObj], { env: CLEAN_ENV, timeout: 15000 });
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT_SYS64_C, '-o', sys64Obj], { env: CLEAN_ENV, timeout: 15000 });
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT_AGENT_C, '-o', agentObj], { env: CLEAN_ENV, timeout: 15000 });
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT_CUDA_C, '-o', cudaObj], { env: CLEAN_ENV, timeout: 15000 });

    const cliObj = path.join(tmp, 'runtime-stage4-cli.o');
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', path.join(STAGE4_DIR, 'runtime-stage4-cli.c'), '-o', cliObj], { env: CLEAN_ENV, timeout: 15000 });

    rc4OptBin = RC4_OPT;
    rc4Win64Bin = RC4_WIN64;
    rc4Arm64Bin = RC4_ARM64;
    runelleCliBin = RUNELLE_CLI;

    if (!fs.existsSync(rc4OptBin)) {
      const boot = bootstrapStage4Compilers(path.join(tmp, 's4-boot'), ['linux-x64', 'win64-coff', 'arm64-elf']);
      rc4OptBin = compileRunelle('rc4opt_3', [], fs.readFileSync(path.join(STAGE4_DIR, 'runellec4-opt.runelle'), 'utf8'), {
        compiler: boot['linux-x64'],
        timeout: 60000,
      });
      rc4Win64Bin = boot['win64-coff'];
      rc4Arm64Bin = boot['arm64-elf'];
    } else {
      if (!fs.existsSync(rc4Win64Bin)) {
        rc4Win64Bin = compileRunelle('rc4-win64', [], fs.readFileSync(path.join(STAGE4_DIR, 'runellec4-win64.runelle'), 'utf8'), { timeout: 60000 });
      }
      if (!fs.existsSync(rc4Arm64Bin)) {
        rc4Arm64Bin = compileRunelle('rc4-arm64', [], fs.readFileSync(path.join(STAGE4_DIR, 'runellec4-arm64.runelle'), 'utf8'), { timeout: 60000 });
      }
    }

    // Rebuild runelle-pkg and runellec4-wasm natively with rc4opt_3 (and runelle CLI if absent)
    const pkgLibs = ['mem', 'vec', 'str', 'hashmap', 'io', 'buf', 'path', 'hash'].map(stdlib);
    pkgExe = compileRunelle('runelle-pkg', pkgLibs, fs.readFileSync(PKG_SRC, 'utf8'), { extraObjs: [cliObj] });
    wasmExe = compileRunelle('runellec4-wasm', [], fs.readFileSync(WASM_SRC, 'utf8'));
    if (!fs.existsSync(runelleCliBin)) {
      runelleCliBin = compileRunelle('runelle', pkgLibs, fs.readFileSync(CLI_SRC, 'utf8'), { extraObjs: [cliObj], timeout: 60000 });
    }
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

    const x64Obj = compileRunelle('cross_x64', libs, prog, { compiler: rc4OptBin, objOnly: true });
    const winObj = compileRunelle('cross_win64', libs, prog, { compiler: rc4Win64Bin, objOnly: true });
    const armElfObj = compileRunelle('cross_arm64_elf', libs, prog, { compiler: rc4Arm64Bin, objOnly: true });
    const armMachoObj = compileRunelle('cross_arm64_macho', libs, prog, { compiler: rc4Arm64Bin, compilerArgs: ['--format', 'macho'], objOnly: true });

    validateStage4Elf64(fs.readFileSync(x64Obj), 'x86_64');
    validateStage4Coff(fs.readFileSync(winObj));
    validateStage4Elf64(fs.readFileSync(armElfObj), 'aarch64');
    validateStage4MachO(fs.readFileSync(armMachoObj));

    // Confirm runelle check passes on all 3 new modules and gpu.runelle
    for (const m of ['json_raw', 'shm_ring', 'proc_ipc', 'gpu']) {
      const r = runBounded(runelleCliBin, ['check', stdlib(m)]);
      assert.equal(r.status, 0, `runelle check ${m} failed: ${r.stderr.toString()}`);
    }
  });

  test('7. runellec4-wasm: r4_wasm_ptr raw linear-memory read, freed-handle trap, and 160 KB+ source compile headroom', () => {
    assertCleanElfExe(wasmExe);
    const ptrProg = `
      program
      extern fn r4_alloc(bytes: Int) -> Int
      extern fn r4_realloc(h: Int, bytes: Int) -> Int
      extern fn r4_free(h: Int) -> Int
      extern fn r4_set32(h: Int, idx: Int, v: Int) -> Int
      extern fn r4_wasm_ptr(h: Int) -> Int

      export fn make_and_ptr(seed: Int) -> Int {
        let h = r4_alloc(16)
        r4_set32(h, 0, seed)
        r4_set32(h, 1, seed + 10)
        r4_set32(h, 2, -42)
        r4_set32(h, 3, 0x12345678)
        return r4_wasm_ptr(h)
      }
      export fn realloc_and_ptr(seed: Int) -> Int {
        let h = r4_alloc(8)
        r4_set32(h, 0, seed)
        r4_set32(h, 1, seed * 2)
        r4_realloc(h, 32)
        r4_set32(h, 7, seed + 99)
        return r4_wasm_ptr(h)
      }
      export fn ptr_after_free() -> Int {
        let h = r4_alloc(16)
        r4_set32(h, 0, 7)
        r4_free(h)
        return r4_wasm_ptr(h)
      }
      export fn ptr_invalid(bad_h: Int) -> Int {
        return r4_wasm_ptr(bad_h)
      }
    `;
    const r = runBounded(wasmExe, [], { input: ptrProg });
    assert.equal(r.status, 0, `wasm compile ptrProg failed: ${r.stderr.toString()}`);
    const mod = new WebAssembly.Module(r.stdout);
    assert.equal(WebAssembly.Module.imports(mod).length, 0);
    const inst = new WebAssembly.Instance(mod, {});
    const ex = inst.exports;

    const p1 = ex.make_and_ptr(100);
    assert.ok(p1 >= 50176 && (p1 & 3) === 0, `unexpected ptr ${p1}`);
    const view1 = new Int32Array(ex.memory.buffer, p1, 4);
    assert.deepEqual([...view1], [100, 110, -42, 0x12345678]);

    const p2 = ex.realloc_and_ptr(55);
    assert.ok(p2 >= 50176 && (p2 & 3) === 0 && p2 !== p1);
    const view2 = new Int32Array(ex.memory.buffer, p2, 8);
    assert.equal(view2[0], 55);
    assert.equal(view2[1], 110);
    assert.equal(view2[7], 154);

    assert.throws(() => ex.ptr_after_free(), WebAssembly.RuntimeError);
    assert.throws(() => ex.ptr_invalid(0), WebAssembly.RuntimeError);
    assert.throws(() => ex.ptr_invalid(-1), WebAssembly.RuntimeError);
    assert.throws(() => ex.ptr_invalid((5 << 17) | 1), WebAssembly.RuntimeError);

    // 160 KB+ pure-Runelle source with > 100 functions, structs, enums, and consts
    const chunks = ['program\n'];
    for (let i = 0; i < 80; i++) chunks.push(`const K_${i}: Int = ${i + 1}\n`);
    for (let i = 0; i < 40; i++) chunks.push(`struct S_${i} { a: Int, b: Int, c: Int }\n`);
    for (let i = 0; i < 40; i++) chunks.push(`enum E_${i} { V0, V1, V2 }\n`);
    for (let i = 0; i < 140; i++) {
      const pad = `// padding comment block ${i}: ` + 'x'.repeat(1100) + '\n';
      chunks.push(pad);
      chunks.push(`fn helper_${i}(x: Int) -> Int { return x + K_${i % 80} }\n`);
    }
    chunks.push('export fn run_big(v: Int) -> Int {\n');
    chunks.push('  let mut acc = v\n');
    for (let i = 0; i < 140; i++) chunks.push(`  acc = helper_${i}(acc)\n`);
    chunks.push('  return acc\n}\n');
    const bigSrc = chunks.join('');
    assert.ok(Buffer.byteLength(bigSrc) > 160 * 1024, `expected >160 KB source, got ${bigSrc.length}`);
    const bigRes = runBounded(wasmExe, [], { input: bigSrc });
    assert.equal(bigRes.status, 0, `wasm compile 160KB+ failed: ${bigRes.stderr.toString()}`);
    const bigMod = new WebAssembly.Module(bigRes.stdout);
    assert.equal(WebAssembly.Module.imports(bigMod).length, 0);
    const bigInst = new WebAssembly.Instance(bigMod, {});
    let expectedSum = 10;
    for (let i = 0; i < 140; i++) expectedSum += (i % 80) + 1;
    assert.equal(bigInst.exports.run_big(10), expectedSum);
  });

  test('8. sys64.runelle: wrapping u32 helpers (zero overflow trap on PRNG/hash/CRC multiplies)', () => {
    const exe = compileRunelle('test_u32_wrap', [stdlib('io'), stdlib('sys64')], `
      program
      fn main() -> Int {
        geis u32_add_wrap(0x7fffffff, 1) == -2147483648
        geis u32_add_wrap(-1, 1) == 0
        geis u32_sub_wrap(-2147483648, 1) == 0x7fffffff
        geis u32_sub_wrap(0, 1) == -1
        geis u32_mul_wrap(-1, 0x01000193) == ${Math.imul(-1, 0x01000193)}
        geis u32_mul_wrap(0x12345678, 0x9abcdef1) == ${Math.imul(0x12345678, 0x9abcdef1)}
        geis u32_rotl_wrap(0x12345678, 0) == 0x12345678
        geis u32_rotl_wrap(0x12345678, 4) == ${((0x12345678 << 4) | (0x12345678 >>> 28)) | 0}
        geis u32_rotl_wrap(0x12345678, 32) == 0x12345678
        geis u32_rotr_wrap(0x12345678, 0) == 0x12345678
        geis u32_rotr_wrap(0x12345678, 4) == ${((0x12345678 >>> 4) | (0x12345678 << 28)) | 0}
        geis u32_rotr_wrap(0x12345678, 32) == 0x12345678
        io_println("U32_WRAP_OK")
        return 0
      }
    `, { extraObjs: [sys64Obj] });
    assertCleanElfExe(exe);
    const res = runBounded(exe);
    assert.equal(res.status, 0, `test_u32_wrap exited ${res.status}: ${res.stderr.toString()}`);
    assert.equal(res.stdout.toString().trim(), 'U32_WRAP_OK');
  });

  test('9. sys64.runelle: pure-C11 libm-free f32 conversions, compare & math accuracy vs JS Math.*', () => {
    const f32Bits = v => {
      const b = Buffer.alloc(4);
      b.writeFloatLE(v, 0);
      return b.readInt32LE(0);
    };
    const bitsToF32 = bits => {
      const b = Buffer.alloc(4);
      b.writeInt32LE(bits | 0, 0);
      return b.readFloatLE(0);
    };

    const mathInputs = [-10.0, -3.1415927, -1.5, -0.5, -0.05, -1e-5, 0.0, 1e-5, 0.05, 0.5, 1.0, 1.5, 2.7182817, 3.1415927, 10.0, 1e7, 1e10, 1e20, 1e30];
    const expInputs = [-20.0, -5.0, -1.0, -0.3, 0.0, 0.3, 1.0, 2.5, 10.0, 20.0];
    const logInputs = [1e-6, 0.01, 0.5, 0.70710677, 1.0, 1.4142135, 2.0, 2.7182817, 10.0, 12345.678];
    const tanhInputs = [-12.0, -3.0, -1.0, -0.15, -0.05, -1e-5, 0.0, 1e-5, 0.05, 0.15, 1.0, 3.0, 12.0];
    const powPairs = [
      [2.0, 3.0], [2.0, -3.0], [9.0, 0.5], [10.0, -2.0], [3.5, 2.25],
      [-2.0, 3.0], [-2.0, 4.0], [-5.0, 0.0], [0.0, 0.0], [1.0, Infinity], [-1.0, Infinity],
    ];

    const lines = [];
    lines.push('program');
    lines.push('fn emit_i(v: Int) -> Int { io_print(str_from_i32(v)); io_print("\\n"); return 0 }');
    lines.push('fn main() -> Int {');
    // f32_to_f16_bits + roundtrip + edge cases
    for (const v of [0.0, -0.0, 1.0, -2.0, 1.5, 65504.0, 100000.0, 5.9604645e-8, 2.9802322e-8, 6.1035156e-5]) {
      lines.push(`  emit_i(f32_to_f16_bits(${f32Bits(v)}))`);
    }
    lines.push(`  emit_i(f32_to_f16_bits(${0x7fc00000}))`); // NaN
    lines.push(`  emit_i(f32_to_f16_bits(${0x7f800000 | 0}))`); // +Inf
    // from_i32 / to_i32 / cmp
    lines.push('  geis f32_from_i32_bits(0) == 0');
    lines.push(`  geis f32_from_i32_bits(-42) == ${f32Bits(-42.0)}`);
    lines.push(`  geis f32_to_i32_bits(${f32Bits(3.9)}) == 3`);
    lines.push(`  geis f32_to_i32_bits(${f32Bits(-3.9)}) == -3`);
    lines.push(`  geis f32_to_i32_bits(${0x7fc00000}) == 0`);
    lines.push(`  geis f32_to_i32_bits(${f32Bits(1e20)}) == 2147483647`);
    lines.push(`  geis f32_to_i32_bits(${f32Bits(-1e20)}) == -2147483648`);
    lines.push(`  geis f32_cmp_bits(${f32Bits(-1.0)}, ${f32Bits(2.0)}) == -1`);
    lines.push(`  geis f32_cmp_bits(${f32Bits(2.0)}, ${f32Bits(-1.0)}) == 1`);
    lines.push(`  geis f32_cmp_bits(${f32Bits(-0.0)}, ${f32Bits(0.0)}) == 0`);
    lines.push(`  geis f32_cmp_bits(${0x7fc00000}, ${f32Bits(0.0)}) == -2`);
    lines.push(`  geis f32_cmp_bits(${f32Bits(0.0)}, ${0x7fc00000}) == -2`);
    // Special math edge checks
    lines.push(`  geis f32_cmp_bits(f32_log_bits(0), ${0xff800000 | 0}) == 0`); // -Inf
    lines.push(`  geis f32_cmp_bits(f32_log_bits(${f32Bits(-1.0)}), 0) == -2`); // NaN
    lines.push(`  geis f32_cmp_bits(f32_pow_bits(${f32Bits(-2.0)}, ${f32Bits(0.5)}), 0) == -2`); // NaN
    lines.push(`  geis f32_cmp_bits(f32_exp_bits(${f32Bits(100.0)}), ${0x7f800000}) == 0`); // +Inf
    for (const x of expInputs) lines.push(`  emit_i(f32_exp_bits(${f32Bits(x)}))`);
    for (const x of logInputs) lines.push(`  emit_i(f32_log_bits(${f32Bits(x)}))`);
    for (const x of mathInputs) lines.push(`  emit_i(f32_sin_bits(${f32Bits(x)}))`);
    for (const x of mathInputs) lines.push(`  emit_i(f32_cos_bits(${f32Bits(x)}))`);
    for (const x of tanhInputs) lines.push(`  emit_i(f32_tanh_bits(${f32Bits(x)}))`);
    for (const [a, b] of powPairs) lines.push(`  emit_i(f32_pow_bits(${f32Bits(a)}, ${f32Bits(b)}))`);
    lines.push('  return 0');
    lines.push('}');

    const exe = compileRunelle('test_f32_math', [stdlib('str'), stdlib('io'), stdlib('sys64')], lines.join('\n'), { extraObjs: [sys64Obj] });
    assertCleanElfExe(exe);
    const res = runBounded(exe);
    assert.equal(res.status, 0, `test_f32_math exited ${res.status}: ${res.stderr.toString()}`);
    const out = res.stdout.toString().trim().split('\n').map(Number);
    let idx = 0;

    // f16 checks
    assert.equal(out[idx++], 0x0000); // +0
    assert.equal(out[idx++], 0x8000); // -0
    assert.equal(out[idx++], 0x3c00); // 1.0
    assert.equal(out[idx++], 0xc000); // -2.0
    assert.equal(out[idx++], 0x3e00); // 1.5
    assert.equal(out[idx++], 0x7bff); // 65504.0 max normal f16
    assert.equal(out[idx++], 0x7c00); // overflow -> +Inf
    assert.equal(out[idx++], 0x0001); // 2^-24 min subnormal f16
    assert.equal(out[idx++], 0x0000); // 2^-25 tie-even -> 0
    assert.equal(out[idx++], 0x0400); // 2^-14 min normal f16
    assert.equal(out[idx++] & 0x7e00, 0x7e00); // NaN
    assert.equal(out[idx++], 0x7c00); // +Inf

    const assertClose = (label, got, ref, tol = 1e-6) => {
      const denom = Math.max(1.0, Math.abs(ref));
      assert.ok(Math.abs(got - ref) / denom < tol, `${label}: got=${got} ref=${ref} err=${Math.abs(got - ref)}`);
    };
    for (const x of expInputs) assertClose(`exp(${x})`, bitsToF32(out[idx++]), Math.exp(Math.fround(x)), 1e-6);
    for (const x of logInputs) assertClose(`log(${x})`, bitsToF32(out[idx++]), Math.log(Math.fround(x)), 1e-6);
    for (const x of mathInputs) assertClose(`sin(${x})`, bitsToF32(out[idx++]), Math.sin(Math.fround(x)), 1e-6);
    for (const x of mathInputs) assertClose(`cos(${x})`, bitsToF32(out[idx++]), Math.cos(Math.fround(x)), 1e-6);
    for (const x of tanhInputs) assertClose(`tanh(${x})`, bitsToF32(out[idx++]), Math.tanh(Math.fround(x)), 1e-6);
    for (const [a, b] of powPairs) {
      // IEEE-754 pow(±1, Infinity) is 1.0 (JS Math.pow returns NaN per ECMAScript).
      const ref = (Math.abs(a) === 1.0 && !Number.isFinite(b)) ? 1.0 : Math.pow(Math.fround(a), Math.fround(b));
      assertClose(`pow(${a},${b})`, bitsToF32(out[idx++]), ref, 1e-6);
    }
    assert.equal(idx, out.length);
  });

  test('10. sys64.runelle: rmsnorm, softmax (stack & heap paths), Q8_0, Q4_0, Q4_K, Q6_K & AQ2_0 dot vs JS reference', () => {
    const f16ToF32 = h => {
      const s = (h >> 15) & 1;
      const e = (h >> 10) & 0x1f;
      const m = h & 0x3ff;
      if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (m / 1024);
      if (e === 31) return m ? NaN : (s ? -Infinity : Infinity);
      return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + m / 1024);
    };
    const writeF16 = (buf, off, val) => {
      // Exact test-helper f16 encoding for clean small values
      const f = new Float32Array([val]);
      const u = new Uint32Array(f.buffer)[0];
      const sign = (u >>> 16) & 0x8000;
      const exp = ((u >>> 23) & 0xff) - 127;
      const mant = u & 0x7fffff;
      let h = sign;
      if (exp >= -14 && exp <= 15) h |= ((exp + 15) << 10) | (mant >>> 13);
      buf.writeUInt16LE(h, off);
    };
    const f32Bits = v => {
      const b = Buffer.alloc(4);
      b.writeFloatLE(v, 0);
      return b.readInt32LE(0);
    };
    const bitsToF32 = bits => {
      const b = Buffer.alloc(4);
      b.writeInt32LE(bits | 0, 0);
      return b.readFloatLE(0);
    };

    // Deterministic PRNG
    let seed = 0x12345678;
    const nextU8 = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    const nextF32 = () => Math.fround(((nextU8() - 128) / 64.0));

    // RMSNorm (n=32) + Softmax (n=16 and n=300 for heap path)
    const xRms = Array.from({ length: 32 }, (_, i) => Math.fround(Math.sin(i * 0.37) * 2.0));
    const wRms = Array.from({ length: 32 }, (_, i) => Math.fround(0.5 + (i % 7) * 0.15));
    const eps = Math.fround(1e-5);
    const rmsMean = xRms.reduce((s, v) => s + v * v, 0) / 32 + eps;
    const rmsRef = xRms.map((v, i) => v / Math.sqrt(rmsMean) * wRms[i]);

    const smBig = Array.from({ length: 300 }, (_, i) => Math.fround(((i * 37) % 29) - 14.0));
    const smMax = Math.max(...smBig);
    const smExps = smBig.map(v => Math.exp(v - smMax));
    const smSum = smExps.reduce((a, b) => a + b, 0);
    const smRef = smExps.map(e => e / smSum);

    // Activation vector (512 f32 + 4 leading dummy floats so x_off=4 tests non-zero element offset)
    const xOff = 4;
    const xVec = Array.from({ length: 512 }, () => nextF32());
    const xBuf = Buffer.alloc((xOff + 512) * 4);
    for (let i = 0; i < 512; i++) xBuf.writeFloatLE(xVec[i], (xOff + i) * 4);

    // Build quantized payloads with leading 3-byte padding (q_off=3 tests unaligned byte offset!)
    const qOff = 3;

    // Q8_0: 2 blocks (64 weights)
    const q8 = Buffer.alloc(qOff + 2 * 34);
    let q8Ref = 0;
    for (let b = 0; b < 2; b++) {
      const bo = qOff + b * 34;
      const d = 0.0625 * (b + 1);
      writeF16(q8, bo, d);
      const dEff = f16ToF32(q8.readUInt16LE(bo));
      for (let i = 0; i < 32; i++) {
        const qv = (nextU8() << 24) >> 24;
        q8.writeInt8(qv, bo + 2 + i);
        q8Ref += qv * dEff * xVec[b * 32 + i];
      }
    }

    // Q4_0: 2 blocks (64 weights)
    const q4_0 = Buffer.alloc(qOff + 2 * 18);
    let q4_0Ref = 0;
    for (let b = 0; b < 2; b++) {
      const bo = qOff + b * 18;
      writeF16(q4_0, bo, 0.125 * (b + 1));
      const dEff = f16ToF32(q4_0.readUInt16LE(bo));
      for (let i = 0; i < 16; i++) {
        const byte = nextU8();
        q4_0[bo + 2 + i] = byte;
        q4_0Ref += ((byte & 0x0f) - 8) * dEff * xVec[b * 32 + i];
        q4_0Ref += ((byte >> 4) - 8) * dEff * xVec[b * 32 + i + 16];
      }
    }

    // Q4_K: 2 superblocks (512 weights) — exact GGUF layout
    const q4k = Buffer.alloc(qOff + 2 * 144);
    let q4kRef = 0;
    const getScaleMin = (scales, j) => {
      if (j < 4) return [scales[j] & 63, scales[j + 4] & 63];
      return [
        (scales[j + 4] & 0x0f) | ((scales[j - 4] >> 6) << 4),
        (scales[j + 4] >> 4) | ((scales[j] >> 6) << 4),
      ];
    };
    for (let b = 0; b < 2; b++) {
      const bo = qOff + b * 144;
      writeF16(q4k, bo, 0.03125 * (b + 1));
      writeF16(q4k, bo + 2, 0.015625 * (b + 1));
      const d = f16ToF32(q4k.readUInt16LE(bo));
      const dmin = f16ToF32(q4k.readUInt16LE(bo + 2));
      const scales = q4k.subarray(bo + 4, bo + 16);
      const qs = q4k.subarray(bo + 16, bo + 144);
      for (let i = 0; i < 12; i++) scales[i] = nextU8();
      for (let i = 0; i < 128; i++) qs[i] = nextU8();
      let is = 0;
      for (let j = 0; j < 256; j += 64) {
        const [sc1, m1] = getScaleMin(scales, is);
        const [sc2, m2] = getScaleMin(scales, is + 1);
        for (let l = 0; l < 32; l++) {
          const qb = qs[j / 2 + l];
          q4kRef += (d * sc1 * (qb & 0x0f) - dmin * m1) * xVec[b * 256 + j + l];
          q4kRef += (d * sc2 * (qb >> 4) - dmin * m2) * xVec[b * 256 + j + 32 + l];
        }
        is += 2;
      }
    }

    // Q6_K: 2 superblocks (512 weights) — exact GGUF layout
    const q6k = Buffer.alloc(qOff + 2 * 210);
    let q6kRef = 0;
    for (let b = 0; b < 2; b++) {
      const bo = qOff + b * 210;
      const ql = q6k.subarray(bo, bo + 128);
      const qh = q6k.subarray(bo + 128, bo + 192);
      const sc = q6k.subarray(bo + 192, bo + 208);
      for (let i = 0; i < 128; i++) ql[i] = nextU8();
      for (let i = 0; i < 64; i++) qh[i] = nextU8();
      for (let i = 0; i < 16; i++) sc[i] = nextU8();
      writeF16(q6k, bo + 208, 0.0078125 * (b + 1));
      const d = f16ToF32(q6k.readUInt16LE(bo + 208));
      for (let n128 = 0; n128 < 2; n128++) {
        const qlp = ql.subarray(n128 * 64);
        const qhp = qh.subarray(n128 * 32);
        const scp = sc.subarray(n128 * 8);
        for (let l = 0; l < 32; l++) {
          const is = l >> 4;
          const q1 = ((qlp[l] & 0x0f) | (((qhp[l] >> 0) & 3) << 4)) - 32;
          const q2 = ((qlp[l + 32] & 0x0f) | (((qhp[l] >> 2) & 3) << 4)) - 32;
          const q3 = ((qlp[l] >> 4) | (((qhp[l] >> 4) & 3) << 4)) - 32;
          const q4 = ((qlp[l + 32] >> 4) | (((qhp[l] >> 6) & 3) << 4)) - 32;
          const s0 = (scp[is + 0] << 24) >> 24;
          const s1 = (scp[is + 2] << 24) >> 24;
          const s2 = (scp[is + 4] << 24) >> 24;
          const s3 = (scp[is + 6] << 24) >> 24;
          q6kRef += d * (
            s0 * q1 * xVec[b * 256 + n128 * 128 + l] +
            s1 * q2 * xVec[b * 256 + n128 * 128 + l + 32] +
            s2 * q3 * xVec[b * 256 + n128 * 128 + l + 64] +
            s3 * q4 * xVec[b * 256 + n128 * 128 + l + 96]
          );
        }
      }
    }

    // AQ2_0: 2 blocks (64 weights) — 12 B/block: f16 scale + f16 vmin + 8B packed 2-bit LSB-first
    const aq2 = Buffer.alloc(qOff + 2 * 12);
    let aq2Ref = 0;
    for (let b = 0; b < 2; b++) {
      const bo = qOff + b * 12;
      writeF16(aq2, bo, 0.25 * (b + 1));
      writeF16(aq2, bo + 2, -0.5 * (b + 1));
      const s = f16ToF32(aq2.readUInt16LE(bo));
      const m = f16ToF32(aq2.readUInt16LE(bo + 2));
      for (let i = 0; i < 8; i++) aq2[bo + 4 + i] = nextU8();
      for (let i = 0; i < 32; i++) {
        const qv = (aq2[bo + 4 + (i >> 2)] >> ((i & 3) * 2)) & 3;
        aq2Ref += (qv * s + m) * xVec[b * 32 + i];
      }
    }

    const fixDir = path.join(tmp, 'quant_fixtures');
    fs.mkdirSync(fixDir, { recursive: true });
    const writeF32File = (name, arr) => {
      const buf = Buffer.alloc(arr.length * 4);
      arr.forEach((v, i) => buf.writeFloatLE(v, i * 4));
      const p = path.join(fixDir, name);
      fs.writeFileSync(p, buf);
      return p;
    };
    const pXrms = writeF32File('x_rms.bin', xRms);
    const pWrms = writeF32File('w_rms.bin', wRms);
    const pSm = writeF32File('sm.bin', smBig);
    const pX = path.join(fixDir, 'x.bin'); fs.writeFileSync(pX, xBuf);
    const pQ8 = path.join(fixDir, 'q8.bin'); fs.writeFileSync(pQ8, q8);
    const pQ40 = path.join(fixDir, 'q40.bin'); fs.writeFileSync(pQ40, q4_0);
    const pQ4k = path.join(fixDir, 'q4k.bin'); fs.writeFileSync(pQ4k, q4k);
    const pQ6k = path.join(fixDir, 'q6k.bin'); fs.writeFileSync(pQ6k, q6k);
    const pAq2 = path.join(fixDir, 'aq2.bin'); fs.writeFileSync(pAq2, aq2);

    const exe = compileRunelle('test_quant_kernels', [stdlib('str'), stdlib('io'), stdlib('sys64')], `
      program
      extern fn r4_alloc(bytes: Int) -> Int
      extern fn r4_get32(h: Int, idx: Int) -> Int
      fn emit_i(v: Int) -> Int { io_print(str_from_i32(v)); io_print("\\n"); return 0 }
      fn main() -> Int {
        let xr = io_file_read(io_argv(1))
        let wr = io_file_read(io_argv(2))
        let sm = io_file_read(io_argv(3))
        let x = io_file_read(io_argv(4))
        let q8 = io_file_read(io_argv(5))
        let q40 = io_file_read(io_argv(6))
        let q4k = io_file_read(io_argv(7))
        let q6k = io_file_read(io_argv(8))
        let aq2 = io_file_read(io_argv(9))

        let out = r4_alloc(32 * 4)
        geis f32_rmsnorm(out, xr, wr, 32, ${f32Bits(eps)}) == 0
        geis f32_softmax(sm, 0, 300) == 0

        // Zero-block fast paths
        geis q8_0_dot(q8, 3, x, 4, 0) == 0
        geis q4_0_dot(q40, 3, x, 4, 0) == 0
        geis q4_k_dot(q4k, 3, x, 4, 0) == 0
        geis q6_k_dot(q6k, 3, x, 4, 0) == 0
        geis aq2_0_dot(aq2, 3, x, 4, 0) == 0

        emit_i(q8_0_dot(q8, 3, x, 4, 2))
        emit_i(q4_0_dot(q40, 3, x, 4, 2))
        emit_i(q4_k_dot(q4k, 3, x, 4, 2))
        emit_i(q6_k_dot(q6k, 3, x, 4, 2))
        emit_i(aq2_0_dot(aq2, 3, x, 4, 2))
        let mut i = 0
        while i < 32 { emit_i(r4_get32(out, i)); i = i + 1 }
        i = 0
        while i < 300 { emit_i(r4_get32(sm, i)); i = i + 1 }
        return 0
      }
    `, { extraObjs: [sys64Obj] });
    assertCleanElfExe(exe);
    const res = runBounded(exe, [pXrms, pWrms, pSm, pX, pQ8, pQ40, pQ4k, pQ6k, pAq2]);
    assert.equal(res.status, 0, `test_quant_kernels exited ${res.status}: ${res.stderr.toString()}`);
    const out = res.stdout.toString().trim().split('\n').map(Number);

    const assertClose = (label, got, ref, tol = 1e-5) => {
      const denom = Math.max(1.0, Math.abs(ref));
      assert.ok(Math.abs(got - ref) / denom < tol, `${label}: got=${got} ref=${ref} diff=${Math.abs(got - ref)}`);
    };
    assertClose('q8_0_dot', bitsToF32(out[0]), q8Ref, 1e-5);
    assertClose('q4_0_dot', bitsToF32(out[1]), q4_0Ref, 1e-5);
    assertClose('q4_k_dot', bitsToF32(out[2]), q4kRef, 1e-5);
    assertClose('q6_k_dot', bitsToF32(out[3]), q6kRef, 1e-5);
    assertClose('aq2_0_dot', bitsToF32(out[4]), aq2Ref, 1e-5);
    for (let i = 0; i < 32; i++) assertClose(`rmsnorm[${i}]`, bitsToF32(out[5 + i]), rmsRef[i], 1e-5);
    let smGotSum = 0;
    for (let i = 0; i < 300; i++) {
      const v = bitsToF32(out[37 + i]);
      assertClose(`softmax[${i}]`, v, smRef[i], 1e-6);
      smGotSum += v;
    }
    assert.ok(Math.abs(smGotSum - 1.0) < 1e-5, `softmax sum=${smGotSum}`);
  });

  test('11. R4_SYNERGY_SHM_ONLY: gcc/clang -Werror clean, 13 exports (zero r4_proc_*), links cleanly with runtime-stage4-agent-portable.c', () => {
    const getExports = objPath => execFileSync('nm', ['-g', '--defined-only', objPath], { encoding: 'utf8', env: CLEAN_ENV })
      .split('\n')
      .map(l => l.trim().split(/\s+/))
      .filter(p => p.length >= 3 && p[1] === 'T' && p[2].startsWith('r4_'))
      .map(p => p[2])
      .sort();

    const fullSyms = getExports(synObj);
    assert.equal(fullSyms.length, 23, `expected 23 full synergy exports, got ${fullSyms.length}`);
    const shmSyms = getExports(synShmObj);
    assert.deepEqual(shmSyms, [
      'r4_atomic_write_sync',
      'r4_dir_lock',
      'r4_dir_unlock',
      'r4_mono_diff_ms',
      'r4_mono_ms',
      'r4_parent_alive',
      'r4_shm_close',
      'r4_shm_create',
      'r4_shm_open',
      'r4_shm_read_frame',
      'r4_shm_seq',
      'r4_shm_unlink',
      'r4_shm_write_frame',
    ]);
    assert.equal(shmSyms.some(s => s.startsWith('r4_proc_')), false);

    // Compile-check clang with and without -DR4_SYNERGY_SHM_ONLY
    const clangFull = path.join(tmp, 'syn-full-clang.o');
    const clangShm = path.join(tmp, 'syn-shm-clang.o');
    execFileSync('clang', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT_SYNERGY_C, '-o', clangFull], { env: CLEAN_ENV, timeout: 15000 });
    execFileSync('clang', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-DR4_SYNERGY_SHM_ONLY', '-c', RT_SYNERGY_C, '-o', clangShm], { env: CLEAN_ENV, timeout: 15000 });
    assert.deepEqual(getExports(clangFull), fullSyms);
    assert.deepEqual(getExports(clangShm), shmSyms);

    // Link synShmObj alongside agentObj + rt4Obj and execute SHM + mono_ms + parent_alive + f64
    const comboExe = compileRunelle('test_shm_agent_combo', [stdlib('io'), stdlib('shm_ring')], `
      program
      extern fn r4_mono_ms() -> Int
      extern fn r4_parent_alive(pid: Int) -> Int
      extern fn r4_f64_from_i32(v: Int) -> Int
      extern fn r4_f64_free(id: Int) -> Int
      fn main() -> Int {
        let name = io_argv(1)
        let s = shm_create(name, 128)
        geis s > 0
        geis shm_seq(s) == 0
        shm_close(s)
        geis shm_unlink(name) == 0
        let _t = r4_mono_ms()
        geis r4_parent_alive(0) == 0
        let f = r4_f64_from_i32(42)
        geis f > 0
        r4_f64_free(f)
        io_println("COMBO_OK")
        return 0
      }
    `, { extraObjs: [synShmObj, agentObj] });
    const shmName = `r4_combo_test_${process.pid}_${Date.now()}`;
    try {
      const r = runBounded(comboExe, [shmName]);
      assert.equal(r.status, 0, `combo exited ${r.status}: ${r.stderr.toString()}`);
      assert.equal(r.stdout.toString().trim(), 'COMBO_OK');
    } finally {
      try { fs.unlinkSync(`/dev/shm/${shmName}`); } catch { /* ignore */ }
    }
  });
});
