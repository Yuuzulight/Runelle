'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFile, execFileSync, spawnSync } = require('node:child_process');

const STAGE4_DIR = __dirname;
const REPO_ROOT = path.resolve(STAGE4_DIR, '../../../..');
const STDLIB_S4 = path.join(REPO_ROOT, 'stdlib/stage4');
const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));
const PREFIX = process.env.RUNELLE_HOME || path.join(os.homedir(), '.local', 'runelle');
const BIN_DIR = process.env.RUNELLE_BIN_DIR || path.join(PREFIX, 'bin');

const RT4_C = path.join(STAGE4_DIR, 'runtime-stage4.c');
const RT_SYS64_C = path.join(STAGE4_DIR, 'runtime-stage4-sys64.c');
const RT_SCALAR_C = path.join(STAGE4_DIR, 'runtime-stage4-scalar.c');
const RT_ECOSYS_C = path.join(STAGE4_DIR, 'runtime-stage4-ecosys.c');
const RT_CLI_C = path.join(STAGE4_DIR, 'runtime-stage4-cli.c');
const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin:/usr/local/bin', LC_ALL: 'C', TZ: 'UTC' };

function stdlib(name) {
  return fs.readFileSync(path.join(STDLIB_S4, `${name}.runelle`), 'utf8');
}

