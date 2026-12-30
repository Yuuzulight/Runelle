'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const STAGE4_DIR = __dirname;
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');
const CROSS_VERIFY_JS = path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js');
const RT_PORTABLE_C = path.join(STAGE4_DIR, 'runtime-stage4-portable.c');
const RT_ORIG_C = path.join(STAGE4_DIR, 'runtime-stage4.c');
const WIN64_SRC_PATH = path.join(STAGE4_DIR, 'runellec4-win64.runelle');
const ARM64_SRC_PATH = path.join(STAGE4_DIR, 'runellec4-arm64.runelle');

const { executeArm64 } = require(path.join(REPO_ROOT, 'compiler', 'experimental', 'module-bytes', 'arm64-decode'));
const { decodeWav } = require(path.join(REPO_ROOT, 'runtime', 'wav'));
const {
  validateStage4Elf64,
  validateStage4Coff,
  validateStage4MachO,
  bootstrapStage4Compilers,
} = require(CROSS_VERIFY_JS);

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

function assertCleanElfExe(exePath, env) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} must have non-executable GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env, timeout: 15000 });
  const needed = dyn.split('\n').filter(l => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `expected only libc.so.6 NEEDED in ${exePath}, got:\n${needed.join('\n')}`);
  assert.match(needed[0], /\[libc\.so\.6\]/);
}

// Offline Linux x64 MS-ABI semantic trampoline for pure Stage-4 Win64 PE/COFF .obj:
// Loads raw .text into W^X mmap(PROT_READ|PROT_EXEC), poisons ALL 7 Win64 non-volatile
// registers (rbx, rdi, rsi, r12, r13, r14, r15) with distinct 64-bit canaries, allocates
// 32B shadow space on a 16-byte aligned stack, calls runelle_stage4_entry(), checks all
// 7 callee-saved registers remain bit-exact, and returns the entry's Int32 return value!
const WIN64_MSABI_SHIM_S = `.intel_syntax noprefix
.text
.globl call_win64_stage4_checked
call_win64_stage4_checked:
  push rbp
  mov rbp, rsp
  push rbx
  push r12
  push r13
  push r14
  push r15
  sub rsp, 56
  mov [rbp-48], rdi
  mov [rbp-56], rsi
  mov r10, [rbp-48]
  movabs rbx, 0x1122334455667788
  movabs rsi, 0x2233445566778899
  movabs rdi, 0x33445566778899aa
  movabs r12, 0x445566778899aabb
  movabs r13, 0x5566778899aabbcc
  movabs r14, 0x66778899aabbccdd
  movabs r15, 0x778899aabbccddee
  call r10
  mov r8d, eax
  movabs r9, 0x1122334455667788
  cmp rbx, r9
  jne .Lclobber
  movabs r9, 0x2233445566778899
  cmp rsi, r9
  jne .Lclobber
  movabs r9, 0x33445566778899aa
  cmp rdi, r9
  jne .Lclobber
  movabs r9, 0x445566778899aabb
  cmp r12, r9
  jne .Lclobber
  movabs r9, 0x5566778899aabbcc
  cmp r13, r9
  jne .Lclobber
  movabs r9, 0x66778899aabbccdd
  cmp r14, r9
  jne .Lclobber
  movabs r9, 0x778899aabbccddee
  cmp r15, r9
  jne .Lclobber
  mov rcx, [rbp-56]
  mov DWORD PTR [rcx], r8d
  xor eax, eax
  jmp .Ldone
.Lclobber:
  mov eax, 1
.Ldone:
  add rsp, 56
  pop r15
  pop r14
  pop r13
  pop r12
  pop rbx
  pop rbp
  ret
.section .note.GNU-stack,"",@progbits
`;

