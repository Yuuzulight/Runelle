'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const BOOT_DIR = path.join(REPO_ROOT, 'bootstrap');
const X64_DIR = path.join(BOOT_DIR, 'linux', 'x64');
const STAGE4_DIR = __dirname;
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');

const RT4_SRC_PATH = path.join(STAGE4_DIR, 'runtime-stage4.c');
const STAGE4_BUILD_SH = path.join(STAGE4_DIR, 'stage4-build.sh');
const STAGE4_CLI_SH = path.join(STAGE4_DIR, 'runelle-stage4.sh');
const PKG_SRC_PATH = path.join(STAGE4_DIR, 'runelle-pkg.runelle');
const RUNELLEC3_SRC_PATH = path.join(X64_DIR, 'runellec.runelle');

const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const sha = buf => createHash('sha256').update(buf).digest('hex');

function runBounded(exe, args = [], opts = {}) {
  const { input, cwd, env = CLEAN_ENV } = opts;
  const r = spawnSync('/usr/bin/setpriv', [
    '--no-new-privs', '/usr/bin/prlimit', '--cpu=10', '--', exe, ...args,
  ], {
    cwd,
    env,
    input,
    maxBuffer: 32 << 20,
    timeout: 20000,
  });
  if (r.error) throw r.error;
  return r;
}

function runSh(scriptPath, args = [], opts = {}) {
  const { cwd, env } = opts;
  const r = spawnSync('/bin/sh', [scriptPath, ...args], {
    cwd,
    env,
    maxBuffer: 32 << 20,
    timeout: 20000,
  });
  if (r.error) throw r.error;
  return r;
}

function assertCleanElfExe(exePath, env) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} must have non-executable GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env, timeout: 15000 });
  const needed = dyn.split('\n').filter(l => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `expected only libc.so.6 NEEDED in ${exePath}, got:\n${needed.join('\n')}`);
  assert.match(needed[0], /\[libc\.so\.6\]/);
}

function bootstrapRunellec3(rootDir, env) {
  const dir = path.join(rootDir, 'rc3-seed');
  fs.mkdirSync(dir);
  const entrySrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'entry.S'), 'utf8')
    .replace(/^\.endmacro$/gm, '.endm');
  const runtimeSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'runtime.c'));
  fs.writeFileSync(path.join(dir, 'entry.S'), entrySrc);
  fs.writeFileSync(path.join(dir, 'runtime.c'), runtimeSrc);

  const entryObj = path.join(dir, 'entry.o');
  const runtimeObj = path.join(dir, 'runtime.o');
  const rt4Obj = path.join(dir, 'runtime-stage4.o');
  execFileSync('cc', [
    '-c', 'entry.S', '-D__exit=_exit',
    ...['start', 'read', 'write', 'get', 'put', 'abort'].map(s => `-D_runelle_${s}=runelle_${s}`),
    '-o', entryObj,
  ], { cwd: dir, env, timeout: 15000 });
  execFileSync('cc', ['-O2', '-c', 'runtime.c', '-o', runtimeObj], { cwd: dir, env, timeout: 15000 });
  execFileSync('cc', [
    '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT4_SRC_PATH, '-o', rt4Obj,
  ], { cwd: dir, env, timeout: 15000 });

  const snapSrc = fs.readFileSync(path.join(BOOT_DIR, 'compiler.runelle'));
  const histSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'compiler-f8228236.runelle'));
  const seedJs = fs.readFileSync(path.join(BOOT_DIR, 'seed.js'));
  const rc3Src = fs.readFileSync(RUNELLEC3_SRC_PATH);
  fs.writeFileSync(path.join(dir, 'seed.js'), seedJs);
  fs.writeFileSync(path.join(dir, 'hist.runelle'), histSrc);
  execFileSync(process.execPath, ['seed.js', 'hist.runelle', 'seed.bin'], { cwd: dir, timeout: 15000 });

  const wrapLink = (name, raw) => {
    fs.writeFileSync(path.join(dir, `${name}.raw`), raw);
    execFileSync('as', ['--64', '-o', `${name}.o`], {
      cwd: dir, env,
      input: `.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "${name}.raw"\n`,
      timeout: 15000,
    });
    execFileSync('cc', [runtimeObj, entryObj, `${name}.o`, '-Wl,-z,noexecstack', '-o', name], {
      cwd: dir, env, timeout: 15000,
    });
    return path.join(dir, name);
  };
  const mustRun = (exe, input) => {
    const r = runBounded(exe, [], { input, cwd: dir, env });
    assert.equal(r.status, 0, `${exe} exited ${r.status}: ${r.stderr.toString()}`);
    return r.stdout;
  };

  const s0 = wrapLink('s0', fs.readFileSync(path.join(dir, 'seed.bin')));
  const hist = wrapLink('hist', mustRun(s0, histSrc));
  const s1 = wrapLink('s1', mustRun(hist, snapSrc));
  const s3 = wrapLink('s3', mustRun(s1, snapSrc));
  const rc1 = wrapLink('rc1', mustRun(s3, rc3Src));

  const rc2Obj = path.join(dir, 'rc2.o');
  fs.writeFileSync(rc2Obj, mustRun(rc1, rc3Src));
  execFileSync('cc', [runtimeObj, entryObj, rc2Obj, '-Wl,-z,noexecstack', '-o', 'rc2'], { cwd: dir, env, timeout: 15000 });

  const rc3Obj = path.join(dir, 'rc3.o');
  fs.writeFileSync(rc3Obj, mustRun(path.join(dir, 'rc2'), rc3Src));
  execFileSync('cc', [runtimeObj, entryObj, rc3Obj, '-Wl,-z,noexecstack', '-o', 'rc3'], { cwd: dir, env, timeout: 15000 });

  return {
    rc3Exe: path.join(dir, 'rc3'),
    entryObj,
    rt4Obj,
  };
}

