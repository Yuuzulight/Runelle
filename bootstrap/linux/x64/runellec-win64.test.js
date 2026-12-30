'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const BOOT = path.join(REPO_ROOT, 'bootstrap');
const MODULE_BYTES_DIR = path.join(REPO_ROOT, 'compiler', 'experimental', 'module-bytes');
const STDLIB_DIR = path.join(REPO_ROOT, 'stdlib');
const RUNELLEC_SRC_PATH = path.join(__dirname, 'runellec.runelle');
const WIN64_SRC_PATH = path.join(__dirname, 'runellec-win64.runelle');
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

const { profilePure } = require(path.join(REPO_ROOT, 'tools', 'profiler'));
const jc = require(path.join(MODULE_BYTES_DIR, 'json-corpus'));
const { validateCoff, assertReadOnlyR13Win64 } = require(path.join(MODULE_BYTES_DIR, 'win64-x64'));

const FAULT_CODE = {
  Overflow: 2147483648n,
  Division: 2147483649n,
  Limit: 2147483650n,
  Bounds: 2147483651n,
};
const sha = b => createHash('sha256').update(b).digest('hex');

function encFrame(bytes) {
  const b = Buffer.alloc(264);
  b.writeUInt32LE(1, 0);
  b.writeUInt32LE(bytes.length, 4);
  Buffer.from(bytes).copy(b, 8);
  return b;
}

function runNative(exe, input, wantStatus, cwd) {
  const r = spawnSync('/usr/bin/setpriv', [
    '--no-new-privs', '/usr/bin/prlimit',
    '--core=0', '--as=67108864', '--stack=2097152', '--cpu=5', '--fsize=262144', '--nofile=16',
    '--', exe,
  ], {
    cwd,
    env: { ...CLEAN_ENV, TMPDIR: cwd },
    input,
    timeout: 15000,
    killSignal: 'SIGKILL',
    maxBuffer: 16 << 20,
  });
  if (r.error) throw r.error;
  assert.equal(r.stderr.length, 0, r.stderr.toString());
  assert.equal(r.status, wantStatus, `${exe} exited ${r.status}, want ${wantStatus}`);
  return r.stdout;
}

// Offline Linux x64 MS-ABI semantic verification shim: loads raw .text directly
// from a PE/COFF .obj into W^X mmap(PROT_READ|PROT_EXEC), places each 264B frame
// on an mprotect(PROT_READ) page, calls entry with MS x64 ABI registers
// (rcx=sret, edx=fuel, r8=frame, 32B shadow space), and verifies rax==sret plus
// bit-exact preservation of all 7 MS x64 non-volatile registers (rbx, rsi, rdi,
// r12, r13, r14, r15). Note: live Windows MSVC linking and Windows OS execution
// remain offline-verified on Linux x64.
const WIN64_SHIM_S = `.intel_syntax noprefix
.text
.globl call_win64_checked
call_win64_checked:
  push rbp
  mov rbp, rsp
  push rbx
  push r12
  push r13
  push r14
  push r15
  sub rsp, 72
  mov [rbp-48], rdi
  mov [rbp-56], rsi
  mov [rbp-64], rdx
  mov [rbp-72], rcx
  mov rcx, [rbp-56]
  mov edx, [rbp-64]
  mov r8,  [rbp-72]
  mov r10, [rbp-48]
  movabs rbx, 0x1122334455667788
  movabs rsi, 0x2233445566778899
  movabs rdi, 0x33445566778899aa
  movabs r12, 0x445566778899aabb
  movabs r13, 0x5566778899aabbcc
  movabs r14, 0x66778899aabbccdd
  movabs r15, 0x778899aabbccddee
  call r10
  cmp rax, [rbp-56]
  jne .Lfail
  movabs r9, 0x1122334455667788
  cmp rbx, r9
  jne .Lfail
  movabs r9, 0x2233445566778899
  cmp rsi, r9
  jne .Lfail
  movabs r9, 0x33445566778899aa
  cmp rdi, r9
  jne .Lfail
  movabs r9, 0x445566778899aabb
  cmp r12, r9
  jne .Lfail
  movabs r9, 0x5566778899aabbcc
  cmp r13, r9
  jne .Lfail
  movabs r9, 0x66778899aabbccdd
  cmp r14, r9
  jne .Lfail
  movabs r9, 0x778899aabbccddee
  cmp r15, r9
  jne .Lfail
  xor eax, eax
  jmp .Ldone
.Lfail:
  mov eax, 1
.Ldone:
  add rsp, 72
  pop r15
  pop r14
  pop r13
  pop r12
  pop rbx
  pop rbp
  ret
.section .note.GNU-stack,"",@progbits
`;