const WIN64_MSABI_RUNNER_C = `#define _GNU_SOURCE
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>

extern int call_win64_stage4_checked(void *fn, int32_t *out_rc);

static uint16_t rd16(const uint8_t *p) { return (uint16_t)(p[0] | (p[1] << 8)); }
static uint32_t rd32(const uint8_t *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

int main(int argc, char **argv) {
  if (argc != 2) return 10;
  FILE *f = fopen(argv[1], "rb");
  if (!f) return 11;
  fseek(f, 0, SEEK_END);
  long len = ftell(f);
  fseek(f, 0, SEEK_SET);
  if (len < 60) return 12;
  uint8_t *obj = malloc((size_t)len);
  if (!obj || (long)fread(obj, 1, (size_t)len, f) != len) return 13;
  fclose(f);
  if (rd16(obj) != 0x8664 || rd16(obj + 2) != 1) return 14;
  uint32_t raw_sz = rd32(obj + 20 + 16);
  uint32_t raw_ptr = rd32(obj + 20 + 20);
  uint16_t nrel = rd16(obj + 20 + 32);
  if (nrel != 0 || raw_sz == 0 || (long)(raw_ptr + raw_sz) > len) return 15;

  size_t pages = ((size_t)raw_sz + 4095u) & ~4095u;
  void *code = mmap(NULL, pages, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (code == MAP_FAILED) return 16;
  memcpy(code, obj + raw_ptr, raw_sz);
  if (mprotect(code, pages, PROT_READ | PROT_EXEC) != 0) return 17;

  int32_t rc = -999;
  int bad = call_win64_stage4_checked(code, &rc);
  munmap(code, pages);
  free(obj);
  if (bad != 0) return 99;
  printf("%d\\n", (int)rc);
  return 0;
}
`;