test.describe('Runelle Stage-4 Package Manager, Unified CLI, and New Pure-Runelle Stdlib (buf, path, hash, json_dom)', { skip: SKIP }, () => {
  let tmp;
  let poisonDir;
  let cleanEnv;
  let poisonEnv;
  let rt4Obj;
  let rc4Exe;
  let pkgExe;

  const stdlibPath = name => path.join(STDLIB_S4_DIR, `${name}.runelle`);

  function buildStage4(name, src, libs = []) {
    const srcPath = path.join(tmp, `${name}.runelle`);
    const exePath = path.join(tmp, name);
    fs.writeFileSync(srcPath, src);
    const r = runSh(STAGE4_BUILD_SH, [
      'build',
      '--rc4', rc4Exe,
      '--runtime-obj', rt4Obj,
      ...libs.flatMap(l => ['--lib', l]),
      srcPath,
      '-o', exePath,
    ], { cwd: tmp, env: poisonEnv });
    assert.equal(r.status, 0, `buildStage4(${name}) failed (${r.status}): ${r.stderr.toString()}`);
    return exePath;
  }

  function cli(args, opts = {}) {
    const fullArgs = [
      '--rc4', rc4Exe,
      '--runtime-obj', rt4Obj,
      ...(opts.omitPkgBin ? [] : ['--pkg-bin', pkgExe]),
      ...args,
    ];
    return runSh(STAGE4_CLI_SH, fullArgs, { cwd: opts.cwd || tmp, env: poisonEnv });
  }

  test.before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s4-pkg-test-'));
    poisonDir = path.join(tmp, 'poison');
    fs.mkdirSync(poisonDir);
    cleanEnv = { ...CLEAN_ENV, TMPDIR: tmp };
    poisonEnv = { PATH: `${poisonDir}:/usr/bin:/bin`, LC_ALL: 'C', TMPDIR: tmp };

    // Poison node, rustc, and GNU as to prove ZERO JS/Rust/GNU-as in Stage-4 compilation, packaging, and CLI.
    for (const tool of ['node', 'rustc', 'as']) {
      fs.writeFileSync(
        path.join(poisonDir, tool),
        `#!/bin/sh\necho "FORBIDDEN_TOOL_INVOKED:${tool}" >&2\nexit 99\n`,
        { mode: 0o755 }
      );
    }

    const seeded = bootstrapRunellec3(tmp, cleanEnv);
    rt4Obj = seeded.rt4Obj;

    const s4Dir = path.join(tmp, 's4');
    const bootRes = runSh(STAGE4_BUILD_SH, [
      'bootstrap',
      '--runellec3', seeded.rc3Exe,
      '--entry-obj', seeded.entryObj,
      '--runtime-obj', rt4Obj,
      '--out-dir', s4Dir,
    ], { cwd: tmp, env: poisonEnv });
    assert.equal(bootRes.status, 0, `Stage-4 bootstrap failed: ${bootRes.stderr.toString()}`);
    rc4Exe = path.join(s4Dir, 'rc4_3');

    // Compile runelle-pkg.runelle natively via rc4_3 under poison shims!
    const rtCliObj = path.join(path.dirname(rt4Obj), 'runtime-stage4-cli.o');
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', path.join(STAGE4_DIR, 'runtime-stage4-cli.c'), '-o', rtCliObj], { cwd: tmp, env: cleanEnv, timeout: 15000 });
    pkgExe = path.join(tmp, 'runelle-pkg');
    const pkgBuild = runSh(STAGE4_BUILD_SH, [
      'build',
      '--rc4', rc4Exe,
      '--runtime-obj', rt4Obj,
      '--extra-obj', rtCliObj,
      '--lib', stdlibPath('mem'),
      '--lib', stdlibPath('vec'),
      '--lib', stdlibPath('str'),
      '--lib', stdlibPath('hashmap'),
      '--lib', stdlibPath('io'),
      '--lib', stdlibPath('buf'),
      '--lib', stdlibPath('path'),
      '--lib', stdlibPath('hash'),
      PKG_SRC_PATH,
      '-o', pkgExe,
    ], { cwd: tmp, env: poisonEnv });
    assert.equal(pkgBuild.status, 0, `runelle-pkg build failed: ${pkgBuild.stderr.toString()}`);
  });

  test.after(() => {
    if (tmp && fs.existsSync(tmp)) {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('1. runelle-pkg compiles natively via rc4_3 under poison shims with clean ELF hygiene', () => {
    assert(fs.existsSync(pkgExe), 'runelle-pkg binary must exist');
    assertCleanElfExe(pkgExe, cleanEnv);
  });

  test('2. stdlib/stage4/buf: dynamic growth, INT_MIN/INT_MAX/0, multi-KB building, and OOB trap', () => {
    const exe = buildStage4('test_buf', `
      program
      fn main() -> Int {
        let b = buf_with_cap(4)
        geis buf_len(b) == 0 && buf_cap(b) >= 16
        buf_push_str(b, "min=")
        buf_push_i32(b, -2147483648)
        buf_push_byte(b, 44)
        buf_push_str(b, "max=")
        buf_push_i32(b, 2147483647)
        buf_push_str(b, ",z=")
        buf_push_i32(b, 0)
        buf_push_str(b, ",neg=")
        buf_push_i32(b, -12345)
        let s1 = buf_to_str(b)
        geis str_eq(s1, "min=-2147483648,max=2147483647,z=0,neg=-12345") == 1
        geis buf_byte(b, 0) == 109 && buf_byte(b, buf_len(b) - 1) == 53
        str_free(s1)

        // buf_clear + multi-KB dynamic growth (> 12 KiB)
        buf_clear(b)
        geis buf_len(b) == 0
        let mut i = 0
        while i < 1000 {
          buf_push_str(b, "0123456789ab")
          buf_push_byte(b, 10)
          i = i + 1
        }
        geis buf_len(b) == 13000 && buf_cap(b) >= 13000
        let big = buf_to_str(b)
        geis str_len(big) == 13000
        geis str_byte(big, 0) == 48 && str_byte(big, 12999) == 10
        // Test buf_push_slice
        buf_clear(b)
        buf_push_slice(b, "hello_runelle_world", 6, 13)
        let sl = buf_to_str(b)
        geis str_eq(sl, "runelle") == 1
        str_free(sl)
        str_free(big)
        buf_free(b)
        io_println("BUF_OK")
        return 0
      }
    `, [stdlibPath('str'), stdlibPath('io'), stdlibPath('buf')]);
    assertCleanElfExe(exe, cleanEnv);
    const res = runBounded(exe, [], { cwd: tmp, env: cleanEnv });
    assert.equal(res.status, 0, `test_buf exited ${res.status}: ${res.stderr.toString()}`);
    assert.equal(res.stdout.toString().trim(), 'BUF_OK');

    // Deterministic OOB trap on buf_byte -> exit 2
    const oobExe = buildStage4('test_buf_oob', `
      program
      fn main() -> Int {
        let b = buf_new()
        buf_push_byte(b, 65)
        return buf_byte(b, 1)
      }
    `, [stdlibPath('buf')]);
    const oobRes = runBounded(oobExe, [], { cwd: tmp, env: cleanEnv });
    assert.equal(oobRes.status, 2);
  });

  test('3. stdlib/stage4/path: joins, normalization, dirname, basename, extname, and edge cases', () => {
    const exe = buildStage4('test_path', `
      program
      fn chk_eq(got: Int, want: Int) -> Int {
        let ok = str_eq(got, want)
        str_free(got)
        geis ok == 1
        return 0
      }
      fn main() -> Int {
        // path_is_abs
        geis path_is_abs("") == 0
        geis path_is_abs(".") == 0
        geis path_is_abs("a/b") == 0
        geis path_is_abs("/") == 1
        geis path_is_abs("/usr/bin") == 1

        // path_normalize edge cases
        chk_eq(path_normalize(""), ".")
        chk_eq(path_normalize("."), ".")
        chk_eq(path_normalize(".."), "..")
        chk_eq(path_normalize("/"), "/")
        chk_eq(path_normalize("///"), "/")
        chk_eq(path_normalize("/.."), "/")
        chk_eq(path_normalize("/a/../.."), "/")
        chk_eq(path_normalize("/../a//b/./c/..///"), "/a/b")
        chk_eq(path_normalize("a/b/.."), "a")
        chk_eq(path_normalize("a/b/../.."), ".")
        chk_eq(path_normalize("a/b/../../.."), "..")
        chk_eq(path_normalize("../a/../b"), "../b")
        chk_eq(path_normalize("./a//b/"), "a/b")

        // path_join
        chk_eq(path_join("", ""), ".")
        chk_eq(path_join("", "a/b"), "a/b")
        chk_eq(path_join("a/b", ""), "a/b")
        chk_eq(path_join("a/", "b/"), "a/b")
        chk_eq(path_join("/a/b", "../c/./d"), "/a/c/d")
        chk_eq(path_join("/a/b", "/abs/x"), "/abs/x")
        chk_eq(path_join("/", "etc"), "/etc")

        // path_dirname
        chk_eq(path_dirname(""), ".")
        chk_eq(path_dirname("/"), "/")
        chk_eq(path_dirname("///"), "/")
        chk_eq(path_dirname("."), ".")
        chk_eq(path_dirname(".."), ".")
        chk_eq(path_dirname("foo"), ".")
        chk_eq(path_dirname("foo/"), ".")
        chk_eq(path_dirname("/foo"), "/")
        chk_eq(path_dirname("/foo///"), "/")
        chk_eq(path_dirname("///foo///"), "/")
        chk_eq(path_dirname("a/b"), "a")
        chk_eq(path_dirname("a//b/"), "a")
        chk_eq(path_dirname("/a/b/main.runelle"), "/a/b")

        // path_basename
        chk_eq(path_basename(""), "")
        chk_eq(path_basename("/"), "/")
        chk_eq(path_basename("///"), "/")
        chk_eq(path_basename("."), ".")
        chk_eq(path_basename(".."), "..")
        chk_eq(path_basename("foo"), "foo")
        chk_eq(path_basename("foo///"), "foo")
        chk_eq(path_basename("/a/b/main.runelle"), "main.runelle")

        // path_extname
        chk_eq(path_extname(""), "")
        chk_eq(path_extname("/"), "")
        chk_eq(path_extname("."), "")
        chk_eq(path_extname(".."), "")
        chk_eq(path_extname(".gitignore"), "")
        chk_eq(path_extname(".env.local"), ".local")
        chk_eq(path_extname("main.runelle"), ".runelle")
        chk_eq(path_extname("/a/b.dir/Makefile"), "")
        chk_eq(path_extname("/a/b.dir/archive.tar.gz"), ".gz")
        chk_eq(path_extname("dir/file.txt/"), ".txt")

        io_println("PATH_OK")
        return 0
      }
    `, [stdlibPath('str'), stdlibPath('io'), stdlibPath('path')]);
    const res = runBounded(exe, [], { cwd: tmp, env: cleanEnv });
    assert.equal(res.status, 0, `test_path exited ${res.status}: ${res.stderr.toString()}`);
    assert.equal(res.stdout.toString().trim(), 'PATH_OK');
  });

  test('4. stdlib/stage4/hash: FNV-1a32 & FIPS 180-4 SHA-256 verified bit-for-bit against NIST & Node crypto', () => {
    const exe = buildStage4('test_hash', `
      program
      fn main() -> Int {
        // FNV-1a32 reference vectors
        geis hash_fnv1a32("") == 0x811c9dc5
        geis hash_fnv1a32("a") == 0xe40c292c
        geis hash_fnv1a32("foobar") == 0xbf9cf968
        // Overflow-free u32_add edge cases
        geis u32_add(0x7fffffff, 1) == -2147483648
        geis u32_add(0xffffffff, 1) == 0
        geis u32_add(0x80000000, 0x80000000) == 0

        // Hash input file passed via argv[1] and print sha256_hex
        geis io_argc() == 2
        let path_h = io_argv(1)
        let data = io_file_read(path_h)
        geis data > 0
        let hex = sha256_hex(data)
        let raw = sha256_bytes(data)
        geis str_len(hex) == 64 && str_len(raw) == 32
        io_println(hex)
        str_free(raw)
        str_free(hex)
        str_free(data)
        str_free(path_h)
        return 0
      }
    `, [stdlibPath('str'), stdlibPath('io'), stdlibPath('hash')]);
    assertCleanElfExe(exe, cleanEnv);

    // Exact NIST FIPS 180-4 vectors + boundary lengths (0, 3, 55, 56, 63, 64, 65, 127, 128, 129, 1000, 4096) + binary 0x00..0xff
    const vectors = [
      ['empty', Buffer.from('')],
      ['nist_abc', Buffer.from('abc')],
      ['nist_56', Buffer.from('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')],
      ['len_55', Buffer.from('a'.repeat(55))],
      ['len_56', Buffer.from('b'.repeat(56))],
      ['len_63', Buffer.from('c'.repeat(63))],
      ['len_64', Buffer.from('d'.repeat(64))],
      ['len_65', Buffer.from('e'.repeat(65))],
      ['len_127', Buffer.from('f'.repeat(127))],
      ['len_128', Buffer.from('g'.repeat(128))],
      ['len_129', Buffer.from('h'.repeat(129))],
      ['len_1000', Buffer.from('RunelleStage4SHA256!'.repeat(50))],
      ['len_4096', Buffer.from('0123456789abcdef'.repeat(256))],
      ['all_256_bytes', Buffer.from(Array.from({ length: 256 }, (_, i) => i))],
    ];

    // Confirm known NIST hex strings explicitly
    assert.equal(sha(vectors[0][1]), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    assert.equal(sha(vectors[1][1]), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    assert.equal(sha(vectors[2][1]), '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');

    for (const [label, buf] of vectors) {
      const fpath = path.join(tmp, `sha_${label}.bin`);
      fs.writeFileSync(fpath, buf);
      const res = runBounded(exe, [fpath], { cwd: tmp, env: cleanEnv });
      assert.equal(res.status, 0, `sha256(${label}) exited ${res.status}: ${res.stderr.toString()}`);
      const got = res.stdout.toString().trim();
      const want = sha(buf);
      assert.equal(got, want, `SHA-256 mismatch on ${label} (${buf.length} B): got ${got}, want ${want}`);
    }
  });

  test('5. stdlib/stage4/json_dom: parse, query, mutate, canonical stringify round-trip, malformed rejection & spell syntax', () => {
    const exe = buildStage4('test_json_dom', `
      // Verify spell-like syntax interoperability with all 4 new stdlib modules too!
      system
      art chk_err(src: Int) -> Int {
        bind v = json_parse(src)
        geis json_is_err(v) == 1
        geis jval_kind(v) == JSON_ERR
        geis str_len(json_err_msg(v)) > 0
        geis json_err_pos(v) >= 0
        jval_free(v)
        return 0
      }

      art main() -> Int {
        bind input = " { \\"z\\": [1, -2147483648, 2147483647, 0, -0, true, false, null, \\"esc:\\\\\\"\\\\\\\\\\\\/\\\\b\\\\f\\\\n\\\\r\\\\t\\\\u0041\\"], \\"a\\": { \\"k2\\": \\"v2\\", \\"k1\\": [10, 20] } } "
        bind doc = json_parse(input)
        geis json_is_err(doc) == 0
        geis jval_kind(doc) == JSON_OBJ
        geis jobj_len(doc) == 2
        geis jobj_has(doc, "a") == 1 && jobj_has(doc, "z") == 1 && jobj_has(doc, "nope") == 0

        bind keys = jobj_keys(doc)
        geis vec_len(keys) == 2

        bind z_arr = jobj_get(doc, "z")
        geis jval_kind(z_arr) == JSON_ARR && jarr_len(z_arr) == 9
        geis jval_as_int(jarr_get(z_arr, 0)) == 1
        geis jval_as_int(jarr_get(z_arr, 1)) == -2147483648
        geis jval_as_int(jarr_get(z_arr, 2)) == 2147483647
        geis jval_as_int(jarr_get(z_arr, 3)) == 0
        geis jval_as_int(jarr_get(z_arr, 4)) == 0
        geis jval_as_bool(jarr_get(z_arr, 5)) == 1
        geis jval_as_bool(jarr_get(z_arr, 6)) == 0
        geis jval_kind(jarr_get(z_arr, 7)) == JSON_NULL
        bind esc_s = jval_as_str(jarr_get(z_arr, 8))
        geis str_len(esc_s) == 13

        // Mutate existing object and build new nested structure
        bind built = jobj_new()
        jobj_set(built, "b", jval_bool(1))
        jobj_set(built, "a", jval_str("first"))
        jobj_set(built, "a", jval_str("updated"))
        jobj_set(built, "n", jval_null())
        bind arr = jarr_new()
        jarr_push(arr, jval_int(-42))
        jarr_push(arr, jval_int(99))
        jobj_set(built, "arr", arr)
        jobj_set(doc, "m", built)

        // Canonical stringify + round-trip parity
        bind s1 = json_stringify(doc)
        bind doc2 = json_parse(s1)
        geis json_is_err(doc2) == 0
        bind s2 = json_stringify(doc2)
        geis str_eq(s1, s2) == 1
        io_println(s1)

        // Malformed JSON rejection (must return JSON_ERR, never trap)
        invoke chk_err("")
        invoke chk_err("   ")
        invoke chk_err("{")
        invoke chk_err("[1, 2")
        invoke chk_err("[1,]")
        invoke chk_err("{\\"a\\": 1,}")
        invoke chk_err("{\\"a\\" 1}")
        invoke chk_err("{1: 2}")
        invoke chk_err("01")
        invoke chk_err("-01")
        invoke chk_err("2147483648")
        invoke chk_err("-2147483649")
        invoke chk_err("1.5")
        invoke chk_err("1e4")
        invoke chk_err("tru")
        invoke chk_err("fals")
        invoke chk_err("nul")
        invoke chk_err("true false")
        invoke chk_err("\\"unterminated")
        invoke chk_err("\\"bad\\\\q\\"")
        invoke chk_err("\\"bad\\\\u123z\\"")
        invoke chk_err("\\"raw\\nnewline\\"")

        // Excessive nesting (> 64) rejected cleanly
        bind deep_b = buf_new()
        bind mut i = 0
        while i < 70 { buf_push_byte(deep_b, 91) set i = i + 1 }
        set i = 0
        while i < 70 { buf_push_byte(deep_b, 93) set i = i + 1 }
        bind deep_s = buf_to_str(deep_b)
        invoke chk_err(deep_s)
        str_free(deep_s)
        buf_free(deep_b)

        jval_free(doc)
        jval_free(doc2)
        str_free(s1)
        str_free(s2)
        return 0
      }
    `, [stdlibPath('vec'), stdlibPath('str'), stdlibPath('hashmap'), stdlibPath('io'), stdlibPath('buf'), stdlibPath('json_dom')]);
    const res = runBounded(exe, [], { cwd: tmp, env: cleanEnv });
    assert.equal(res.status, 0, `test_json_dom exited ${res.status}: ${res.stderr.toString()}`);
    const outJson = res.stdout.toString().trim();
    const parsed = JSON.parse(outJson);
    assert.deepEqual(parsed, {
      a: { k1: [10, 20], k2: 'v2' },
      m: { a: 'updated', arr: [-42, 99], b: true, n: null },
      z: [1, -2147483648, 2147483647, 0, 0, true, false, null, 'esc:"\\/\b\f\n\r\tA'],
    });
    // Canonical key ordering check: "a" before "m" before "z", and inside "m": "a","arr","b","n"
    assert(outJson.indexOf('"a":') < outJson.indexOf('"m":'));
    assert(outJson.indexOf('"m":') < outJson.indexOf('"z":'));
  });

  test('6. Unified CLI runelle-stage4.sh init (standard + spell), lock, verify-lock, build, run, test under poison shims', () => {
    for (const [dirName, projName, extra] of [
      ['proj_std', 'hello_std', []],
      ['proj_spell', 'hello_spell', ['--spell']],
    ]) {
      const projDir = path.join(tmp, dirName);
      // Test auto-build of runelle-pkg on proj_spell by omitting --pkg-bin!
      const omitPkgBin = extra.length > 0;
      const rInit = cli(['init', projDir, projName, ...extra], { omitPkgBin });
      assert.equal(rInit.status, 0, `init failed: ${rInit.stderr.toString()}`);
      assert(fs.existsSync(path.join(projDir, 'runelle.pkg')));
      assert(fs.existsSync(path.join(projDir, 'src', 'main.runelle')));
      assert(fs.existsSync(path.join(projDir, 'tests', 'main_test.runelle')));

      const rLock = cli(['lock', projDir]);
      assert.equal(rLock.status, 0, `lock failed: ${rLock.stderr.toString()}`);
      assert(fs.existsSync(path.join(projDir, 'runelle.lock')));

      const rVer = cli(['verify-lock', projDir]);
      assert.equal(rVer.status, 0, `verify-lock failed: ${rVer.stderr.toString()}`);

      const outBin = path.join(tmp, `${projName}_bin`);
      const rBuild = cli(['build', projDir, '-o', outBin]);
      assert.equal(rBuild.status, 0, `build failed: ${rBuild.stderr.toString()}`);
      assertCleanElfExe(outBin, cleanEnv);

      const rRun = cli(['run', projDir]);
      assert.equal(rRun.status, 0, `run failed: ${rRun.stderr.toString()}`);
      assert.equal(rRun.stdout.toString().trim(), `hello from ${projName}`);

      const rTest = cli(['test', projDir]);
      assert.equal(rTest.status, 0, `test failed: ${rTest.stderr.toString()}`);
      assert.match(rTest.stdout.toString(), /1\/1 passed/);
    }
  });

  test('7. Full multi-package DAG (app -> lib_a -> lib_b + diamond + new stdlib): resolve, lock vs sha256sum, tamper/drift/cycle detection, build, run, test', () => {
    const ws = path.join(tmp, 'dag_ws');
    const libBDir = path.join(ws, 'lib_b');
    const libADir = path.join(ws, 'lib_a');
    const appDir = path.join(ws, 'app');
    fs.mkdirSync(path.join(libBDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(libADir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(appDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(appDir, 'tests'), { recursive: true });

    // lib_b: uses buf + path + hash
    fs.writeFileSync(path.join(libBDir, 'runelle.pkg'), [
      'name = lib_b',
      'version = 0.2.0',
      `lib ${stdlibPath('mem')}`,
      `lib ${stdlibPath('vec')}`,
      `lib ${stdlibPath('str')}`,
      `lib ${stdlibPath('hashmap')}`,
      `lib ${stdlibPath('io')}`,
      `lib ${stdlibPath('buf')}`,
      `lib ${stdlibPath('path')}`,
      `lib ${stdlibPath('hash')}`,
      'lib src/b_core.runelle',
      '',
    ].join('\n'));
    fs.writeFileSync(path.join(libBDir, 'src', 'b_core.runelle'), `
      module lib_b
      export fn lib_b_tag(dir_h: Int, leaf_h: Int) -> Int {
        let joined = path_join(dir_h, leaf_h)
        let digest = sha256_hex(joined)
        let b = buf_new()
        buf_push_str(b, joined)
        buf_push_byte(b, 58)
        buf_push_slice(b, digest, 0, 12)
        let out = buf_to_str(b)
        buf_free(b)
        str_free(digest)
        str_free(joined)
        return out
      }
    `);

    // lib_a: depends on lib_b and adds json_dom (also re-lists str.runelle to test dedup!)
    fs.writeFileSync(path.join(libADir, 'runelle.pkg'), [
      'name = lib_a',
      'version = 0.3.0',
      'dep lib_b ../lib_b',
      `lib ${stdlibPath('str')}`,
      `lib ${stdlibPath('json_dom')}`,
      'lib src/a_json.runelle',
      '',
    ].join('\n'));
    fs.writeFileSync(path.join(libADir, 'src', 'a_json.runelle'), `
      module lib_a
      export fn lib_a_wrap_json(tag_h: Int, count: Int) -> Int {
        let obj = jobj_new()
        jobj_set(obj, "tag", jval_str(tag_h))
        jobj_set(obj, "count", jval_int(count))
        let out = json_stringify(obj)
        jval_free(obj)
        return out
      }
    `);

    // app: depends on lib_a AND lib_b (diamond DAG!) + own entry + 2 tests
    fs.writeFileSync(path.join(appDir, 'runelle.pkg'), [
      'name = dag_app',
      'version = 1.0.0',
      'entry = src/main.runelle',
      'dep lib_a ../lib_a',
      'dep lib_b ../lib_b',
      'test tests/dag_test.runelle',
      'test tests/spell_test.runelle',
      '',
    ].join('\n'));
    fs.writeFileSync(path.join(appDir, 'src', 'main.runelle'), `
      program
      fn main() -> Int {
        let arg1 = if io_argc() > 1 { io_argv(1) } else { str_from_lit("default") }
        let arg2 = if io_argc() > 2 { io_argv(2) } else { str_from_lit("item") }
        let tag = lib_b_tag(arg1, arg2)
        let js = lib_a_wrap_json(tag, io_argc() - 1)
        let reparsed = json_parse(js)
        geis json_is_err(reparsed) == 0
        let canon = json_stringify(reparsed)
        io_println(canon)
        str_free(canon)
        jval_free(reparsed)
        str_free(js)
        str_free(tag)
        str_free(arg1)
        str_free(arg2)
        return 0
      }
    `);
    fs.writeFileSync(path.join(appDir, 'tests', 'dag_test.runelle'), `
      program
      fn main() -> Int {
        let t = lib_b_tag("/pkg/a", "../b/mod.runelle")
        let j = lib_a_wrap_json(t, 7)
        let d = json_parse(j)
        geis json_is_err(d) == 0
        geis jval_as_int(jobj_get(d, "count")) == 7
        geis str_eq(jval_as_str(jobj_get(d, "tag")), t) == 1
        jval_free(d)
        str_free(j)
        str_free(t)
        return 0
      }
    `);
    fs.writeFileSync(path.join(appDir, 'tests', 'spell_test.runelle'), `
      system
      art main() -> Int {
        bind p = path_normalize("/x//y/../z")
        geis str_eq(p, "/x/z") == 1
        bind h = sha256_hex(p)
        geis str_len(h) == 64
        str_free(h)
        str_free(p)
        return 0
      }
    `);

    // 7a. resolve: check topological ordering (b_core before a_json, dedup str.runelle, ENTRY last)
    const rRes = cli(['resolve', appDir]);
    assert.equal(rRes.status, 0, `resolve failed: ${rRes.stderr.toString()}`);
    const planLines = rRes.stdout.toString().trim().split('\n');
    const idxB = planLines.findIndex(l => l.endsWith('b_core.runelle'));
    const idxA = planLines.findIndex(l => l.endsWith('a_json.runelle'));
    const idxEntry = planLines.findIndex(l => l.startsWith('ENTRY '));
    assert(idxB >= 0 && idxA > idxB, `expected b_core before a_json in:\n${planLines.join('\n')}`);
    assert.equal(idxEntry, planLines.length - 1, 'ENTRY must be last line');
    const strCount = planLines.filter(l => l.endsWith('/str.runelle')).length;
    assert.equal(strCount, 1, 'shared stdlib/stage4/str.runelle must be deduplicated to 1 LIB entry');

    // 7b. verify-lock before lock must exit 2
    assert.equal(cli(['verify-lock', appDir]).status, 2, 'verify-lock without lockfile must exit 2');

    // 7c. lock: verify EVERY SHA-256 entry in runelle.lock matches host sha256sum bit-for-bit!
    const rLock = cli(['lock', appDir]);
    assert.equal(rLock.status, 0, `lock failed: ${rLock.stderr.toString()}`);
    const lockPath = path.join(appDir, 'runelle.lock');
    const origLockText = fs.readFileSync(lockPath, 'utf8');
    const lockLines = origLockText.trim().split('\n');
    assert.equal(lockLines[0], '# runelle.lock v1');
    const dataLines = lockLines.slice(1);
    assert(dataLines.length >= 14, `expected >= 14 locked files in DAG, got ${dataLines.length}`);
    for (const line of dataLines) {
      const m = /^(manifest|lib|entry|test) ([0-9a-f]{64}) (.+)$/.exec(line);
      assert(m, `malformed lock line: ${line}`);
      const [, , gotHex, filePath] = m;
      const hostOut = execFileSync('sha256sum', [filePath], { encoding: 'utf8', env: cleanEnv, timeout: 10000 });
      const hostHex = hostOut.trim().split(/\s+/)[0];
      assert.equal(gotHex, hostHex, `runelle.lock SHA-256 mismatch vs host sha256sum for ${filePath}`);
    }

    // 7d. verify-lock PASS
    const rVerOk = cli(['verify-lock', appDir]);
    assert.equal(rVerOk.status, 0, `verify-lock failed: ${rVerOk.stderr.toString()}`);

    // 7e. Tamper detection: modify 1 byte in transitive dependency lib_b -> exit 2!
    const bCorePath = path.join(libBDir, 'src', 'b_core.runelle');
    const origBCore = fs.readFileSync(bCorePath);
    fs.writeFileSync(bCorePath, Buffer.concat([origBCore, Buffer.from(' ')]));
    const rTamper = cli(['verify-lock', appDir]);
    assert.equal(rTamper.status, 2, `expected exit 2 on 1-byte tamper, got ${rTamper.status}`);
    assert.match(rTamper.stderr.toString(), /lockfile mismatch/);
    fs.writeFileSync(bCorePath, origBCore);
    assert.equal(cli(['verify-lock', appDir]).status, 0, 'verify-lock should pass after restoring file');

    // 7f. Deletion detection: delete transitive source file -> verify-lock exits 2!
    fs.rmSync(bCorePath);
    assert.equal(cli(['verify-lock', appDir]).status, 2, 'verify-lock must exit 2 when a locked file is deleted');
    fs.writeFileSync(bCorePath, origBCore);
    assert.equal(cli(['verify-lock', appDir]).status, 0);

    // 7g. Lockfile corruption & graph drift detection -> exit 2!
    fs.writeFileSync(lockPath, `${origLockText}lib ${'0'.repeat(64)} /fake/extra.runelle\n`);
    assert.equal(cli(['verify-lock', appDir]).status, 2, 'verify-lock must exit 2 on extra lockfile line');
    fs.writeFileSync(lockPath, origLockText);

    const extraTest = path.join(appDir, 'tests', 'drift_test.runelle');
    fs.writeFileSync(extraTest, 'program\nfn main()->Int { return 0 }\n');
    const appMfPath = path.join(appDir, 'runelle.pkg');
    const origAppMf = fs.readFileSync(appMfPath, 'utf8');
    fs.writeFileSync(appMfPath, `${origAppMf}test tests/drift_test.runelle\n`);
    const rDrift = cli(['verify-lock', appDir]);
    assert.equal(rDrift.status, 2, `expected exit 2 on graph drift, got ${rDrift.status}`);
    fs.writeFileSync(appMfPath, origAppMf);
    fs.rmSync(extraTest);
    assert.equal(cli(['verify-lock', appDir]).status, 0);

    // 7h. build (both explicit -o and default target/<name>) & run with CLI args + ELF hygiene
    const dagOut = path.join(tmp, 'dag_app_bin');
    const rBuild = cli(['build', appDir, '-o', dagOut]);
    assert.equal(rBuild.status, 0, `dag build failed: ${rBuild.stderr.toString()}`);
    assertCleanElfExe(dagOut, cleanEnv);

    const rBuildDef = cli(['build', appDir]);
    assert.equal(rBuildDef.status, 0, `default build failed: ${rBuildDef.stderr.toString()}`);
    assertCleanElfExe(path.join(appDir, 'target', 'app'), cleanEnv);

    const rRun = cli(['run', appDir, '--', '/work/src', '../out/file.runelle']);
    assert.equal(rRun.status, 0, `dag run failed: ${rRun.stderr.toString()}`);
    const expectedPath = '/work/out/file.runelle';
    const expectedTag = `${expectedPath}:${sha(Buffer.from(expectedPath)).slice(0, 12)}`;
    assert.equal(rRun.stdout.toString().trim(), JSON.stringify({ count: 2, tag: expectedTag }));

    // 7i. test (2 passing tests -> exit 0, then 1 failing test -> non-zero!)
    const rTest = cli(['test', appDir]);
    assert.equal(rTest.status, 0, `dag test failed: ${rTest.stderr.toString()}`);
    assert.match(rTest.stdout.toString(), /2\/2 passed/);

    const failTest = path.join(appDir, 'tests', 'fail_test.runelle');
    fs.writeFileSync(failTest, 'program\nfn main()->Int { geis 1 == 2\n return 0 }\n');
    fs.writeFileSync(appMfPath, `${origAppMf}test tests/fail_test.runelle\n`);
    const rFailTest = cli(['test', appDir]);
    assert.notEqual(rFailTest.status, 0, 'failing test must exit non-zero');
    fs.writeFileSync(appMfPath, origAppMf);
    fs.rmSync(failTest);

    // 7j. Cycle detection (A -> B -> A, relative '.', and self-cycle A -> A) -> exit 2!
    const cycWs = path.join(tmp, 'cycle_ws');
    const cycA = path.join(cycWs, 'cyc_a');
    const cycB = path.join(cycWs, 'cyc_b');
    const cycSelf = path.join(cycWs, 'cyc_self');
    fs.mkdirSync(cycA, { recursive: true });
    fs.mkdirSync(cycB, { recursive: true });
    fs.mkdirSync(cycSelf, { recursive: true });
    fs.writeFileSync(path.join(cycA, 'main.runelle'), 'program\nfn main()->Int { return 0 }\n');
    fs.writeFileSync(path.join(cycA, 'runelle.pkg'), 'name = cyc_a\nversion = 0.1.0\nentry = main.runelle\ndep cyc_b ../cyc_b\n');
    fs.writeFileSync(path.join(cycB, 'runelle.pkg'), 'name = cyc_b\nversion = 0.1.0\ndep cyc_a ../cyc_a\n');
    fs.writeFileSync(path.join(cycSelf, 'main.runelle'), 'program\nfn main()->Int { return 0 }\n');
    fs.writeFileSync(path.join(cycSelf, 'runelle.pkg'), 'name = cyc_self\nversion = 0.1.0\nentry = main.runelle\ndep cyc_self .\n');

    const rCyc2 = cli(['resolve', cycA]);
    assert.equal(rCyc2.status, 2, `2-node cycle must exit 2, got ${rCyc2.status}`);
    assert.match(rCyc2.stderr.toString(), /cycle/i);

    // Also test direct runelle-pkg invocation with relative '.' inside cycA
    const rCycDot = runBounded(pkgExe, ['resolve', '.'], { cwd: cycA, env: cleanEnv });
    assert.equal(rCycDot.status, 2, `relative '.' cycle must exit 2, got ${rCycDot.status}`);
    assert.match(rCycDot.stderr.toString(), /cycle/i);

    const rCycSelf = cli(['resolve', cycSelf]);
    assert.equal(rCycSelf.status, 2, `self-cycle must exit 2, got ${rCycSelf.status}`);
    assert.match(rCycSelf.stderr.toString(), /cycle/i);

    // 7k. Missing file, missing manifest, and dependency name mismatch -> exit 2!
    const missDir = path.join(tmp, 'missing_pkg');
    fs.mkdirSync(missDir, { recursive: true });
    fs.writeFileSync(path.join(missDir, 'runelle.pkg'), 'name = broken\nversion = 0.1.0\nentry = does_not_exist.runelle\n');
    const rMissFile = cli(['resolve', missDir]);
    assert.equal(rMissFile.status, 2, `missing entry must exit 2, got ${rMissFile.status}`);
    const rMissMf = cli(['resolve', path.join(tmp, 'no_such_dir')]);
    assert.equal(rMissMf.status, 2, `missing manifest must exit 2, got ${rMissMf.status}`);

    const badDepDir = path.join(tmp, 'bad_dep_pkg');
    fs.mkdirSync(badDepDir, { recursive: true });
    fs.writeFileSync(path.join(badDepDir, 'main.runelle'), 'program\nfn main()->Int { return 0 }\n');
    fs.writeFileSync(path.join(badDepDir, 'runelle.pkg'), `name = bad_dep\nversion = 0.1.0\nentry = main.runelle\ndep wrong_name ${libBDir}\n`);
    const rBadDep = cli(['resolve', badDepDir]);
    assert.equal(rBadDep.status, 2, `dep name mismatch must exit 2, got ${rBadDep.status}`);
  });

  test('8. Guardrails: tools/macos/SHA256SUMS 73/73 PASS, untouched core Stage-4 pins, zero hardcoded paths', () => {
    execFileSync('sha256sum', ['--quiet', '-c', 'tools/macos/SHA256SUMS'], {
      cwd: REPO_ROOT,
      env: cleanEnv,
      timeout: 15000,
    });
    // Existing Stage-4 compiler & runtime remain completely untouched
    assert.equal(
      sha(fs.readFileSync(path.join(STAGE4_DIR, 'runellec4.runelle'))),
      '02a2a31ee69d527eb3805a7ff1c91acfc27fd652d1eaaab4010b34635fb6fa18'
    );
    assert.equal(
      sha(fs.readFileSync(RT4_SRC_PATH)),
      'c59cd5da3b3f3e22832dd0ca3beeca43e6f51c52d9242e54e68e8448a6f7835d'
    );
    // Zero hardcoded home or worktree paths in all new deliverables
    const deliverables = [
      stdlibPath('buf'),
      stdlibPath('path'),
      stdlibPath('hash'),
      stdlibPath('json_dom'),
      PKG_SRC_PATH,
      STAGE4_CLI_SH,
      path.join(STAGE4_DIR, 'STAGE4_PKG.md'),
      __filename,
    ];
    const forbiddenRe = [
      /\/home\/[A-Za-z0-9_.-]+\//,
      new RegExp(['runelle', 'worktrees/'].join('-')),
    ];
    for (const f of deliverables) {
      assert(fs.existsSync(f), `missing deliverable: ${f}`);
      const content = fs.readFileSync(f, 'utf8');
      for (const re of forbiddenRe) {
        assert(!re.test(content), `${f} contains forbidden path reference matching ${re}`);
      }
    }
  });
});