function execFileAsync(exe, args, opts) {
  return new Promise((resolve, reject) => {
    execFile(exe, args, opts, (err, stdout, stderr) => {
      if (err && typeof err.code !== 'number') return reject(err);
      resolve({ status: err ? err.code : 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

test.describe('Runelle 1.2 Ecosystem, Scalar Types, 16-Param ABI, Wrapping Ops & Pkg Build', { skip: SKIP }, () => {
  let tmp;
  let rt4Obj;
  let sys64Obj;
  let scalarObj;
  let ecosysObj;
  let cliObj;
  let rc4OptBin;
  let rc4Win64Bin;
  let rc4Arm64Bin;
  let rc4WasmBin;
  let rc4FrontBin;
  let pkgBin;

  function compileFront(src) {
    return spawnSync(rc4FrontBin, [], { input: src, maxBuffer: 16 << 20, timeout: 15000 });
  }

  function buildExe(name, libs, entrySrc, opts = {}) {
    const combined = libs.join('\n') + '\n' + entrySrc + '\n';
    let s4Src = combined;
    if (opts.front) {
      const fr = compileFront(combined);
      assert.equal(fr.status, 0, `front ${name} failed: ${(fr.stderr || '').toString()}`);
      s4Src = fr.stdout.toString('utf8');
    }
    const comp = spawnSync(opts.compiler || rc4OptBin, opts.compilerArgs || [], {
      input: s4Src,
      maxBuffer: 32 << 20,
      timeout: 20000,
    });
    assert.equal(comp.status, 0, `compile ${name} failed: ${(comp.stderr || '').toString()}`);
    const objPath = path.join(tmp, `${name}.o`);
    fs.writeFileSync(objPath, comp.stdout);
    if (opts.objOnly) return { objPath, buf: comp.stdout };

    const exePath = path.join(tmp, name);
    const linkObjs = [rt4Obj, ...(opts.extraObjs || []), objPath];
    const linkArgs = [...linkObjs, ...(opts.ldflags || []), '-Wl,-z,noexecstack', '-o', exePath];
    execFileSync('cc', linkArgs, { env: CLEAN_ENV, timeout: 20000 });
    return { exePath, objPath };
  }

  function compileAndRun(name, libs, entrySrc, opts = {}) {
    const built = buildExe(name, libs, entrySrc, opts);
    if (opts.objOnly) return built;
    const run = spawnSync(built.exePath, opts.args || [], { env: CLEAN_ENV, timeout: 15000 });
    assert.equal(run.status, opts.expectExit ?? 0, `run ${name} exit ${run.status}: stderr=${run.stderr.toString()} stdout=${run.stdout.toString()}`);
    return { exePath: built.exePath, stdout: run.stdout.toString('utf8'), stderr: run.stderr.toString('utf8') };
  }

  test.before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s4-ecosys-test-'));
    rt4Obj = path.join(tmp, 'rt4.o');
    sys64Obj = path.join(tmp, 'sys64.o');
    scalarObj = path.join(tmp, 'scalar.o');
    ecosysObj = path.join(tmp, 'ecosys.o');
    cliObj = path.join(tmp, 'cli.o');
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT4_C, '-o', rt4Obj], { env: CLEAN_ENV });
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT_SYS64_C, '-o', sys64Obj], { env: CLEAN_ENV });
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT_SCALAR_C, '-o', scalarObj], { env: CLEAN_ENV });
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-pthread', '-c', RT_ECOSYS_C, '-o', ecosysObj], { env: CLEAN_ENV });
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT_CLI_C, '-o', cliObj], { env: CLEAN_ENV });

    rc4OptBin = path.join(BIN_DIR, 'rc4opt_3');
    rc4Win64Bin = path.join(BIN_DIR, 'rc4-win64');
    rc4Arm64Bin = path.join(BIN_DIR, 'rc4-arm64');
    rc4WasmBin = path.join(BIN_DIR, 'runellec4-wasm');
    rc4FrontBin = path.join(BIN_DIR, 'runellec4-front');
    pkgBin = path.join(BIN_DIR, 'runelle-pkg');

    const bootPrefix = path.join(tmp, 'boot');
    const bootBin = path.join(bootPrefix, 'bin');
    const compileTool = (compiler, srcPath, outPath, extraObjs = [], libs = []) => {
      const inputBuf = Buffer.concat([
        ...libs.map(l => Buffer.concat([fs.readFileSync(path.join(STDLIB_S4, `${l}.runelle`)), Buffer.from('\n')])),
        fs.readFileSync(srcPath),
      ]);
      const comp = spawnSync(compiler, [], { input: inputBuf, maxBuffer: 32 << 20, timeout: 60000 });
      assert.equal(comp.status, 0, `compile ${path.basename(srcPath)} failed: ${(comp.stderr || '').toString()}`);
      const objPath = `${outPath}.o`;
      fs.writeFileSync(objPath, comp.stdout);
      execFileSync('cc', [rt4Obj, ...extraObjs, objPath, '-Wl,-z,noexecstack', '-o', outPath], { env: CLEAN_ENV, timeout: 30000 });
      fs.unlinkSync(objPath);
      return outPath;
    };
    const pkgLibs = ['mem', 'vec', 'str', 'hashmap', 'io', 'buf', 'path', 'hash'];
    const stageBootRuntimes = () => {
      fs.copyFileSync(rt4Obj, path.join(bootBin, 'runtime-stage4.o'));
      fs.copyFileSync(sys64Obj, path.join(bootBin, 'runtime-stage4-sys64.o'));
      fs.copyFileSync(scalarObj, path.join(bootBin, 'runtime-stage4-scalar.o'));
      fs.copyFileSync(ecosysObj, path.join(bootBin, 'runtime-stage4-ecosys.o'));
      fs.copyFileSync(cliObj, path.join(bootBin, 'runtime-stage4-cli.o'));
      fs.mkdirSync(path.join(bootPrefix, 'stdlib'), { recursive: true });
      const stdLink = path.join(bootPrefix, 'stdlib', 'stage4');
      if (!fs.existsSync(stdLink)) fs.symlinkSync(STDLIB_S4, stdLink);
    };

    if (!fs.existsSync(rc4OptBin)) {
      fs.mkdirSync(bootBin, { recursive: true });
      const boot = bootstrapStage4Compilers(path.join(tmp, 's4-boot'), ['linux-x64', 'win64-coff', 'arm64-elf']);
      rc4OptBin = compileTool(boot['linux-x64'], path.join(STAGE4_DIR, 'runellec4-opt.runelle'), path.join(bootBin, 'rc4opt_3'));
      rc4Win64Bin = path.join(bootBin, 'rc4-win64');
      fs.copyFileSync(boot['win64-coff'], rc4Win64Bin);
      rc4Arm64Bin = path.join(bootBin, 'rc4-arm64');
      fs.copyFileSync(boot['arm64-elf'], rc4Arm64Bin);
      rc4WasmBin = compileTool(rc4OptBin, path.join(STAGE4_DIR, 'runellec4-wasm.runelle'), path.join(bootBin, 'runellec4-wasm'));
      rc4FrontBin = compileTool(rc4OptBin, path.join(STAGE4_DIR, 'runellec4-front.runelle'), path.join(bootBin, 'runellec4-front'));
      pkgBin = compileTool(rc4OptBin, path.join(STAGE4_DIR, 'runelle-pkg.runelle'), path.join(bootBin, 'runelle-pkg'), [cliObj], pkgLibs);
      stageBootRuntimes();
    } else if (!fs.existsSync(rc4Win64Bin) || !fs.existsSync(rc4Arm64Bin) || !fs.existsSync(rc4WasmBin) || !fs.existsSync(rc4FrontBin) || !fs.existsSync(pkgBin)) {
      fs.mkdirSync(bootBin, { recursive: true });
      if (!fs.existsSync(rc4Win64Bin)) {
        rc4Win64Bin = compileTool(rc4OptBin, path.join(STAGE4_DIR, 'runellec4-win64.runelle'), path.join(bootBin, 'rc4-win64'));
      }
      if (!fs.existsSync(rc4Arm64Bin)) {
        rc4Arm64Bin = compileTool(rc4OptBin, path.join(STAGE4_DIR, 'runellec4-arm64.runelle'), path.join(bootBin, 'rc4-arm64'));
      }
      if (!fs.existsSync(rc4WasmBin)) {
        rc4WasmBin = compileTool(rc4OptBin, path.join(STAGE4_DIR, 'runellec4-wasm.runelle'), path.join(bootBin, 'runellec4-wasm'));
      }
      if (!fs.existsSync(rc4FrontBin)) {
        rc4FrontBin = compileTool(rc4OptBin, path.join(STAGE4_DIR, 'runellec4-front.runelle'), path.join(bootBin, 'runellec4-front'));
      }
      if (!fs.existsSync(pkgBin)) {
        pkgBin = compileTool(rc4OptBin, path.join(STAGE4_DIR, 'runelle-pkg.runelle'), path.join(bootBin, 'runelle-pkg'), [cliObj], pkgLibs);
        fs.copyFileSync(rc4OptBin, path.join(bootBin, 'rc4opt_3'));
        fs.copyFileSync(rc4FrontBin, path.join(bootBin, 'runellec4-front'));
        stageBootRuntimes();
      }
    }
  });

  test.after(() => {
    if (tmp && fs.existsSync(tmp)) fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('1. 10-, 12-, and 16-param user + extern C calls & cross-module forward calls', () => {
    const cSrc = path.join(tmp, 'ext16.c');
    const cObj = path.join(tmp, 'ext16.o');
    fs.writeFileSync(cSrc, `
      #include <stdint.h>
      int32_t c_sum16(int32_t a0,int32_t a1,int32_t a2,int32_t a3,int32_t a4,int32_t a5,int32_t a6,int32_t a7,
                      int32_t a8,int32_t a9,int32_t a10,int32_t a11,int32_t a12,int32_t a13,int32_t a14,int32_t a15) {
        return a0*1 + a1*2 + a2*3 + a3*4 + a4*5 + a5*6 + a6*7 + a7*8 +
               a8*9 + a9*10 + a10*11 + a11*12 + a12*13 + a13*14 + a14*15 + a15*16;
      }
      int32_t c_sum10(int32_t a0,int32_t a1,int32_t a2,int32_t a3,int32_t a4,
                      int32_t a5,int32_t a6,int32_t a7,int32_t a8,int32_t a9) {
        return a0 + a1 + a2 + a3 + a4 + a5 + a6 + a7 + a8 + a9;
      }
    `);
    execFileSync('cc', ['-std=c11', '-O2', '-c', cSrc, '-o', cObj], { env: CLEAN_ENV });

    const src = `
      module app
      extern fn c_sum10(a0: Int, a1: Int, a2: Int, a3: Int, a4: Int, a5: Int, a6: Int, a7: Int, a8: Int, a9: Int) -> Int
      extern fn c_sum16(a0: Int, a1: Int, a2: Int, a3: Int, a4: Int, a5: Int, a6: Int, a7: Int,
                        a8: Int, a9: Int, a10: Int, a11: Int, a12: Int, a13: Int, a14: Int, a15: Int) -> Int

      fn call_fwd(x: Int) -> Int {
        return later_mod.weighted12(x, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12)
      }

      fn sum16(a0: Int, a1: Int, a2: Int, a3: Int, a4: Int, a5: Int, a6: Int, a7: Int,
               a8: Int, a9: Int, a10: Int, a11: Int, a12: Int, a13: Int, a14: Int, a15: Int) -> Int {
        return a0 + a1 + a2 + a3 + a4 + a5 + a6 + a7 + a8 + a9 + a10 + a11 + a12 + a13 + a14 + a15
      }

      fn main() -> Int {
        let u16 = sum16(1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16)
        geis u16 == 136
        let e10 = c_sum10(1,2,3,4,5,6,7,8,9,10)
        geis e10 == 55
        let e16 = c_sum16(1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16)
        geis e16 == 1496
        let f12 = call_fwd(1)
        geis f12 == 78
        let s = str_from_i32(e16)
        io_println(s)
        str_free(s)
        return 0
      }

      module later_mod
      export fn weighted12(a0: Int, a1: Int, a2: Int, a3: Int, a4: Int, a5: Int,
                           a6: Int, a7: Int, a8: Int, a9: Int, a10: Int, a11: Int) -> Int {
        return a0 + a1 + a2 + a3 + a4 + a5 + a6 + a7 + a8 + a9 + a10 + a11
      }
    `;
    const res = compileAndRun('test_16param', [stdlib('str'), stdlib('io')], src, { extraObjs: [cObj] });
    assert.equal(res.stdout.trim(), '1496');

    // Also verify Win64 COFF and ARM64 ELF/Mach-O emit cleanly for 16-param + forward module calls
    const winObj = compileAndRun('test_16param_win64', [stdlib('str'), stdlib('io')], src, { compiler: rc4Win64Bin, objOnly: true });
    assert.equal(winObj.buf.readUInt16LE(0), 0x8664, 'Win64 COFF magic x64');
    const armElf = compileAndRun('test_16param_arm64_elf', [stdlib('str'), stdlib('io')], src, { compiler: rc4Arm64Bin, objOnly: true });
    assert.equal(armElf.buf.readUInt16LE(18), 0x00b7, 'ARM64 ELF e_machine');
    const armMac = compileAndRun('test_16param_arm64_macho', [stdlib('str'), stdlib('io')], src, { compiler: rc4Arm64Bin, compilerArgs: ['--format', 'macho'], objOnly: true });
    assert.equal(armMac.buf.readUInt32LE(0), 0xfeedfacf, 'ARM64 Mach-O magic');
  });

  test('2. Wrapping operators (+%, -%, *%) across x64, Win64, ARM64 ELF/Mach-O, and Wasm execution', async () => {
    const src = `
      program
      export fn wrap_test(a: Int, b: Int, c: Int) -> Int {
        let s = a +% b
        let d = s -% c
        return d *% 3
      }
      fn main() -> Int {
        let w1 = 2147483647 +% 1
        geis w1 == -2147483648
        let w2 = w1 -% 1
        geis w2 == 2147483647
        let w3 = 65536 *% 65536
        geis w3 == 0
        geis wrap_test(2147483647, 5, 4) == -2147483648 *% 3
        return 0
      }
    `;
    compileAndRun('test_wrap_x64', [], src);

    const winObj = compileAndRun('test_wrap_win64', [], src, { compiler: rc4Win64Bin, objOnly: true });
    assert.equal(winObj.buf.readUInt16LE(0), 0x8664);
    const armElf = compileAndRun('test_wrap_arm64_elf', [], src, { compiler: rc4Arm64Bin, objOnly: true });
    assert.equal(armElf.buf.readUInt16LE(18), 0x00b7);
    const armMac = compileAndRun('test_wrap_arm64_macho', [], src, { compiler: rc4Arm64Bin, compilerArgs: ['--format', 'macho'], objOnly: true });
    assert.equal(armMac.buf.readUInt32LE(0), 0xfeedfacf);

    const wasmComp = spawnSync(rc4WasmBin, [], { input: src, maxBuffer: 8 << 20, timeout: 15000 });
    assert.equal(wasmComp.status, 0, `wasm compile failed: ${wasmComp.stderr.toString()}`);
    assert.deepEqual([...wasmComp.stdout.subarray(0, 4)], [0x00, 0x61, 0x73, 0x6d]);
    const { instance } = await WebAssembly.instantiate(wasmComp.stdout, {
      env: {
        abort: (c) => { throw new Error(`wasm abort ${c}`); },
        read: () => -1,
        write: () => 0,
        get: () => 0,
        put: () => 0,
      },
    });
    assert.equal(instance.exports.main(), 0);
    assert.equal(instance.exports.wrap_test(2147483647, 5, 4) | 0, Math.imul(-2147483648 | 0, 3));
  });

  test('3. runellec4-front first-class u64, f32, f64 (Standard + Spell) and type-mismatch rejection', () => {
    const stdSrc = `
      program
      extern fn r4_f64_format(h: Int) -> String
      extern fn r4_f32_format_bits(bits: Int) -> String
      extern fn r4_u64_format(h: Int) -> String
      extern fn r4_print_h(h: Int) -> Int
      extern fn r4_write(b: Int) -> Int

      fn add_f64(a: f64, b: f64) -> f64 { return a + b }
      fn add_f32(a: f32, b: f32) -> f32 { return a + b }
      fn wrap_u64(a: u64, b: u64) -> u64 { return a +% b }

      fn main() -> Int {
        let p: f64 = add_f64(1.5, 2.25)
        let q: f64 = 0.1 + 0.2
        let n: f64 = -p
        let z: f64 = 0.0 / 0.0
        geis z != z
        geis !(z < 1.0)
        geis !(z <= 1.0)
        geis !(z > 1.0)
        geis !(z >= 1.0)
        geis p == 3.75
        geis n == -3.75

        let a32: f32 = 1.5f32
        let b32: f32 = 2.25
        let s32: f32 = add_f32(a32, b32)
        let z32: f32 = 0.0f32 / 0.0f32
        geis z32 != z32
        geis !(z32 <= 1.0f32)
        geis !(z32 >= 1.0f32)
        geis s32 == 3.75f32

        let umax: u64 = 18446744073709551615u64
        let uzero: u64 = wrap_u64(umax, 1u64)
        let uback: u64 = 0u64 -% 1u64
        let umul: u64 = 0x100000000u64 *% 0x100000000u64
        geis uzero == 0u64
        geis uback == umax
        geis umul == 0u64
        geis umax > 1u64

        r4_print_h(r4_f64_format(p))
        r4_write(32)
        r4_print_h(r4_f64_format(q))
        r4_write(32)
        r4_print_h(r4_f32_format_bits(s32))
        r4_write(32)
        r4_print_h(r4_u64_format(umax))
        r4_write(10)
        return 0
      }
    `;
    const rStd = compileAndRun('test_front_scalars_std', [], stdSrc, { front: true, extraObjs: [sys64Obj, scalarObj] });
    const parts = rStd.stdout.trim().split(' ');
    assert.equal(parts[0], '3.75');
    assert.equal(Number(parts[1]), 0.1 + 0.2);
    assert.equal(parts[2], '3.75');
    assert.equal(parts[3], '18446744073709551615');

    const spellSrc = `
      system
      extern art r4_f64_format(h: Int) -> String
      extern art r4_print_h(h: Int) -> Int
      extern art r4_write(b: Int) -> Int
      art main() -> Int {
        bind pi2: f64 = 3.141592653589793 * 2.0
        geis pi2 > 6.28
        geis pi2 < 6.29
        r4_print_h(r4_f64_format(pi2))
        r4_write(10)
        return 0
      }
    `;
    const rSpell = compileAndRun('test_front_scalars_spell', [], spellSrc, { front: true, extraObjs: [sys64Obj, scalarObj] });
    assert.ok(Math.abs(Number(rSpell.stdout.trim()) - Math.PI * 2) < 1e-12);

    // Negative typecheck: f64 passed to f32 parameter must fail
    const badRes = compileFront(`
      program
      fn take_f32(x: f32) -> f32 { return x }
      fn main() -> Int {
        let d: f64 = 1.5
        let _r = take_f32(d)
        return 0
      }
    `);
    assert.notEqual(badRes.status, 0, 'f64 -> f32 mismatch must be rejected');
  });

  test('4. Unified ecosys runtime & 4 stdlib modules (http_server, thread_pool, image_codec, font_ttf)', async () => {
    // 4a. Start a local Node HTTP server (plain + SSE) for http_cli_req verification
    const srv = http.createServer((req, res) => {
      if (req.url === '/echo' && req.method === 'POST') {
        let body = '';
        req.on('data', c => { body += c; });
        req.on('end', () => {
          res.writeHead(201, { 'Content-Type': 'text/plain' });
          res.end(`ECHO:${body}`);
        });
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      }
    });
    await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
    const port = srv.address().port;

    try {
      const fontPath = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf';
      assert.ok(fs.existsSync(fontPath), 'DejaVuSans.ttf present');

      // Write a tiny 2x2 24-bit BMP fixture
      const bmpPath = path.join(tmp, 'tiny.bmp');
      const bmp = Buffer.alloc(54 + 16);
      bmp.write('BM', 0);
      bmp.writeUInt32LE(bmp.length, 2);
      bmp.writeUInt32LE(54, 10);
      bmp.writeUInt32LE(40, 14);
      bmp.writeInt32LE(2, 18);
      bmp.writeInt32LE(2, 22);
      bmp.writeUInt16LE(1, 26);
      bmp.writeUInt16LE(24, 28);
      // Bottom row (blue, green) + 2B pad; top row (red, white) + 2B pad
      bmp[54] = 255; bmp[55] = 0; bmp[56] = 0;
      bmp[57] = 0; bmp[58] = 255; bmp[59] = 0;
      bmp[62] = 0; bmp[63] = 0; bmp[64] = 255;
      bmp[65] = 255; bmp[66] = 255; bmp[67] = 255;
      fs.writeFileSync(bmpPath, bmp);

      const src = `
        program
        extern fn r4_alloc(bytes: Int) -> Int
        extern fn r4_free(h: Int) -> Int
        extern fn r4_len(h: Int) -> Int
        extern fn r4_get8(h: Int, idx: Int) -> Int
        extern fn r4_set8(h: Int, idx: Int, v: Int) -> Int
        extern fn r4_get32(h: Int, idx: Int) -> Int
        extern fn r4_set32(h: Int, idx: Int, v: Int) -> Int
        extern fn r4_file_read(p: Int) -> Int
        extern fn r4_print_h(h: Int) -> Int
        extern fn r4_write(b: Int) -> Int
        extern fn r4_aq2_0_dot(q_h: Int, q_off: Int, x_h: Int, x_off: Int, n_blocks: Int) -> Int
        extern fn r4_f32_from_i32_bits(v: Int) -> Int
        extern fn r4_f32_to_f16_bits(bits: Int) -> Int
        extern fn r4_f32_to_i32_bits(bits: Int) -> Int

        fn main() -> Int {
          // 1. http_server listen/port/close + http_cli_req POST
          let hs = http_srv_listen(0)
          geis hs > 0
          let hp = http_srv_port(hs)
          geis hp > 0
          http_srv_close(hs)

          let resp = http_cli_req("POST", "http://127.0.0.1:${port}/echo", "", "hello-r12", 5000)
          geis resp > 0
          r4_print_h(resp)
          r4_write(10)

          // 2. thread_pool parallel GEMM (f32 + AQ2_0 matching r4_aq2_0_dot)
          let cpus = tp_cpu_count()
          geis cpus >= 1
          let tp = tp_new(2)
          geis tp > 0
          let one_f32 = r4_f32_from_i32_bits(1)
          let two_f32 = r4_f32_from_i32_bits(2)
          let three_f32 = r4_f32_from_i32_bits(3)
          let one_f16 = r4_f32_to_f16_bits(one_f32)
          let w_f32 = r4_alloc(8 * 4)
          let x_f32 = r4_alloc(4 * 4)
          let out_f32 = r4_alloc(2 * 4)
          r4_set32(w_f32, 0, one_f32)
          r4_set32(w_f32, 1, two_f32)
          r4_set32(w_f32, 2, three_f32)
          r4_set32(w_f32, 3, one_f32)
          r4_set32(w_f32, 4, two_f32)
          r4_set32(w_f32, 5, two_f32)
          r4_set32(w_f32, 6, two_f32)
          r4_set32(w_f32, 7, two_f32)
          r4_set32(x_f32, 0, one_f32)
          r4_set32(x_f32, 1, one_f32)
          r4_set32(x_f32, 2, one_f32)
          r4_set32(x_f32, 3, one_f32)
          geis tp_parallel_gemm_f32(tp, out_f32, w_f32, x_f32, 2, 4) == 2
          geis r4_f32_to_i32_bits(r4_get32(out_f32, 0)) == 7
          geis r4_f32_to_i32_bits(r4_get32(out_f32, 1)) == 8

          // Also exercise multi-threaded pthread worker path (rows >= 32)
          let w_big = r4_alloc(40 * 4 * 4)
          let out_big = r4_alloc(40 * 4)
          let mut br = 0
          while br < 40 {
            r4_set32(w_big, br * 4, two_f32)
            r4_set32(w_big, br * 4 + 1, one_f32)
            r4_set32(w_big, br * 4 + 2, three_f32)
            r4_set32(w_big, br * 4 + 3, one_f32)
            br = br + 1
          }
          geis tp_parallel_gemm_f32(tp, out_big, w_big, x_f32, 40, 4) == 40
          geis r4_f32_to_i32_bits(r4_get32(out_big, 0)) == 7
          geis r4_f32_to_i32_bits(r4_get32(out_big, 39)) == 7

          // AQ2_0: 2 rows x 1 block (12B/block, 32 weights/block)
          let q_aq = r4_alloc(24)
          let x_aq = r4_alloc(32 * 4)
          let out_aq = r4_alloc(2 * 4)
          let mut k = 0
          while k < 32 {
            r4_set32(x_aq, k, one_f32)
            k = k + 1
          }
          r4_set8(q_aq, 0, one_f16 & 255)
          r4_set8(q_aq, 1, (one_f16 >> 8) & 255)
          r4_set8(q_aq, 12, one_f16 & 255)
          r4_set8(q_aq, 13, (one_f16 >> 8) & 255)
          r4_set8(q_aq, 4, 85)
          r4_set8(q_aq, 16, 170)
          geis tp_parallel_gemm_aq2_0(tp, out_aq, q_aq, x_aq, 2, 1) == 2
          geis r4_get32(out_aq, 0) == r4_aq2_0_dot(q_aq, 0, x_aq, 0, 1)
          geis r4_get32(out_aq, 1) == r4_aq2_0_dot(q_aq, 12, x_aq, 0, 1)
          tp_free(tp)

          // 3. image_codec: BMP decode + PNG encode/decode roundtrip
          let bmp_b = r4_file_read("${bmpPath}")
          let img = img_decode(bmp_b)
          geis img > 0
          geis img_width(img) == 2
          geis img_height(img) == 2
          let rgba = img_frame_rgba(img, 0)
          geis r4_len(rgba) == 16
          // top-left pixel is red (255,0,0,255)
          geis r4_get8(rgba, 0) == 255
          geis r4_get8(rgba, 1) == 0
          geis r4_get8(rgba, 2) == 0
          geis r4_get8(rgba, 3) == 255
          let png = img_encode_png(rgba, 2, 2)
          geis png > 0
          let img2 = img_decode(png)
          geis img2 > 0
          geis img_width(img2) == 2
          geis img_height(img2) == 2
          let rgba2 = img_frame_rgba(img2, 0)
          geis r4_get8(rgba2, 0) == 255
          geis r4_get8(rgba2, 4) == 255
          geis r4_get8(rgba2, 8) == 0
          geis r4_get8(rgba2, 10) == 255
          img_free(img2)
          img_free(img)

          // 4. font_ttf: load DejaVuSans.ttf, measure & rasterize inked pixels
          let ttf_b = r4_file_read("${fontPath}")
          let font = ttf_load(ttf_b)
          geis font > 0
          let tw = ttf_measure_w(font, "Runelle", 24)
          geis tw > 20
          let fb = r4_alloc(160 * 48 * 4)
          ttf_draw_rgba(font, fb, 160, 48, 8, 36, "Runelle", 24, 0xFFFFFFFF)
          let mut inked = 0
          let mut p = 0
          while p < 160 * 48 {
            if r4_get8(fb, p * 4 + 3) > 0 { inked = inked + 1 }
            p = p + 1
          }
          geis inked > 20
          ttf_free(font)
          return 0
        }
      `;
      const built = buildExe(
        'test_ecosys_all',
        [stdlib('http_server'), stdlib('thread_pool'), stdlib('image_codec'), stdlib('font_ttf')],
        src,
        { extraObjs: [sys64Obj, ecosysObj], ldflags: ['-pthread'] }
      );
      const res = await execFileAsync(built.exePath, [], { env: CLEAN_ENV, timeout: 15000 });
      assert.equal(res.status, 0, `run test_ecosys_all exit ${res.status}: stderr=${res.stderr} stdout=${res.stdout}`);
      assert.match(res.stdout, /ECHO:hello-r12/);
    } finally {
      await new Promise(resolve => srv.close(resolve));
    }
  });

  test('5. runelle-pkg build and runelle-pkg build --workspace (zero shell wrappers)', () => {
    const wsDir = path.join(tmp, 'ws');
    const appDir = path.join(wsDir, 'app_front');
    const appC = path.join(wsDir, 'app_c');
    fs.mkdirSync(path.join(appDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(appC, 'src'), { recursive: true });

    fs.writeFileSync(path.join(appDir, 'runelle.pkg'), [
      'name = app_front',
      'version = 1.2.0',
      'edition = 2026',
      'min_runelle = 1.2.0',
      'front = true',
      'runtime = sys64 scalar',
      'entry = src/main.runelle',
      'out = bin/app_front',
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(appDir, 'src/main.runelle'), `
      program
      extern fn r4_f64_format(h: Int) -> String
      extern fn r4_print_h(h: Int) -> Int
      extern fn r4_write(b: Int) -> Int
      fn main() -> Int {
        let v: f64 = 1.5 + 2.75
        r4_print_h(r4_f64_format(v))
        r4_write(10)
        return 0
      }
    `);

    fs.writeFileSync(path.join(appC, 'runelle.pkg'), [
      'name = app_c',
      'version = 1.0.0',
      'runtime = ecosys',
      'stdlib = str io thread_pool',
      'c_src = src/helper.c',
      'cflags = -DHELP_VAL=42',
      'entry = src/main.runelle',
      'out = bin/app_c',
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(appC, 'src/helper.c'), '#include <stdint.h>\nint32_t help_val(void){return HELP_VAL;}\n');
    fs.writeFileSync(path.join(appC, 'src/main.runelle'), `
      program
      extern fn help_val() -> Int
      fn main() -> Int {
        geis tp_cpu_count() >= 1
        let s = str_from_i32(help_val())
        io_println(s)
        str_free(s)
        return 0
      }
    `);

    fs.writeFileSync(path.join(wsDir, 'runelle.workspace'), 'member = app_front\nmember = app_c\n');

    const bSingle = spawnSync(pkgBin, ['build', appDir], { env: CLEAN_ENV, encoding: 'utf8', timeout: 30000 });
    assert.equal(bSingle.status, 0, `pkg build failed: ${bSingle.stderr}`);
    assert.match(bSingle.stdout, /BUILT app_front/);
    const out1 = execFileSync(path.join(appDir, 'bin/app_front'), [], { env: CLEAN_ENV, encoding: 'utf8' });
    assert.equal(out1.trim(), '4.25');

    const bWs = spawnSync(pkgBin, ['build', '--workspace', wsDir], { env: CLEAN_ENV, encoding: 'utf8', timeout: 45000 });
    assert.equal(bWs.status, 0, `pkg build --workspace failed: ${bWs.stderr}`);
    assert.match(bWs.stdout, /workspace built \(2 members OK\)/);
    const out2 = execFileSync(path.join(appC, 'bin/app_c'), [], { env: CLEAN_ENV, encoding: 'utf8' });
    assert.equal(out2.trim(), '42');
  });
});