test.describe('Runelle Stage-4 Cross-Platform Backends (Win64 PE/COFF + ARM64 Mach-O/ELF64 + Portable Runtime)', { skip: SKIP }, () => {
  let tmp;
  let compilers;
  let win64Runner;

  const stdlibPath = name => path.join(STDLIB_S4_DIR, `${name}.runelle`);
  const ALL_S4_LIBS = ['mem', 'vec', 'str', 'hashmap', 'io', 'net', 'media'];
  const concatLibs = (libs, src) =>
    [...libs.map(l => fs.readFileSync(stdlibPath(l), 'utf8')), src].join('\n') + '\n';

  test.before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s4-cross-test-'));
    compilers = bootstrapStage4Compilers(tmp, ['linux-x64', 'win64-coff', 'arm64-macho', 'arm64-elf']);

    // Build offline Win64 MS-ABI semantic execution harness (tests pure COFF .text + all 7 callee-saved regs!)
    const shimDir = path.join(tmp, 'win64-shim');
    fs.mkdirSync(shimDir);
    fs.writeFileSync(path.join(shimDir, 'shim.S'), WIN64_MSABI_SHIM_S);
    fs.writeFileSync(path.join(shimDir, 'runner.c'), WIN64_MSABI_RUNNER_C);
    execFileSync('gcc', [
      '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror',
      'runner.c', 'shim.S', '-Wl,-z,noexecstack', '-o', 'win64_s4_runner',
    ], { cwd: shimDir, env: compilers.cleanEnv, timeout: 15000 });
    win64Runner = path.join(shimDir, 'win64_s4_runner');
  });

  test.after(() => {
    if (tmp && fs.existsSync(tmp)) {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('1. Pure-Runelle cross-compilers compile natively via rc4_3 under poison node/rustc/as shims (libc.so.6 only, GNU_STACK RW)', () => {
    assertCleanElfExe(compilers['linux-x64'], compilers.cleanEnv);
    assertCleanElfExe(compilers['win64-coff'], compilers.cleanEnv);
    assertCleanElfExe(compilers['arm64-elf'], compilers.cleanEnv);

    // Determinism check: recompile both cross-compilers a second time under poisonEnv -> bit-identical .o!
    const winSrc = fs.readFileSync(WIN64_SRC_PATH);
    const armSrc = fs.readFileSync(ARM64_SRC_PATH);
    const w1 = fs.readFileSync(path.join(tmp, 'rc4_win64.o'));
    const a1 = fs.readFileSync(path.join(tmp, 'rc4_arm64.o'));
    const w2 = runBounded(compilers['linux-x64'], [], { input: winSrc, cwd: tmp, env: compilers.poisonEnv });
    const a2 = runBounded(compilers['linux-x64'], [], { input: armSrc, cwd: tmp, env: compilers.poisonEnv });
    assert.equal(w2.status, 0);
    assert.equal(a2.status, 0);
    assert(w1.equals(w2.stdout), 'runellec4-win64.runelle object emission not deterministic');
    assert(a1.equals(a2.stdout), 'runellec4-arm64.runelle object emission not deterministic');
  });

  test('2. runtime-stage4-portable.c compiles warning-free, matches all 45 runtime-stage4.c symbols, and passes full Linux x64 runtime tests', async () => {
    const rtDir = path.join(tmp, 'rt-check');
    fs.mkdirSync(rtDir);
    const origObj = path.join(rtDir, 'orig.o');
    const portObj = path.join(rtDir, 'port.o');
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT_ORIG_C, '-o', origObj], {
      cwd: rtDir, env: compilers.cleanEnv, timeout: 15000,
    });
    execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT_PORTABLE_C, '-o', portObj], {
      cwd: rtDir, env: compilers.cleanEnv, timeout: 15000,
    });
    const clangProbe = spawnSync('clang', ['--version'], { env: compilers.cleanEnv, timeout: 10000 });
    if (!clangProbe.error && clangProbe.status === 0) {
      execFileSync('clang', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT_PORTABLE_C, '-o', path.join(rtDir, 'port_clang.o')], {
        cwd: rtDir, env: compilers.cleanEnv, timeout: 15000,
      });
    }

    const globalSyms = obj => execFileSync('nm', ['--defined-only', '-g', obj], { encoding: 'utf8', env: compilers.cleanEnv })
      .trim().split('\n').map(l => l.split(/\s+/).pop()).sort();
    assert.deepEqual(globalSyms(portObj), globalSyms(origObj), 'Portable runtime global FFI symbol mismatch');

    // End-to-end WAV PCM16 + RGBA PPM + loopback TCP + safe heap + SDL probe on portable runtime!
    const wavPath = path.join(rtDir, 'portable440.wav');
    const ppmPath = path.join(rtDir, 'portable.ppm');
    const mediaSrc = concatLibs(['mem', 'io', 'media'], `
      program
      fn main() -> Int {
        let wp = io_argv(1)
        let pp = io_argv(2)
        let samples = wav_synth_tone(440, 12000, 8000, 400)
        geis wav_write_pcm16(wp, samples, 8000) == 0
        free(samples)
        let fb = fb_create(8, 6)
        let blue = fb_rgba(10, 20, 240, 255)
        fb_fill_rect(fb, 0, 0, 8, 6, blue)
        fb_set_pixel(fb, 3, 2, fb_rgba(255, 128, 0, 255))
        geis fb_get_pixel(fb, 0, 0) == blue
        geis fb_write_ppm(fb, pp) == 0
        let has_sdl = sdl_available()
        geis has_sdl == 0 || has_sdl == 1
        fb_free(fb)
        return 0
      }
    `);
    const mObj = path.join(rtDir, 'media.o');
    const mExe = path.join(rtDir, 'media_exe');
    const cr = runBounded(compilers['linux-x64'], [], { input: mediaSrc, cwd: rtDir, env: compilers.poisonEnv });
    assert.equal(cr.status, 0);
    fs.writeFileSync(mObj, cr.stdout);
    execFileSync('cc', [portObj, mObj, '-Wl,-z,noexecstack', '-o', mExe], { cwd: rtDir, env: compilers.cleanEnv, timeout: 15000 });
    assertCleanElfExe(mExe, compilers.cleanEnv);
    const mr = runBounded(mExe, [wavPath, ppmPath], { cwd: rtDir, env: compilers.cleanEnv });
    assert.equal(mr.status, 0);
    const wav = fs.readFileSync(wavPath);
    assert.equal(wav.length, 44 + 400 * 2);
    assert.equal(decodeWav(new Uint8Array(wav)).length, 400);
    const ppm = fs.readFileSync(ppmPath);
    assert(ppm.toString('ascii', 0, 11) === 'P6\n8 6\n255\n');

    // Loopback TCP server + client echo using runtime-stage4-portable.o!
    const portFile = path.join(rtDir, 'tcp.port');
    const srvSrc = concatLibs(['str', 'io', 'net'], `
      program
      fn main() -> Int {
        let pp = io_argv(1)
        let lfd = net_tcp_listen(0)
        geis lfd > 0
        let port = net_tcp_local_port(lfd)
        geis port > 0
        let ps = str_from_i32(port)
        geis io_file_write(pp, ps) == 0
        str_free(ps)
        let cfd = net_tcp_accept(lfd)
        geis cfd > 0
        let msg = net_tcp_recv(cfd, 512)
        let rep = str_concat("PORTABLE:", msg)
        geis net_tcp_send(cfd, rep) == str_len(rep)
        net_tcp_close(cfd)
        net_tcp_close(lfd)
        return 0
      }
    `);
    const cliSrc = concatLibs(['str', 'io', 'net'], `
      program
      fn main() -> Int {
        let port = str_to_i32(io_argv(1))
        let fd = net_tcp_connect_loopback(port)
        geis fd > 0
        let req = "ping-cross"
        geis net_tcp_send(fd, req) == str_len(req)
        let got = net_tcp_recv(fd, 512)
        geis str_eq(got, "PORTABLE:ping-cross") == 1
        io_println(got)
        net_tcp_close(fd)
        return 0
      }
    `);
    const buildPort = (name, src) => {
      const o = path.join(rtDir, `${name}.o`);
      const e = path.join(rtDir, name);
      const r = runBounded(compilers['linux-x64'], [], { input: src, cwd: rtDir, env: compilers.poisonEnv });
      assert.equal(r.status, 0);
      fs.writeFileSync(o, r.stdout);
      execFileSync('cc', [portObj, o, '-Wl,-z,noexecstack', '-o', e], { cwd: rtDir, env: compilers.cleanEnv, timeout: 15000 });
      return e;
    };
    const srvExe = buildPort('tcp_srv', srvSrc);
    const cliExe = buildPort('tcp_cli', cliSrc);
    const srv = spawn('/usr/bin/setpriv', ['--no-new-privs', '/usr/bin/prlimit', '--cpu=10', '--', srvExe, portFile], {
      cwd: rtDir, env: compilers.cleanEnv,
    });
    const srvExit = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { srv.kill('SIGKILL'); reject(new Error('tcp_srv timeout')); }, 15000);
      srv.on('error', err => { clearTimeout(timer); reject(err); });
      srv.on('exit', (code, sig) => { clearTimeout(timer); resolve({ code, sig }); });
    });
    let portStr = '';
    for (let i = 0; i < 200; i++) {
      if (fs.existsSync(portFile)) {
        const s = fs.readFileSync(portFile, 'utf8').trim();
        if (/^\d+$/.test(s)) { portStr = s; break; }
      }
      await new Promise(r => setTimeout(r, 15));
    }
    assert.match(portStr, /^\d+$/);
    const cliRes = runBounded(cliExe, [portStr], { cwd: rtDir, env: compilers.cleanEnv });
    const srvRes = await srvExit;
    assert.equal(cliRes.status, 0);
    assert.equal(srvRes.code, 0);
    assert.equal(cliRes.stdout.toString().trim(), 'PORTABLE:ping-cross');
  });

  test('3. runellec4-win64 PE/COFF .obj: objdump MS-ABI audit, zero-reloc pure programs, full stdlib/strings/structs/enums, and offline MS-ABI execution', () => {
    const outDir = path.join(tmp, 'win64-cases');
    fs.mkdirSync(outDir);

    // 3a. Pure programs -> 0 relocations + ACTUAL MS-ABI execution checking all 7 non-volatile regs!
    const pureCases = [
      ['win_pure_8p', `
        program
        fn w8(a:Int,b:Int,c:Int,d:Int,e:Int,f:Int,g:Int,h:Int)->Int {
          return a*1 + b*2 + c*3 + d*4 + e*5 + f*6 + g*7 + h*8
        }
        fn fib(n:Int)->Int { if n <= 1 { return n } return fib(n - 1) + fib(n - 2) }
        fn main()->Int {
          let mut s = 0
          let mut i = 0
          while i < 10 {
            i = i + 1
            if i % 2 == 0 { continue }
            if i > 7 { break }
            s = s + i
          }
          let m = match s { 16 => 100, _ => 0 }
          return m + fib(10) + w8(1, 2, 3, 4, 5, 6, 7, 8)
        }
      `, 359],
      ['win_pure_spell', `
        system
        rune K: Int = 9
        art f(x: Int) -> Int { bind mut a = x * K; set a = a + 3; geis a > 10; return a }
        art main() -> Int { return invoke f(4) }
      `, 39],
      ['win_trap_geis', 'program\nfn main()->Int { geis 1 == 2; return 0 }\n', 2],
      ['win_trap_ovf_add', 'program\nfn main()->Int { let x = 2147483647; return x + 1 }\n', 3],
      ['win_trap_ovf_mul', 'program\nfn main()->Int { let x = 100000; return x * 100000 }\n', 3],
      ['win_trap_div0', 'program\nfn main()->Int { let x = 9; let y = 0; return x / y }\n', 3],
      ['win_trap_div_min', 'program\nfn main()->Int { let x = -2147483648; let y = -1; return x / y }\n', 3],
    ];

    for (const [name, src, wantVal] of pureCases) {
      const objPath = path.join(outDir, `${name}.obj`);
      const r = runBounded(compilers['win64-coff'], [], { input: src, cwd: outDir, env: compilers.poisonEnv });
      assert.equal(r.status, 0, `${name} compile failed`);
      fs.writeFileSync(objPath, r.stdout);
      const meta = validateStage4Coff(r.stdout, { expectZeroRelocs: true, objPath });
      assert.equal(meta.relocations, 0);
      assert.equal(meta.objdumpAudited, true, 'GNU objdump must audit PE/COFF .obj');
      // Execute the Win64 MS-ABI machine code under canary-checked non-volatile registers!
      const execR = runBounded(win64Runner, [objPath], { cwd: outDir, env: compilers.cleanEnv });
      assert.equal(execR.status, 0, `${name}: Win64 MS-ABI runner exited ${execR.status} (99=callee-saved clobbered)`);
      assert.equal(Number(execR.stdout.toString().trim()), wantVal, `${name}: MS-ABI result mismatch`);
    }

    // 3b. Full Stage-4 features + all stdlib modules (vec, str, hashmap, io) + spell + strings (incl. "")!
    const fullSrc = concatLibs(['mem', 'vec', 'str', 'hashmap', 'io'], `
      domain demo
      grant form Vec2 { x: Int, y: Int }
      grant aspect Tag { None, Val(v: Int) }
      grant art eval_tag(t: Tag) -> Int {
        return match t { Tag::Val(v) => v + 1, None => 0 }
      }
      system
      access demo.eval_tag
      art main() -> Int {
        bind p = Vec2(4, 9)
        bind t = Tag::Val(p.x + p.y)
        bind v = vec_new()
        vec_push(v, invoke eval_tag(t))
        bind m = map_new()
        map_put(m, 1, vec_get(v, 0))
        bind empty = ""
        bind msg = str_concat("res=", str_concat(empty, str_from_i32(map_get(m, 1))))
        io_println(msg)
        return 0
      }
    `);
    const fullObj = path.join(outDir, 'full_stdlib.obj');
    const fr = runBounded(compilers['win64-coff'], [], { input: fullSrc, cwd: outDir, env: compilers.poisonEnv });
    assert.equal(fr.status, 0);
    fs.writeFileSync(fullObj, fr.stdout);
    const fmeta = validateStage4Coff(fr.stdout, { expectZeroRelocs: false, objPath: fullObj });
    assert.equal(fmeta.sections, 2, 'Expected .text + .rdata sections');
    assert(fmeta.rdataSize >= 6, 'Expected .rdata containing "" and "res="');
    assert(fmeta.relocations > 0, 'Expected IMAGE_REL_AMD64_REL32 relocations');
    assert(fmeta.symbols.includes('.rdata'));
    assert(fmeta.symbols.includes('r4_str_lit'));
    assert(fmeta.symbols.includes('r4_alloc'));
    assert(fmeta.symbols.includes('r4_len')); // short <= 8 inline COFF name!
    assert(fmeta.symbols.includes('r4_print_h')); // long > 8 string-table COFF name!
    assert.equal(fmeta.objdumpAudited, true);

    // Determinism check on Win64 output
    const fr2 = runBounded(compilers['win64-coff'], [], { input: fullSrc, cwd: outDir, env: compilers.poisonEnv });
    assert.equal(fr2.status, 0);
    assert(fr.stdout.equals(fr2.stdout), 'Win64 COFF output must be bit-deterministic');
  });

  test('4. runellec4-arm64 Mach-O & ELF64: format selectors, relocation/readelf validation, full stdlib, and arm64-decode.js execution', () => {
    const outDir = path.join(tmp, 'arm64-cases');
    fs.mkdirSync(outDir);

    // 4a. Test ALL format selectors: default(elf), --format elf, --format macho, env, comment directive, bad arg fail-closed!
    const tiny = 'program\nfn main()->Int { return 42 }\n';
    const dflt = runBounded(compilers['arm64-elf'], [], { input: tiny, cwd: outDir, env: compilers.poisonEnv });
    const fElf = runBounded(compilers['arm64-elf'], ['--format', 'elf'], { input: tiny, cwd: outDir, env: compilers.poisonEnv });
    const fMacho = runBounded(compilers['arm64-elf'], ['--format', 'macho'], { input: tiny, cwd: outDir, env: compilers.poisonEnv });
    const envMacho = runBounded(compilers['arm64-elf'], [], {
      input: tiny, cwd: outDir, env: { ...compilers.poisonEnv, RUNELLE_ARM64_FORMAT: 'macho' },
    });
    const dirMacho = runBounded(compilers['arm64-elf'], [], {
      input: '// target: arm64-macho\n' + tiny, cwd: outDir, env: compilers.poisonEnv,
    });
    const badFmt = runBounded(compilers['arm64-elf'], ['--format', 'bogus'], { input: tiny, cwd: outDir, env: compilers.poisonEnv });
    assert.equal(dflt.status, 0);
    assert.equal(fElf.status, 0);
    assert.equal(fMacho.status, 0);
    assert.equal(envMacho.status, 0);
    assert.equal(dirMacho.status, 0);
    assert.notEqual(badFmt.status, 0, 'Invalid --format must fail closed');
    assert(dflt.stdout.equals(fElf.stdout), 'Default format must equal --format elf');
    assert(fMacho.stdout.equals(envMacho.stdout), 'RUNELLE_ARM64_FORMAT=macho must match --format macho');
    assert(fMacho.stdout.equals(dirMacho.stdout), '// target: arm64-macho must match --format macho');

    // 4b. Pure Stage-4 programs -> BOTH ELF64 AArch64 and Mach-O arm64, 0 relocs, identical .text, executed on arm64-decode.js!
    const pureCases = [
      ['arm_pure_full', `
        program
        fn fib(n:Int)->Int { if n <= 1 { return n } return fib(n - 1) + fib(n - 2) }
        fn w8(a:Int,b:Int,c:Int,d:Int,e:Int,f:Int,g:Int,h:Int)->Int {
          return a*1 + b*2 + c*3 + d*4 + e*5 + f*6 + g*7 + h*8
        }
        fn main()->Int {
          let mut sum = 0
          let mut i = 0
          while i < 10 {
            i = i + 1
            if i % 2 == 0 { continue }
            if i > 7 { break }
            sum = sum + i
          }
          let m = match sum { 16 => 200, _ => -1 }
          return m + fib(10) + w8(1, 2, 3, 4, 5, 6, 7, 8)
        }
      `, 459],
      ['arm_pure_spell', `
        system
        rune STEP: Int = 6
        art run(n: Int) -> Int {
          bind mut acc = 0
          bind mut k = 0
          while k < n { set acc = acc + STEP; set k = k + 1 }
          geis acc == n * STEP
          return acc
        }
        art main() -> Int { return invoke run(9) }
      `, 54],
      ['arm_trap_geis', 'program\nfn main()->Int { geis 4 > 9; return 0 }\n', 2],
      ['arm_trap_ovf_add', 'program\nfn main()->Int { let x = 2147483647; return x + 1 }\n', 3],
      ['arm_trap_ovf_sub', 'program\nfn main()->Int { let x = -2147483648; return x - 1 }\n', 3],
      ['arm_trap_ovf_mul', 'program\nfn main()->Int { let x = 100000; return x * 100000 }\n', 3],
      ['arm_trap_ovf_neg', 'program\nfn main()->Int { let x = -2147483648; return -x }\n', 3],
      ['arm_trap_div0', 'program\nfn main()->Int { let x = 7; let y = 0; return x / y }\n', 3],
      ['arm_trap_div_min', 'program\nfn main()->Int { let x = -2147483648; let y = -1; return x / y }\n', 3],
      ['arm_90_locals', (() => {
        let s = 'program\nfn main()->Int {\n';
        for (let i = 0; i < 90; i++) s += `  let x${i} = ${i}\n`;
        s += '  let mut t = 0\n';
        for (let i = 0; i < 90; i++) s += `  t = t + x${i}\n`;
        s += '  return t\n}\n';
        return s;
      })(), (89 * 90) / 2],
    ];

    for (const [name, src, wantVal] of pureCases) {
      const eRes = runBounded(compilers['arm64-elf'], ['--format', 'elf'], { input: src, cwd: outDir, env: compilers.poisonEnv });
      const mRes = runBounded(compilers['arm64-macho'], ['--format', 'macho'], { input: src, cwd: outDir, env: compilers.poisonEnv });
      assert.equal(eRes.status, 0);
      assert.equal(mRes.status, 0);
      const eMeta = validateStage4Elf64(eRes.stdout, { expectMachine: 183, expectZeroRelocs: true });
      const mMeta = validateStage4MachO(mRes.stdout, { expectZeroRelocs: true });
      assert(eMeta.text.equals(mMeta.text), `${name}: ELF64 and Mach-O .text diverged`);
      const emu = executeArm64(eMeta.text, 0, Buffer.alloc(264), 'Int');
      assert.equal(emu.ok, true, `${name}: arm64-decode fault`);
      assert.equal(emu.value, wantVal, `${name}: arm64-decode got ${emu.value}, want ${wantVal}`);
    }

    // 4c. Full Stage-4 program with ALL 7 stdlib modules + structs + enums + match + strings (incl. "")!
    const fullSrc = concatLibs(ALL_S4_LIBS, `
      domain arm_demo
      grant form Box2 { a: Int, b: Int }
      grant aspect Kind { Zero, Pair(x: Int, y: Int) }
      system
      art main() -> Int {
        bind bx = Box2 { a: 11, b: 22 }
        bind kd = Kind::Pair(bx.a, bx.b)
        bind r = match kd { Kind::Pair(x, y) => x + y, Zero => 0 }
        bind v = vec_new()
        vec_push(v, r)
        bind m = map_new()
        map_put(m, 7, vec_get(v, 0))
        bind s = str_concat("", str_concat("arm64=", str_from_i32(map_get(m, 7))))
        io_println(s)
        return 0
      }
    `);
    const elfPath = path.join(outDir, 'all_stdlib.arm64.o');
    const machoPath = path.join(outDir, 'all_stdlib.macho.o');
    const eFull = runBounded(compilers['arm64-elf'], ['--format', 'elf'], { input: fullSrc, cwd: outDir, env: compilers.poisonEnv });
    const mFull = runBounded(compilers['arm64-macho'], ['--format', 'macho'], { input: fullSrc, cwd: outDir, env: compilers.poisonEnv });
    assert.equal(eFull.status, 0);
    assert.equal(mFull.status, 0);
    fs.writeFileSync(elfPath, eFull.stdout);
    fs.writeFileSync(machoPath, mFull.stdout);

    const efMeta = validateStage4Elf64(eFull.stdout, { expectMachine: 183, expectZeroRelocs: false });
    const mfMeta = validateStage4MachO(mFull.stdout, { expectZeroRelocs: false });
    assert(efMeta.text.equals(mfMeta.text), 'Full stdlib ELF64 and Mach-O .text must be bit-identical');
    assert(efMeta.relocTypes.includes(275), 'ELF64 must emit R_AARCH64_ADR_PREL_PG_HI21 (275)');
    assert(efMeta.relocTypes.includes(277), 'ELF64 must emit R_AARCH64_ADD_ABS_LO12_NC (277)');
    assert(efMeta.relocTypes.includes(283), 'ELF64 must emit R_AARCH64_CALL26 (283)');
    assert(mfMeta.relocTypes.includes(2), 'Mach-O must emit ARM64_RELOC_BRANCH26 (2)');
    assert(mfMeta.relocTypes.includes(3), 'Mach-O must emit ARM64_RELOC_PAGE21 (3)');
    assert(mfMeta.relocTypes.includes(4), 'Mach-O must emit ARM64_RELOC_PAGEOFF12 (4)');
    assert(mfMeta.symbols.includes('_runelle_stage4_entry'));
    assert(mfMeta.symbols.includes('_r4_str_lit'));
    assert(mfMeta.symbols.includes('_r4_alloc'));
    assert(mfMeta.symbols.includes('l_.s0'));

    // Also verify readelf -W parses ELF64 AArch64 .o cleanly with zero warnings!
    const reOut = execFileSync('readelf', ['-W', '-h', '-S', '-s', '-r', elfPath], { encoding: 'utf8', env: compilers.cleanEnv });
    assert.match(reOut, /Machine:\s+AArch64/);
    assert.match(reOut, /R_AARCH64_ADR_PREL_PG_HI21/);
    assert.match(reOut, /R_AARCH64_ADD_ABS_LO12_NC/);
    assert.match(reOut, /R_AARCH64_CALL26/);
    assert.match(reOut, /\.note\.GNU-stack/);
  });

  test('5. tools/ci/stage4-cross-verify.js passes linux-x64 native, compile-only for win64/macho/arm64-elf, and emit/verify bundle round-trip', () => {
    const bundleDir = path.join(tmp, 'ci-bundle');
    const runCli = args => {
      const r = spawnSync(process.execPath, [CROSS_VERIFY_JS, ...args], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 120000,
      });
      if (r.error) throw r.error;
      assert.equal(r.status, 0, `stage4-cross-verify ${args.join(' ')} failed:\n${r.stdout}\n${r.stderr}`);
      return r.stdout;
    };

    // Emit full 4-target CI bundle and verify linux-x64 natively + other 3 targets offline from bundle!
    const emitOut = runCli(['--emit-bundle', bundleDir]);
    assert.match(emitOut, /STAGE4-BUNDLE EMITTED/);
    const manifest = JSON.parse(fs.readFileSync(path.join(bundleDir, 'manifest.json'), 'utf8'));
    assert.deepEqual(manifest.targets, ['linux-x64', 'win64-coff', 'arm64-macho', 'arm64-elf']);
    assert.equal(manifest.workloadsPerTarget, 12);

    const vLinux = runCli(['--verify-bundle', bundleDir, '--target', 'linux-x64']);
    assert.match(vLinux, /STAGE4-CROSS-VERIFY PASS: target=linux-x64 .* nativeExecuted=true/);
    const vWin = runCli(['--verify-bundle', bundleDir, '--target', 'win64-coff', '--compile-only']);
    assert.match(vWin, /STAGE4-CROSS-VERIFY PASS: target=win64-coff/);
    const vMacho = runCli(['--verify-bundle', bundleDir, '--target', 'arm64-macho', '--compile-only']);
    assert.match(vMacho, /STAGE4-CROSS-VERIFY PASS: target=arm64-macho/);
    const vElf = runCli(['--verify-bundle', bundleDir, '--target', 'arm64-elf', '--compile-only']);
    assert.match(vElf, /STAGE4-CROSS-VERIFY PASS: target=arm64-elf/);
  });

  test('6. Guardrails: tools/macos/SHA256SUMS passes 73/73', () => {
    execFileSync('sha256sum', ['--quiet', '-c', 'tools/macos/SHA256SUMS'], {
      cwd: REPO_ROOT,
      env: compilers.cleanEnv,
      timeout: 15000,
    });
    const lines = fs.readFileSync(path.join(REPO_ROOT, 'tools', 'macos', 'SHA256SUMS'), 'utf8').trim().split('\n');
    assert.equal(lines.length, 73);
  });
});