const WIN64_RUNNER_C = `#define _GNU_SOURCE
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>

typedef struct { int64_t result; uint64_t remaining; } obs_t;
extern int call_win64_checked(void *fn, obs_t *out, uint32_t fuel, const uint8_t *frame);

static uint32_t rd32(const uint8_t *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
static uint16_t rd16(const uint8_t *p) {
  return (uint16_t)p[0] | ((uint16_t)p[1] << 8);
}

int main(int argc, char **argv) {
  if (argc != 4) return 2;
  FILE *fo = fopen(argv[1], "rb");
  if (!fo) return 3;
  fseek(fo, 0, SEEK_END);
  long olen = ftell(fo);
  fseek(fo, 0, SEEK_SET);
  if (olen < 60) return 4;
  uint8_t *obj = malloc((size_t)olen);
  if (!obj || (long)fread(obj, 1, (size_t)olen, fo) != olen) return 5;
  fclose(fo);
  if (rd16(obj) != 0x8664 || rd16(obj + 2) != 1) return 6;
  uint32_t raw_size = rd32(obj + 20 + 16);
  uint32_t raw_ptr  = rd32(obj + 20 + 20);
  if (raw_ptr != 60 || raw_size == 0 || (long)(raw_ptr + raw_size) > olen) return 7;

  size_t code_pages = ((size_t)raw_size + 4095u) & ~4095u;
  void *code = mmap(NULL, code_pages, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (code == MAP_FAILED) return 8;
  memcpy(code, obj + raw_ptr, raw_size);
  if (mprotect(code, code_pages, PROT_READ | PROT_EXEC) != 0) return 9;

  FILE *fb = fopen(argv[2], "rb");
  if (!fb) return 10;
  uint32_t n = 0;
  if (fread(&n, 4, 1, fb) != 1) return 11;

  uint8_t *ro_page = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (ro_page == MAP_FAILED) return 12;

  FILE *fd = fopen(argv[3], "wb");
  if (!fd) return 13;

  for (uint32_t i = 0; i < n; i++) {
    uint32_t fuel = 0;
    uint8_t frame[264];
    if (fread(&fuel, 4, 1, fb) != 1) return 14;
    if (fread(frame, 1, 264, fb) != 264) return 15;
    if (mprotect(ro_page, 4096, PROT_READ | PROT_WRITE) != 0) return 16;
    memcpy(ro_page, frame, 264);
    if (mprotect(ro_page, 4096, PROT_READ) != 0) return 17;
    obs_t obs = { -1, 0xdeadbeefULL };
    if (call_win64_checked(code, &obs, fuel, ro_page) != 0) return 99;
    if (fwrite(&obs, sizeof(obs), 1, fd) != 1) return 18;
  }
  fclose(fb);
  fclose(fd);
  munmap(ro_page, 4096);
  munmap(code, code_pages);
  free(obj);
  return 0;
}
`;

function bootstrapCompilers(dir, win64Src) {
  const env = { ...CLEAN_ENV, TMPDIR: dir };
  const snapSrc = fs.readFileSync(path.join(BOOT, 'compiler.runelle'));
  const histSrc = fs.readFileSync(path.join(BOOT, 'darwin', 'compiler-f8228236.runelle'));
  const seedJs = fs.readFileSync(path.join(BOOT, 'seed.js'));
  const entrySrc = Buffer.from(fs.readFileSync(path.join(BOOT, 'darwin', 'entry.S'), 'utf8').replace(/^\.endmacro$/gm, '.endm'));
  const runtimeSrc = fs.readFileSync(path.join(BOOT, 'darwin', 'runtime.c'));
  const rcSrc = fs.readFileSync(RUNELLEC_SRC_PATH);

  fs.writeFileSync(path.join(dir, 'entry.S'), entrySrc);
  fs.writeFileSync(path.join(dir, 'runtime.c'), runtimeSrc);
  execFileSync('cc', ['-c', 'entry.S', '-D__exit=_exit',
    ...['start', 'read', 'write', 'get', 'put', 'abort'].map(s => `-D_runelle_${s}=runelle_${s}`),
    '-o', 'entry.o'], { cwd: dir, env, timeout: 15000 });
  execFileSync('cc', ['-O2', '-c', 'runtime.c', '-o', 'runtime.o'], { cwd: dir, env, timeout: 15000 });
  const runtimeObj = path.join(dir, 'runtime.o');
  const entryObj = path.join(dir, 'entry.o');

  // Stage 0 seed (only step using Node).
  fs.writeFileSync(path.join(dir, 'seed.js'), seedJs);
  fs.writeFileSync(path.join(dir, 'hist.runelle'), histSrc);
  execFileSync(process.execPath, ['seed.js', 'hist.runelle', 'seed.bin'], { cwd: dir, timeout: 15000 });

  const wrapLink = (name, raw) => {
    fs.writeFileSync(path.join(dir, name + '.raw'), raw);
    execFileSync('as', ['--64', '-o', name + '.o'], {
      cwd: dir, env, timeout: 15000,
      input: `.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "${name}.raw"\n`,
    });
    execFileSync('cc', [runtimeObj, entryObj, name + '.o', '-Wl,-z,noexecstack', '-o', name], { cwd: dir, env, timeout: 15000 });
    return path.join(dir, name);
  };

  // Bootstrap stage3 (#219): ZERO Node/Rust after seed.bin.
  const s0 = wrapLink('s0', fs.readFileSync(path.join(dir, 'seed.bin')));
  const hist = wrapLink('hist', runNative(s0, histSrc, 0, dir));
  const s1 = wrapLink('s1', runNative(hist, snapSrc, 0, dir));
  const stage3 = wrapLink('stage3', runNative(s1, snapSrc, 0, dir));

  // Build rc_win64 via stage3 (#219) under PATH=/usr/bin:/bin (ZERO Node/Rust!).
  const rcWin64Raw = runNative(stage3, win64Src, 0, dir);
  const rcWin64Stage3 = wrapLink('rc_win64_s3', rcWin64Raw);

  // Also bootstrap runellec3 (self-hosted direct ELF64 emitter) and compile
  // runellec-win64.runelle directly to ELF64 .o with ZERO Node, ZERO Rust, ZERO GNU as!
  const rc1 = wrapLink('rc1', runNative(stage3, rcSrc, 0, dir));
  const rc2Obj = runNative(rc1, rcSrc, 0, dir);
  fs.writeFileSync(path.join(dir, 'rc2.o'), rc2Obj);
  execFileSync('cc', [runtimeObj, entryObj, 'rc2.o', '-Wl,-z,noexecstack', '-o', 'rc2'], { cwd: dir, env, timeout: 15000 });
  const rc3Obj = runNative(path.join(dir, 'rc2'), rcSrc, 0, dir);
  assert(rc2Obj.equals(rc3Obj), 'runellec2.o !== runellec3.o');
  fs.writeFileSync(path.join(dir, 'rc3.o'), rc3Obj);
  execFileSync('cc', [runtimeObj, entryObj, 'rc3.o', '-Wl,-z,noexecstack', '-o', 'rc3'], { cwd: dir, env, timeout: 15000 });

  const rcWin64Obj = runNative(path.join(dir, 'rc3'), win64Src, 0, dir);
  const rcWin64ObjPath = path.join(dir, 'rc_win64.o');
  fs.writeFileSync(rcWin64ObjPath, rcWin64Obj);
  assert(!/R_X86_64_/.test(execFileSync('readelf', ['-rW', rcWin64ObjPath], { encoding: 'utf8', env, timeout: 15000 })));
  execFileSync('cc', [runtimeObj, entryObj, rcWin64ObjPath, '-Wl,-z,noexecstack', '-o', 'rc_win64'], { cwd: dir, env, timeout: 15000 });
  const rcWin64NoAs = path.join(dir, 'rc_win64');

  // Verify standalone Linux binary properties on rc_win64 (GNU_STACK RW, libc.so.6 only).
  const seg = execFileSync('readelf', ['-lW', rcWin64NoAs], { encoding: 'utf8', env, timeout: 15000 });
  assert.match(seg, /GNU_STACK.* RW /);
  const dyn = execFileSync('readelf', ['-dW', rcWin64NoAs], { encoding: 'utf8', env, timeout: 15000 });
  assert.deepEqual([...dyn.matchAll(/NEEDED.*?\[(.*?)\]/g)].map(m => m[1]), ['libc.so.6']);

  // Compile offline MS-ABI semantic verification runner.
  fs.writeFileSync(path.join(dir, 'shim.S'), WIN64_SHIM_S);
  fs.writeFileSync(path.join(dir, 'runner.c'), WIN64_RUNNER_C);
  execFileSync('gcc', ['-std=c11', '-Wall', '-Werror', '-O2', 'runner.c', 'shim.S', '-Wl,-z,noexecstack', '-o', 'win64_runner'], { cwd: dir, env, timeout: 15000 });

  return {
    rcWin64Stage3,
    rcWin64NoAs,
    runner: path.join(dir, 'win64_runner'),
    stats: {
      srcBytes: win64Src.length,
      stage3RawBytes: rcWin64Raw.length,
      noAsObjBytes: rcWin64Obj.length,
      noAsExeBytes: fs.statSync(rcWin64NoAs).size,
      srcSha: sha(win64Src),
      stage3RawSha: sha(rcWin64Raw),
      noAsObjSha: sha(rcWin64Obj),
    },
  };
}

test('self-hosted runellec-win64 PE/COFF cross-compiler', { skip: process.platform !== 'linux' || process.arch !== 'x64' }, async (t) => {
  const win64Src = fs.readFileSync(WIN64_SRC_PATH);
  assert(win64Src.length <= 65536, `runellec-win64.runelle exceeds 65536 B: ${win64Src.length}`);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runellec-win64-'));
  try {
    const { rcWin64Stage3, rcWin64NoAs, runner } = bootstrapCompilers(tmp, win64Src);
    const cleanEnv = { ...CLEAN_ENV, TMPDIR: tmp };

    function compileAndVerify(label, libPaths, entrySrc, jobs, { noIdiv = false, verifyDeterminism = false } = {}) {
      const parts = libPaths.map(p => fs.readFileSync(p, 'utf8'));
      parts.push(entrySrc);
      const combined = Buffer.from(parts.join('\n') + '\n', 'utf8');

      const objFromS3 = runNative(rcWin64Stage3, combined, 0, tmp);
      const objFromNoAs = runNative(rcWin64NoAs, combined, 0, tmp);
      assert(objFromS3.equals(objFromNoAs), `${label}: stage3 rc_win64 .obj !== runellec3 rc_win64 .obj`);
      if (verifyDeterminism) {
        const objAgain = runNative(rcWin64Stage3, combined, 0, tmp);
        assert(objFromS3.equals(objAgain), `${label}: non-deterministic PE/COFF emission`);
      }

      // 1. Structural PE/COFF validation via p6-struct-opt/win64-x64.js (read-only).
      const rawSize = objFromS3.readUInt32LE(20 + 16);
      const rawPtr = objFromS3.readUInt32LE(20 + 20);
      const text = objFromS3.subarray(rawPtr, rawPtr + rawSize);
      const info = validateCoff(objFromS3, text);
      assert.equal(info.machine, 0x8664, `${label}: bad COFF machine`);
      assert.equal(info.sections, 1, `${label}: expected 1 COFF section`);
      assert.equal(info.relocations, 0, `${label}: expected 0 COFF relocations`);
      assert.equal(info.symbol, 'runelle_bytes', `${label}: bad COFF symbol`);

      // 2. Real GNU binutils 2.42 objdump verification (pe-x86-64, 0 relocs, read-only r13, zero idiv).
      const objPath = path.join(tmp, `${label}.obj`);
      fs.writeFileSync(objPath, objFromS3);
      const hdr = execFileSync('objdump', ['-f', '-h', '-t', '-r', objPath], { encoding: 'utf8', env: cleanEnv, timeout: 15000 });
      assert.match(hdr, /file format pe-x86-64/, `${label}: objdump format mismatch`);
      assert.match(hdr, /\.text/, `${label}: missing .text section`);
      assert.match(hdr, /runelle_bytes/, `${label}: missing runelle_bytes symbol`);
      assert.doesNotMatch(hdr, /RELOCATION RECORDS/, `${label}: unexpected COFF relocations`);

      const disasm = execFileSync('objdump', ['-d', '-M', 'intel', objPath], { encoding: 'utf8', env: cleanEnv, timeout: 15000 });
      const audit = assertReadOnlyR13Win64(disasm);
      assert.equal(audit.saves, 1, label);
      assert.equal(audit.loads, 1, label);
      assert.equal(audit.restores, 1, label);
      assert.equal(audit.rdiSaves, 1, label);
      assert.equal(audit.rdiRestores, 1, label);
      assert.equal(audit.rcxSaves, 1, label);
      assert.equal(audit.rcxRestores, 1, label);
      assert.equal(audit.shadowAlloc, 1, label);
      assert.doesNotMatch(disasm, /\b(?:ebx|esi|r12d|r14d|r15d|bx|si|r12w|r14w|r15w|bl|bh|sil|r12b|r14b|r15b)\b/,
        `${label}: touched sub-register of MS x64 callee-saved register`);
      if (noIdiv) {
        assert(!/\bidiv\b/.test(disasm), `${label}: must emit zero idiv instructions`);
      }

      // 3. Offline Linux x64 MS-ABI semantic + callee-saved canary verification.
      if (jobs && jobs.length > 0) {
        const batch = Buffer.alloc(4 + jobs.length * 268);
        batch.writeUInt32LE(jobs.length, 0);
        jobs.forEach((j, i) => {
          batch.writeUInt32LE(j.fuel >>> 0, 4 + i * 268);
          encFrame(j.bytes).copy(batch, 8 + i * 268);
        });
        const bPath = path.join(tmp, `${label}.bin`);
        const dPath = path.join(tmp, `${label}.out`);
        fs.writeFileSync(bPath, batch);
        execFileSync(runner, [objPath, bPath, dPath], { env: cleanEnv, timeout: 15000 });
        const out = fs.readFileSync(dPath);
        assert.equal(out.length, jobs.length * 16);
        for (let i = 0; i < jobs.length; i++) {
          const val = out.readBigInt64LE(i * 16);
          const rem = out.readBigUInt64LE(i * 16 + 8);
          assert.equal(val, jobs[i].wantVal, `${label} value mismatch at ${jobs[i].name}: got ${val}, want ${jobs[i].wantVal}`);
          if (jobs[i].wantRem !== undefined) {
            assert.equal(rem, jobs[i].wantRem, `${label} fuel mismatch at ${jobs[i].name}: got ${rem}, want ${jobs[i].wantRem}`);
          }
        }
      }
      return { obj: objFromS3, objSize: objFromS3.length, textSize: rawSize };
    }

    const toJobs = (entry, libPaths, inputs, fuels = [10000]) => {
      const sources = libPaths.map(p => fs.readFileSync(p, 'utf8'));
      const jobs = [];
      for (const [idx, bytes] of inputs.entries()) {
        for (const fuel of fuels) {
          const p = profilePure(entry, { sources, input: bytes, maxFuel: fuel, maxTraceEvents: 0 });
          jobs.push({
            name: `${idx}@${fuel}`,
            bytes,
            fuel,
            wantVal: p.fault ? FAULT_CODE[p.fault.code] : BigInt(typeof p.value === 'boolean' ? (p.value ? 1 : 0) : p.value),
            wantRem: BigInt(p.fuel.remaining),
          });
        }
      }
      return jobs;
    };

    await t.test('Streaming JSON (unchanged stdlib/json.runelle, 103 docs + fuel cuts, zero idiv)', () => {
      const jsonJobs = jc.JSON_CORPUS.map(tc => {
        const p = profilePure(jc.STREAMING_JSON_ENTRY, { sources: [jc.STDLIB_JSON], input: tc.bytes, maxFuel: 10000, maxTraceEvents: 0 });
        return { name: tc.name, bytes: tc.bytes, fuel: 10000, wantVal: p.fault ? FAULT_CODE[p.fault.code] : BigInt(p.value ? 1 : 0), wantRem: BigInt(p.fuel.remaining) };
      });
      jsonJobs.push({ name: 'outer-limit-10001', bytes: Buffer.from('true'), fuel: 10001, wantVal: FAULT_CODE.Limit, wantRem: 0n });
      for (const tc of [jc.JSON_CORPUS[0], jc.JSON_CORPUS[2], jc.JSON_CORPUS[35], jc.JSON_CORPUS[79]]) {
        const full = profilePure(jc.STREAMING_JSON_ENTRY, { sources: [jc.STDLIB_JSON], input: tc.bytes, maxFuel: 10000, maxTraceEvents: 0 });
        const used = 10000 - full.fuel.remaining;
        for (const f of new Set([0, 1, 2, 3, 4, 5, 6, 10, 50, used - 1, used, used + 1].filter(x => x >= 0))) {
          const p = profilePure(jc.STREAMING_JSON_ENTRY, { sources: [jc.STDLIB_JSON], input: tc.bytes, maxFuel: f, maxTraceEvents: 0 });
          jsonJobs.push({ name: `${tc.name}@${f}`, bytes: tc.bytes, fuel: f, wantVal: p.fault ? FAULT_CODE[p.fault.code] : BigInt(p.value ? 1 : 0), wantRem: BigInt(p.fuel.remaining) });
        }
      }
      const { obj } = compileAndVerify('json', [jc.STDLIB_JSON_PATH], jc.STREAMING_JSON_ENTRY, jsonJobs, { noIdiv: true, verifyDeterminism: true });

      // Negative tamper checks on emitted PE/COFF .obj.
      const badMach = Buffer.from(obj);
      badMach[0] ^= 0xff;
      assert.throws(() => validateCoff(badMach), /machine/);
      const badRel = Buffer.from(obj);
      badRel.writeUInt16LE(1, 20 + 32);
      assert.throws(() => validateCoff(badRel), /relocations/);
      assert.throws(() => validateCoff(Buffer.concat([obj, Buffer.from([0])])), /Trailing/);
    });

    await t.test('SYNTHETIC_PARCEL (4-unit spell syntax, 1,025 vectors + fuel cuts, zero idiv)', () => {
      const parcelLibs = jc.SYNTHETIC_PARCEL.libs.map((src, i) => {
        const p = path.join(tmp, `parcel-lib-${i}.runelle`);
        fs.writeFileSync(p, src);
        return p;
      });
      const pInputs = [];
      for (let n = 0; n <= 256; n++) pInputs.push(new Uint8Array(n).fill(255));
      const sample = Uint8Array.of(13, 34, 7);
      for (let i = 0; i < 3; i++) for (let b = 0; b <= 255; b++) { const c = sample.slice(); c[i] = b; pInputs.push(c); }
      const parcelJobs = [
        ...toJobs(jc.SYNTHETIC_PARCEL.entry, parcelLibs, pInputs),
        ...toJobs(jc.SYNTHETIC_PARCEL.entry, parcelLibs, [Uint8Array.of(13, 34, 7), Uint8Array.of(1, 2)], [0, 1, 2, 4, 5, 6, 10, 57, 58, 59]),
      ];
      compileAndVerify('parcel', parcelLibs, jc.SYNTHETIC_PARCEL.entry, parcelJobs, { noIdiv: true, verifyDeterminism: true });
    });

    await t.test('unchanged stdlib modules (csv, utf8, bounds, scalar, ascii, decimal)', () => {
      const lib = name => path.join(STDLIB_DIR, `${name}.runelle`);
      const stdCases = [
        ['csv', [lib('csv')], 'program input Bytes import csv.csv_init import csv.csv_step import csv.csv_finish fn st(s:Int,i:Int)->Int { return if lt(s,0) { s } else { csv_step(s,byte(input(),i)) } } return csv_finish(repeat(length(input()),csv_init(),st))',
          ['a,b,c', '"a,b",c', 'a\r\nb', '"unterm', 'a"b', ''].map(s => Buffer.from(s))],
        ['utf8', [lib('utf8')], 'program input Bytes import utf8.utf8_init import utf8.utf8_step import utf8.utf8_finish fn st(s:Int,i:Int)->Int { return if lt(s,0) { s } else { utf8_step(s,byte(input(),i)) } } return utf8_finish(repeat(length(input()),utf8_init(),st))',
          [Buffer.from('hi'), Buffer.from([0xc3, 0xa9]), Buffer.from([0xf0, 0x9f, 0x98, 0x80]), Buffer.from([0xc0, 0xaf]), Buffer.from([0xed, 0xa0, 0x80]), Buffer.from([0xe2, 0x82])]],
        ['bounds', [lib('bounds')], 'program input Bytes import bounds.validIndex import bounds.validSpan return if validIndex(byte(input(),0),length(input())) { if validSpan(1,2,length(input())) { 1 } else { 2 } } else { 0 }',
          [Buffer.from([1, 2, 3]), Buffer.from([0, 1]), Buffer.from([5, 1, 2])]],
        ['scalar', [lib('scalar')], 'program input Bytes import scalar.minimum import scalar.maximum import scalar.absolute import scalar.remainder return add(add(minimum(byte(input(),0),byte(input(),1)),maximum(byte(input(),0),byte(input(),1))),add(absolute(sub(0,byte(input(),0))),remainder(byte(input(),0),byte(input(),1))))',
          [Buffer.from([17, 5]), Buffer.from([3, 10]), Buffer.from([255, 7])]],
        ['ascii', [lib('ascii'), lib('bounds')], 'program input Bytes import ascii.isDigit import ascii.isAlpha import ascii.isSpace import ascii.isIdentStart import ascii.isIdentContinue return add(add(if isDigit(byte(input(),0)) { 1 } else { 0 },if isAlpha(byte(input(),0)) { 2 } else { 0 }),add(if isSpace(byte(input(),0)) { 4 } else { 0 },if isIdentContinue(byte(input(),0)) { 8 } else { 0 }))',
          ['0', 'a', 'Z', '_', ' ', '!', '\t'].map(s => Buffer.from(s))],
        ['decimal', [lib('decimal'), lib('ascii'), lib('bounds'), lib('scalar')], 'program input Bytes import decimal.appendDecimal import decimal.decodeDigit fn st(s:Int,i:Int)->Int { return appendDecimal(s,byte(input(),i),false) } return add(repeat(length(input()),0,st),decodeDigit(byte(input(),0)))',
          ['0', '42', '12345', '9x'].map(s => Buffer.from(s))],
      ];
      for (const [name, libs, entry, inputs] of stdCases) {
        compileAndVerify(`std-${name}`, libs, entry, toJobs(entry, libs, inputs));
      }
    });

    await t.test('spell-syntax geis guards (pass + trap)', () => {
      const geisEntry = 'system input Bytes art checked(v:Int)->Int { geis lt(0, v) return add(v, 10) } return checked(byte(input(), 0))';
      compileAndVerify('geis', [], geisEntry, [
        { name: 'pass', bytes: Buffer.from([5]), fuel: 10000, wantVal: 15n },
        { name: 'trap', bytes: Buffer.from([0]), fuel: 10000, wantVal: FAULT_CODE.Limit },
      ]);
    });

    await t.test('all 11/11 FAULT_PROGRAMS (exact fault codes + exact remaining fuel)', () => {
      for (const fp of jc.FAULT_PROGRAMS) {
        const libPaths = fp.libs.map((src, i) => {
          const p = path.join(tmp, `flt-${fp.name}-${i}.runelle`);
          fs.writeFileSync(p, src);
          return p;
        });
        compileAndVerify(`flt-${fp.name}`, libPaths, fp.entry, toJobs(fp.entry, libPaths, [fp.input]));
      }
    });

    await t.test('ABI stress: 5-param stack passing, nested repeat, signed div strength-reduction, RHS fault unwind, and malformed rejection', () => {
      const extraEntry = [
        'program input Bytes',
        'fn sum5(a:Int,b:Int,c:Int,d:Int,e:Int)->Int { return add(add(a,b),add(c,add(d,e))) }',
        'fn inner(s:Int,j:Int)->Int { return add(s,add(j,1)) }',
        'fn outer(s:Int,i:Int)->Int { return add(s,repeat(add(i,1),0,inner)) }',
        'fn negdiv(x:Int)->Int { return add(add(div(sub(0,x),10),div(sub(0,x),2)),add(div(sub(0,x),4),div(sub(0,x),1))) }',
        'return if eq(length(input()), 5) {',
        '  add(add(sum5(byte(input(),0),byte(input(),1),byte(input(),2),byte(input(),3),byte(input(),4)), repeat(byte(input(),0), 0, outer)), negdiv(byte(input(),4)))',
        '} else {',
        '  add(byte(input(), 0), byte(input(), 1))',
        '}',
      ].join('\n');
      compileAndVerify('extra-abi', [], extraEntry, toJobs(extraEntry, [], [
        Buffer.from([3, 10, 20, 30, 40]),
        Buffer.from([1, 2, 3, 4, 15]),
        Buffer.from([7]),
      ]), { noIdiv: true });

      // Signed Int32 min dividend with constant divisors (10, 2, 4, 1) emits zero idiv.
      const minDivEntry = 'program input Bytes fn f(k:Int)->Int { return if eq(k,0) { div(-2147483648,10) } else { if eq(k,1) { div(-2147483648,2) } else { div(-2147483648,4) } } } return f(byte(input(),0))';
      compileAndVerify('mindiv', [], minDivEntry, toJobs(minDivEntry, [], [
        Buffer.from([0]),
        Buffer.from([1]),
        Buffer.from([2]),
      ]), { noIdiv: true });

      // Malformed source inputs rejected cleanly with exit 2.
      runNative(rcWin64Stage3, Buffer.from('not valid runelle source'), 2, tmp);
      runNative(rcWin64NoAs, Buffer.from('program input Bytes return unknown_fn(1)'), 2, tmp);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
