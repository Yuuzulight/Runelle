'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const BOOT_DIR = path.join(REPO_ROOT, 'bootstrap');
const X64_DIR = path.join(BOOT_DIR, 'linux', 'x64');
const STAGE4_DIR = path.join(X64_DIR, 'stage4');
const RT4_SRC_PATH = path.join(STAGE4_DIR, 'runtime-stage4.c');
const RC4OPT_SRC_PATH = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const PTX_SRC_PATH = path.join(STAGE4_DIR, 'runellec-ptx.runelle');
const DRIVER_SH = path.join(STAGE4_DIR, 'stage4-build.sh');
const RUNELLEC3_SRC_PATH = path.join(X64_DIR, 'runellec.runelle');
const HOME_ALL_SH = path.join(REPO_ROOT, 'compiler', 'cuda-kit', 'home-rtx5080-all.sh');
const VERIFY_DRIVER_CU = path.join(REPO_ROOT, 'compiler', 'cuda-kit', 'verify_ptx_driver.cu');
const STAGE4_PTX_MD = path.join(STAGE4_DIR, 'STAGE4_PTX.md');

const { exact: exactF32Dot } = require(path.join(REPO_ROOT, 'tools', 'float32-dot', 'exact'));

const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const IS_LINUX_X64 = process.platform === 'linux' && process.arch === 'x64';
const HAS_PTXAS = spawnSync('ptxas', ['--version'], { encoding: 'utf8', windowsHide: true }).status === 0;
const HAS_BASH = process.platform !== 'win32' && spawnSync('bash', ['--version'], { encoding: 'utf8' }).status === 0;

const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;
const STATUS_UNWRITTEN = 0;
const STATUS_OK = 1;
const STATUS_OVERFLOW = 2;
const STATUS_FLOAT_NAN = 3;
const STATUS_FLOAT_INF = 4;

const STANDARD_ALL_KERNELS = `program
// All 5 core checked GPU kernels (Standard syntax)
kernel fn add_i32(count: u32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 {
  return 0
}
kernel fn mul_i32(count: u32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 {
  return 0
}
kernel fn row_sum_i32(rows: u32, cols: u32, data: *const i32, out: *mut LaneI32) -> i32 {
  return 0
}
/* Multi-line block comment preserved cleanly */
kernel fn matmul_i32(batches: i32, m: i32, k: i32, n: i32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 {
  return 0
}
kernel fn matmul_f32(batches: i32, m: i32, k: i32, n: i32, a: *const u32, b: *const u32, out: *mut LaneF32) -> i32 {
  return 0
}
`;

const SPELL_ALL_KERNELS = `system
// All 5 core checked GPU kernels (Spell syntax)
incantation art add_i32(count: u32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 {
  return 0
}
incantation art mul_i32(count: u32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 {
  return 0
}
incantation art row_sum_i32(rows: u32, cols: u32, data: *const i32, out: *mut LaneI32) -> i32 {
  return 0
}
incantation art matmul_i32(batches: i32, m: i32, k: i32, n: i32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 {
  return 0
}
incantation art matmul_f32(batches: i32, m: i32, k: i32, n: i32, a: *const u32, b: *const u32, out: *mut LaneF32) -> i32 {
  return 0
}
`;

function normLf(s) {
  return s.replace(/\r\n/g, '\n');
}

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

function mustBounded(exe, input, cwd, env) {
  const r = runBounded(exe, [], { input, cwd, env });
  assert.equal(r.status, 0, `${exe} exited ${r.status}: ${r.stderr.toString()}`);
  return r.stdout;
}

function assertCleanElfExe(exePath, env) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} must have non-executable GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env, timeout: 15000 });
  const needed = dyn.split('\n').filter(l => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `expected only libc.so.6 NEEDED in ${exePath}, got:\n${needed.join('\n')}`);
  assert.match(needed[0], /\[libc\.so\.6\]/);
}

function bootstrapStage4Compilers(rootDir, cleanEnv, poisonEnv) {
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
  ], { cwd: dir, env: cleanEnv, timeout: 15000 });
  execFileSync('cc', ['-O2', '-c', 'runtime.c', '-o', runtimeObj], { cwd: dir, env: cleanEnv, timeout: 15000 });
  execFileSync('cc', [
    '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT4_SRC_PATH, '-o', rt4Obj,
  ], { cwd: dir, env: cleanEnv, timeout: 15000 });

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
      cwd: dir, env: cleanEnv,
      input: `.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "${name}.raw"\n`,
      timeout: 15000,
    });
    execFileSync('cc', [runtimeObj, entryObj, `${name}.o`, '-Wl,-z,noexecstack', '-o', name], {
      cwd: dir, env: cleanEnv, timeout: 15000,
    });
    return path.join(dir, name);
  };

  const s0 = wrapLink('s0', fs.readFileSync(path.join(dir, 'seed.bin')));
  const hist = wrapLink('hist', mustBounded(s0, histSrc, dir, cleanEnv));
  const s1 = wrapLink('s1', mustBounded(hist, snapSrc, dir, cleanEnv));
  const s3 = wrapLink('s3', mustBounded(s1, snapSrc, dir, cleanEnv));
  const rc1 = wrapLink('rc1', mustBounded(s3, rc3Src, dir, cleanEnv));

  const rc2Obj = path.join(dir, 'rc2.o');
  fs.writeFileSync(rc2Obj, mustBounded(rc1, rc3Src, dir, cleanEnv));
  execFileSync('cc', [runtimeObj, entryObj, rc2Obj, '-Wl,-z,noexecstack', '-o', 'rc2'], { cwd: dir, env: cleanEnv, timeout: 15000 });

  const rc3Obj = path.join(dir, 'rc3.o');
  fs.writeFileSync(rc3Obj, mustBounded(path.join(dir, 'rc2'), rc3Src, dir, cleanEnv));
  execFileSync('cc', [runtimeObj, entryObj, rc3Obj, '-Wl,-z,noexecstack', '-o', 'rc3'], { cwd: dir, env: cleanEnv, timeout: 15000 });

  const s4Dir = path.join(rootDir, 's4');
  execFileSync('/bin/sh', [
    DRIVER_SH, 'bootstrap',
    '--runellec3', path.join(dir, 'rc3'),
    '--entry-obj', entryObj,
    '--runtime-obj', rt4Obj,
    '--out-dir', s4Dir,
  ], { cwd: rootDir, env: poisonEnv, timeout: 20000 });
  const rc4Exe = path.join(s4Dir, 'rc4_3');

  // Bootstrap rc4opt_3 under poisonEnv
  const optDir = path.join(rootDir, 's4opt');
  fs.mkdirSync(optDir);
  const optSrc = fs.readFileSync(RC4OPT_SRC_PATH);
  let prev = rc4Exe;
  for (const idx of [1, 2, 3]) {
    const objP = path.join(optDir, `rc4opt_${idx}.o`);
    const exeP = path.join(optDir, `rc4opt_${idx}`);
    fs.writeFileSync(objP, mustBounded(prev, optSrc, optDir, poisonEnv));
    execFileSync('cc', [rt4Obj, objP, '-Wl,-z,noexecstack', '-o', exeP], { cwd: optDir, env: poisonEnv, timeout: 15000 });
    prev = exeP;
  }
  assert(
    fs.readFileSync(path.join(optDir, 'rc4opt_2.o')).equals(fs.readFileSync(path.join(optDir, 'rc4opt_3.o'))),
    'rc4opt_2.o !== rc4opt_3.o'
  );

  return { rc4Exe, rc4optExe: path.join(optDir, 'rc4opt_3'), rt4Obj };
}

// ============================================================================
// Strict PTX 8.0 Structural Validator & Exact Semantic Instruction Simulator
// ============================================================================

function parseAndValidatePtx(ptxText, expectedArch) {
  const text = normLf(ptxText);
  assert.match(text, /^\.version 8\.0$/m, 'missing .version 8.0');
  assert.match(text, new RegExp(`^\\.target ${expectedArch}$`, 'm'), `missing .target ${expectedArch}`);
  assert.match(text, /^\.address_size 64$/m, 'missing .address_size 64');
  assert.equal(/fma/i.test(text), false, 'PTX must contain ZERO fma instructions or references');
  assert.equal(/mad\.rn\.f32/i.test(text), false, 'PTX must contain ZERO fused mad.rn.f32');
  assert.equal(/\.ftz\b/i.test(text), false, 'PTX must NOT use flush-to-zero (.ftz)');

  const lines = text.split('\n');
  const entries = new Map();
  let i = 0;
  while (i < lines.length) {
    const line = lines[i].trim();
    const m = /^\.visible \.entry ([A-Za-z_][A-Za-z0-9_]*)\($/.exec(line);
    if (!m) {
      i++;
      continue;
    }
    const name = m[1];
    assert(!entries.has(name), `duplicate PTX entry ${name}`);
    i++;
    const params = [];
    while (i < lines.length && lines[i].trim() !== ')') {
      const pl = lines[i].trim().replace(/,$/, '');
      const pm = /^\.param \.(u32|s32|u64|s64|b32|b64|f32) ([A-Za-z_][A-Za-z0-9_]*)$/.exec(pl);
      assert(pm, `invalid param declaration in ${name}: ${pl}`);
      params.push({ type: pm[1], name: pm[2] });
      i++;
    }
    assert.equal(lines[i]?.trim(), ')', `missing ')' for ${name}`);
    i++;
    assert.equal(lines[i]?.trim(), '{', `missing '{' for ${name}`);
    i++;

    const regs = new Map();
    const instrs = [];
    const labels = new Map();
    let closed = false;
    while (i < lines.length) {
      const raw = lines[i].trim();
      i++;
      if (!raw || raw.startsWith('//')) continue;
      if (raw === '}') {
        closed = true;
        break;
      }
      const rm = /^\.reg \.(pred|u32|s32|b32|u64|s64|f32) (%[A-Za-z]+)<(\d+)>;$/.exec(raw);
      if (rm) {
        regs.set(rm[2], { type: rm[1], count: Number(rm[3]) });
        continue;
      }
      const lm = /^([A-Za-z_][A-Za-z0-9_]*):$/.exec(raw);
      if (lm) {
        assert(!labels.has(lm[1]), `duplicate label ${lm[1]} in ${name}`);
        labels.set(lm[1], instrs.length);
        continue;
      }
      assert(raw.endsWith(';'), `instruction missing semicolon in ${name}: ${raw}`);
      const stmt = raw.slice(0, -1).trim();
      let pred = null;
      let body = stmt;
      const prm = /^@(%[A-Za-z0-9_]+)\s+(.+)$/.exec(stmt);
      if (prm) {
        pred = prm[1];
        body = prm[2].trim();
      }
      const spaceIdx = body.indexOf(' ');
      const op = spaceIdx < 0 ? body : body.slice(0, spaceIdx);
      const opsStr = spaceIdx < 0 ? '' : body.slice(spaceIdx + 1).trim();
      const args = opsStr ? opsStr.split(',').map(s => s.trim()) : [];
      if (op.startsWith('st.global.')) {
        assert(args[1] && args[1].startsWith('%'), `st.global must store from a register, got ${raw}`);
      }
      instrs.push({ op, args, pred, raw });
    }
    assert(closed, `unclosed entry ${name}`);
    assert(instrs.length > 0 && instrs[instrs.length - 1].op === 'ret', `${name} must end with ret;`);

    // Validate all register refs and branch targets.
    const checkReg = tok => {
      if (!tok.startsWith('%')) return;
      if (tok === '%ctaid.x' || tok === '%ntid.x' || tok === '%tid.x') return;
      const rm2 = /^(%[A-Za-z]+)(\d+)$/.exec(tok);
      assert(rm2, `unrecognized register ${tok} in ${name}`);
      const decl = regs.get(rm2[1]);
      assert(decl, `undeclared register family ${rm2[1]} for ${tok} in ${name}`);
      const idx = Number(rm2[2]);
      assert(idx >= 0 && idx < decl.count, `register index out of range: ${tok} (max < ${decl.count}) in ${name}`);
    };
    for (const ins of instrs) {
      if (ins.pred) checkReg(ins.pred);
      for (const a of ins.args) {
        const bm = /^\[(%[A-Za-z0-9_]+)(?:\+(\d+))?\]$/.exec(a);
        if (bm) checkReg(bm[1]);
        else if (a.startsWith('%')) checkReg(a);
      }
      if (ins.op === 'bra') {
        assert(labels.has(ins.args[0]), `missing branch label ${ins.args[0]} in ${name}`);
      }
    }
    entries.set(name, { name, params, regs, labels, instrs });
  }
  return entries;
}

class PtxMemory {
  constructor() {
    this.nextBase = 0x10000n;
    this.regions = [];
  }
  alloc(bytes) {
    const base = this.nextBase;
    const buf = Buffer.alloc(bytes);
    this.regions.push({ base, end: base + BigInt(bytes), buf });
    this.nextBase += BigInt(Math.max(bytes, 16) + 256);
    return base;
  }
  resolve(addrBig, width) {
    for (const r of this.regions) {
      if (addrBig >= r.base && addrBig + BigInt(width) <= r.end) {
        return { buf: r.buf, off: Number(addrBig - r.base) };
      }
    }
    throw new Error(`PTX simulator invalid memory access at 0x${addrBig.toString(16)} (${width} B)`);
  }
  readU32(addr) {
    const { buf, off } = this.resolve(addr, 4);
    return buf.readUInt32LE(off);
  }
  readS32(addr) {
    const { buf, off } = this.resolve(addr, 4);
    return buf.readInt32LE(off);
  }
  writeU32(addr, val) {
    const { buf, off } = this.resolve(addr, 4);
    buf.writeUInt32LE(val >>> 0, off);
  }
  writeS32(addr, val) {
    const { buf, off } = this.resolve(addr, 4);
    buf.writeInt32LE(val | 0, off);
  }
}

function toS32(v) { return Number(BigInt.asIntN(32, BigInt(v))); }
function toU32(v) { return Number(BigInt.asUintN(32, BigInt(v))); }
function toS64(v) { return BigInt.asIntN(64, BigInt(v)); }
function toU64(v) { return BigInt.asUintN(64, BigInt(v)); }

function f32BitsToFloat(bits) {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32LE(bits >>> 0, 0);
  return b.readFloatLE(0);
}
function floatToF32Bits(f) {
  const b = Buffer.allocUnsafe(4);
  b.writeFloatLE(f, 0);
  return b.readUInt32LE(0);
}

function simulateThread(entry, paramValues, mem, { ctaidX, ntidX, tidX }) {
  const state = new Map();
  const paramMap = new Map();
  entry.params.forEach((p, idx) => paramMap.set(p.name, paramValues[idx]));

  const readVal = tok => {
    if (tok === '%ctaid.x') return BigInt(ctaidX >>> 0);
    if (tok === '%ntid.x') return BigInt(ntidX >>> 0);
    if (tok === '%tid.x') return BigInt(tidX >>> 0);
    if (tok.startsWith('%')) return state.get(tok) ?? 0n;
    if (tok.startsWith('0x')) return BigInt(tok);
    return BigInt(tok);
  };
  const readAddr = tok => {
    const m = /^\[([^\s+\]]+)(?:\+(\d+))?\]$/.exec(tok);
    assert(m, `bad memory operand: ${tok}`);
    if (paramMap.has(m[1])) return paramMap.get(m[1]);
    return readVal(m[1]) + BigInt(m[2] || 0);
  };

  let pc = 0;
  let steps = 0;
  while (pc < entry.instrs.length) {
    assert(++steps < 200000, `PTX simulator step limit exceeded in ${entry.name}`);
    const ins = entry.instrs[pc++];
    if (ins.pred && !readVal(ins.pred)) continue;
    const { op, args } = ins;

    if (op === 'ret') return;
    if (op === 'bra') { pc = entry.labels.get(args[0]); continue; }
    if (op === 'ld.param.u32' || op === 'ld.param.s32' || op === 'ld.param.u64') {
      const pname = args[1].slice(1, -1);
      assert(paramMap.has(pname), `unknown param ${pname}`);
      const pv = paramMap.get(pname);
      state.set(args[0], op === 'ld.param.s32' ? toS64(pv) : toU64(pv));
      continue;
    }
    if (op === 'cvta.to.global.u64') { state.set(args[0], toU64(readVal(args[1]))); continue; }
    if (op === 'mov.u32' || op === 'mov.b32') { state.set(args[0], BigInt(toU32(readVal(args[1])))); continue; }
    if (op === 'mov.s32') { state.set(args[0], BigInt(toS32(readVal(args[1])))); continue; }
    if (op === 'mov.s64') { state.set(args[0], toS64(readVal(args[1]))); continue; }
    if (op === 'mad.lo.u32') { state.set(args[0], BigInt(toU32(readVal(args[1]) * readVal(args[2]) + readVal(args[3])))); continue; }
    if (op === 'mul.wide.u32') { state.set(args[0], toU64(toU32(readVal(args[1]))) * toU64(toU32(readVal(args[2])))); continue; }
    if (op === 'mul.wide.s32') { state.set(args[0], BigInt(toS32(readVal(args[1]))) * BigInt(toS32(readVal(args[2])))); continue; }
    if (op === 'mul.lo.u64') { state.set(args[0], toU64(toU64(readVal(args[1])) * toU64(readVal(args[2])))); continue; }
    if (op === 'cvt.s64.s32') { state.set(args[0], BigInt(toS32(readVal(args[1])))); continue; }
    if (op === 'cvt.s32.s64') { state.set(args[0], BigInt(toS32(readVal(args[1])))); continue; }
    if (op === 'cvt.u64.u32') { state.set(args[0], toU64(toU32(readVal(args[1])))); continue; }
    if (op === 'cvt.u64.s32') { state.set(args[0], toU64(BigInt(toS32(readVal(args[1]))))); continue; }
    if (op === 'add.s64') { state.set(args[0], toS64(toS64(readVal(args[1])) + toS64(readVal(args[2])))); continue; }
    if (op === 'add.u64') { state.set(args[0], toU64(toU64(readVal(args[1])) + toU64(readVal(args[2])))); continue; }
    if (op === 'add.s32') { state.set(args[0], BigInt(toS32(readVal(args[1]) + readVal(args[2])))); continue; }
    if (op === 'add.u32') { state.set(args[0], BigInt(toU32(readVal(args[1]) + readVal(args[2])))); continue; }
    if (op === 'div.u64') { state.set(args[0], toU64(readVal(args[1])) / toU64(readVal(args[2]))); continue; }
    if (op === 'rem.u64') { state.set(args[0], toU64(readVal(args[1])) % toU64(readVal(args[2]))); continue; }
    if (op === 'shl.b64') { state.set(args[0], toU64(toU64(readVal(args[1])) << toU64(readVal(args[2])))); continue; }
    if (op === 'and.b32') { state.set(args[0], BigInt(toU32(readVal(args[1]) & readVal(args[2])))); continue; }
    if (op === 'or.pred') { state.set(args[0], (readVal(args[1]) || readVal(args[2])) ? 1n : 0n); continue; }
    if (op === 'setp.ge.u32') { state.set(args[0], (toU32(readVal(args[1])) >>> 0) >= (toU32(readVal(args[2])) >>> 0) ? 1n : 0n); continue; }
    if (op === 'setp.eq.u32') { state.set(args[0], (toU32(readVal(args[1])) >>> 0) === (toU32(readVal(args[2])) >>> 0) ? 1n : 0n); continue; }
    if (op === 'setp.ne.u32') { state.set(args[0], (toU32(readVal(args[1])) >>> 0) !== (toU32(readVal(args[2])) >>> 0) ? 1n : 0n); continue; }
    if (op === 'setp.ge.u64') { state.set(args[0], toU64(readVal(args[1])) >= toU64(readVal(args[2])) ? 1n : 0n); continue; }
    if (op === 'setp.lt.s64') { state.set(args[0], toS64(readVal(args[1])) < toS64(readVal(args[2])) ? 1n : 0n); continue; }
    if (op === 'setp.gt.s64') { state.set(args[0], toS64(readVal(args[1])) > toS64(readVal(args[2])) ? 1n : 0n); continue; }
    if (op === 'setp.le.s32') { state.set(args[0], toS32(readVal(args[1])) <= toS32(readVal(args[2])) ? 1n : 0n); continue; }
    if (op === 'setp.lt.s32') { state.set(args[0], toS32(readVal(args[1])) < toS32(readVal(args[2])) ? 1n : 0n); continue; }
    if (op === 'setp.ge.s32') { state.set(args[0], toS32(readVal(args[1])) >= toS32(readVal(args[2])) ? 1n : 0n); continue; }
    if (op === 'selp.s32') { state.set(args[0], BigInt(toS32(readVal(args[3]) ? readVal(args[1]) : readVal(args[2])))); continue; }
    if (op === 'selp.b32') { state.set(args[0], BigInt(toU32(readVal(args[3]) ? readVal(args[1]) : readVal(args[2])))); continue; }
    if (op === 'ld.global.s32') { state.set(args[0], BigInt(mem.readS32(readAddr(args[1])))); continue; }
    if (op === 'ld.global.b32') { state.set(args[0], BigInt(mem.readU32(readAddr(args[1])))); continue; }
    if (op === 'st.global.s32') { mem.writeS32(readAddr(args[0]), toS32(readVal(args[1]))); continue; }
    if (op === 'st.global.b32') { mem.writeU32(readAddr(args[0]), toU32(readVal(args[1]))); continue; }
    if (op === 'mul.rn.f32') {
      const a = f32BitsToFloat(toU32(readVal(args[1])));
      const b = f32BitsToFloat(toU32(readVal(args[2])));
      state.set(args[0], BigInt(floatToF32Bits(Math.fround(a * b))));
      continue;
    }
    if (op === 'add.rn.f32') {
      const a = f32BitsToFloat(toU32(readVal(args[1])));
      const b = f32BitsToFloat(toU32(readVal(args[2])));
      state.set(args[0], BigInt(floatToF32Bits(Math.fround(a + b))));
      continue;
    }
    throw new Error(`Unsupported PTX instruction in simulator: ${ins.raw}`);
  }
}

function launchSim(entry, paramValues, mem, blocks, threads) {
  for (let b = 0; b < blocks; b++) {
    for (let t = 0; t < threads; t++) {
      simulateThread(entry, paramValues, mem, { ctaidX: b, ntidX: threads, tidX: t });
    }
  }
}

function writeI32Array(mem, arr) {
  const ptr = mem.alloc(Math.max(arr.length, 1) * 4);
  for (let i = 0; i < arr.length; i++) mem.writeS32(ptr + BigInt(i * 4), arr[i]);
  return ptr;
}

function writeU32Array(mem, arr) {
  const ptr = mem.alloc(Math.max(arr.length, 1) * 4);
  for (let i = 0; i < arr.length; i++) mem.writeU32(ptr + BigInt(i * 4), arr[i] >>> 0);
  return ptr;
}

function allocSentinelLanes(mem, count) {
  const ptr = mem.alloc(Math.max(count, 1) * 16);
  for (let i = 0; i < count; i++) {
    const base = ptr + BigInt(i * 16);
    mem.writeS32(base, 0x5a5a5a5a);
    mem.writeS32(base + 4n, STATUS_UNWRITTEN);
    mem.writeS32(base + 8n, -99);
    mem.writeS32(base + 12n, 0x11223344);
  }
  return ptr;
}

function readLanesI32(mem, ptr, count) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const b = ptr + BigInt(i * 16);
    out.push({
      value: mem.readS32(b),
      status: mem.readS32(b + 4n),
      fault_index: mem.readS32(b + 8n),
      pad: mem.readS32(b + 12n),
    });
  }
  return out;
}

function readLanesF32(mem, ptr, count) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const b = ptr + BigInt(i * 16);
    out.push({
      bits: mem.readU32(b),
      status: mem.readS32(b + 4n),
      fault_index: mem.readS32(b + 8n),
      pad: mem.readS32(b + 12n),
    });
  }
  return out;
}

test('pure-Runelle PTX backend guardrails (zero hardcoded paths, verify_ptx_driver.cu & GPU-less refusal)', () => {
  const forbiddenRe = [
    /\/home\/[A-Za-z0-9_.-]+\//,
    new RegExp(['runelle', 'worktrees/'].join('-')),
  ];
  for (const f of [PTX_SRC_PATH, STAGE4_PTX_MD, VERIFY_DRIVER_CU, HOME_ALL_SH, __filename]) {
    assert.equal(fs.existsSync(f), true, `Missing deliverable: ${f}`);
    const content = normLf(fs.readFileSync(f, 'utf8'));
    for (const re of forbiddenRe) {
      assert.equal(re.test(content), false, `${f} contains forbidden path matching ${re}`);
    }
  }
  const driverSrc = normLf(fs.readFileSync(VERIFY_DRIVER_CU, 'utf8'));
  assert.match(driverSrc, /cuModuleLoadDataEx/);
  assert.match(driverSrc, /runelle_matmul_f32/);

  if (HAS_BASH && !HAS_PTXAS) {
    const res = spawnSync('bash', [HOME_ALL_SH, '--verify-pure-ptx'], { encoding: 'utf8', timeout: 15000 });
    assert.equal(res.status, 2, 'GPU-less --verify-pure-ptx must exit 2 honestly');
    assert.match(res.stderr, /ptxasVerified:\s*false/);
  }
});

test.describe('Pure-Runelle Native PTX 8.0+ Code Generator (runellec-ptx.runelle)', { skip: !IS_LINUX_X64 }, () => {
  let tmp;
  let poisonEnv;
  let ptxBinA;
  let ptxBinB;
  let ptxBinOpt;

  test.before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-ptx-test-'));
    const poisonDir = path.join(tmp, 'poison');
    fs.mkdirSync(poisonDir);
    const cleanEnv = { ...CLEAN_ENV, TMPDIR: tmp };
    poisonEnv = { PATH: `${poisonDir}:/usr/bin:/bin`, LC_ALL: 'C', TMPDIR: tmp };
    for (const tool of ['node', 'rustc', 'as']) {
      fs.writeFileSync(
        path.join(poisonDir, tool),
        `#!/bin/sh\necho "FORBIDDEN_TOOL_INVOKED:${tool}" >&2\nexit 99\n`,
        { mode: 0o755 }
      );
    }

    const { rc4Exe, rc4optExe, rt4Obj } = bootstrapStage4Compilers(tmp, cleanEnv, poisonEnv);

    const buildPtx = (compiler, label) => {
      const exe = path.join(tmp, label);
      execFileSync('/bin/sh', [
        DRIVER_SH, 'build',
        '--rc4', compiler,
        '--runtime-obj', rt4Obj,
        PTX_SRC_PATH,
        '-o', exe,
      ], { cwd: tmp, env: poisonEnv, timeout: 20000 });
      return exe;
    };

    ptxBinA = buildPtx(rc4Exe, 'runellec_ptx_runA');
    ptxBinB = buildPtx(rc4Exe, 'runellec_ptx_runB');
    ptxBinOpt = buildPtx(rc4optExe, 'runellec_ptx_opt');
  });

  test.after(() => {
    if (tmp && fs.existsSync(tmp)) fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('1. rc4_3 and rc4opt_3 compile runellec-ptx.runelle cleanly with byte-identical PTX (runA === runB === opt)', () => {
    assertCleanElfExe(ptxBinA, CLEAN_ENV);
    assertCleanElfExe(ptxBinOpt, CLEAN_ENV);

    const rA = runBounded(ptxBinA, [], { input: STANDARD_ALL_KERNELS, env: poisonEnv });
    const rB = runBounded(ptxBinB, [], { input: STANDARD_ALL_KERNELS, env: poisonEnv });
    const rOpt = runBounded(ptxBinOpt, [], { input: STANDARD_ALL_KERNELS, env: poisonEnv });
    assert.equal(rA.status, 0, rA.stderr.toString());
    assert.equal(rB.status, 0, rB.stderr.toString());
    assert.equal(rOpt.status, 0, rOpt.stderr.toString());

    const ptxA = normLf(rA.stdout.toString('utf8'));
    const ptxB = normLf(rB.stdout.toString('utf8'));
    const ptxOpt = normLf(rOpt.stdout.toString('utf8'));
    assert.equal(ptxA, ptxB, 'runA !== runB for rc4_3-compiled runellec-ptx');
    assert.equal(ptxA, ptxOpt, 'rc4_3 PTX !== rc4opt_3 PTX');
  });

  test('2. Standard (kernel fn) === Spell (incantation art) PTX parity and --arch selection', () => {
    for (const arch of ['sm_75', 'sm_80', 'sm_89', 'sm_120']) {
      const rStd = runBounded(ptxBinA, ['--arch', arch], { input: STANDARD_ALL_KERNELS, env: poisonEnv });
      const rSpl = runBounded(ptxBinA, ['--arch', arch], { input: SPELL_ALL_KERNELS, env: poisonEnv });
      assert.equal(rStd.status, 0, `${arch} std: ${rStd.stderr.toString()}`);
      assert.equal(rSpl.status, 0, `${arch} spell: ${rSpl.stderr.toString()}`);
      const ptxStd = normLf(rStd.stdout.toString('utf8'));
      const ptxSpl = normLf(rSpl.stdout.toString('utf8'));
      assert.equal(ptxStd, ptxSpl, `Standard !== Spell PTX mismatch for ${arch}`);
      const entries = parseAndValidatePtx(ptxStd, arch);
      assert.deepEqual(
        [...entries.keys()],
        ['runelle_add_i32', 'runelle_mul_i32', 'runelle_row_sum_i32', 'runelle_matmul_i32', 'runelle_matmul_f32']
      );
    }

    // Default arch is sm_120, and file input works equivalently to stdin
    const srcFile = path.join(tmp, 'kernels.runelle');
    fs.writeFileSync(srcFile, SPELL_ALL_KERNELS);
    const rDef = runBounded(ptxBinA, [srcFile], { env: poisonEnv });
    assert.equal(rDef.status, 0, rDef.stderr.toString());
    assert.match(normLf(rDef.stdout.toString('utf8')), /^\.target sm_120$/m);
  });

  test('3. Rejects invalid --arch, unknown kernel, duplicates, wrong param count, and empty input', () => {
    const badCases = [
      { args: ['--arch', 'sm_50'], input: STANDARD_ALL_KERNELS },
      { args: ['--arch'], input: STANDARD_ALL_KERNELS },
      { args: [], input: 'program\n' },
      { args: [], input: 'program\nkernel fn unknown_op(a: i32) -> i32 {}\n' },
      { args: [], input: 'program\nkernel fn add_i32(a: i32) -> i32 {}\n' },
      {
        args: [],
        input: 'program\nkernel fn add_i32(a: u32, b: *const i32, c: *const i32, d: *mut LaneI32) -> i32 {}\nincantation art add_i32(a: u32, b: *const i32, c: *const i32, d: *mut LaneI32) -> i32 {}\n',
      },
      { args: [], input: 'program\nkernel art add_i32(a: u32, b: *const i32, c: *const i32, d: *mut LaneI32) -> i32 {}\n' },
    ];
    for (const c of badCases) {
      const r = runBounded(ptxBinA, c.args, { input: c.input, env: poisonEnv });
      assert.equal(r.status, 2, `Expected exit 2 for ${JSON.stringify(c)}, got ${r.status}`);
      assert.equal(r.stdout.length, 0, 'Must emit zero PTX on error');
    }
  });

  test('4. Semantic PTX instruction simulator verifies all 5 kernels (INT_MIN/INT_MAX/overflow/NaN/Inf/-0.0/non-fused RN)', () => {
    const r = runBounded(ptxBinA, ['--arch', 'sm_120'], { input: STANDARD_ALL_KERNELS, env: poisonEnv });
    assert.equal(r.status, 0, r.stderr.toString());
    const ptxText = normLf(r.stdout.toString('utf8'));
    const entries = parseAndValidatePtx(ptxText, 'sm_120');

    // 4a. add_i32
    {
      const mem = new PtxMemory();
      const a = [5, INT32_MAX, INT32_MAX, INT32_MIN, INT32_MIN, 0, -7];
      const b = [-2, 0, 1, 0, -1, 0, 7];
      const pa = writeI32Array(mem, a);
      const pb = writeI32Array(mem, b);
      const pout = allocSentinelLanes(mem, a.length + 1);
      launchSim(entries.get('runelle_add_i32'), [BigInt(a.length), pa, pb, pout], mem, 1, 16);
      const got = readLanesI32(mem, pout, a.length + 1);
      assert.deepEqual(got.slice(0, a.length), [
        { value: 3, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: INT32_MAX, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 2, pad: 0 },
        { value: INT32_MIN, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 4, pad: 0 },
        { value: 0, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 0, status: STATUS_OK, fault_index: -1, pad: 0 },
      ]);
      assert.equal(got[a.length].status, STATUS_UNWRITTEN, 'OOB lane must remain sentinel');
    }

    // 4b. mul_i32
    {
      const mem = new PtxMemory();
      const a = [0, INT32_MIN, INT32_MIN, INT32_MIN, 46340, 46341, -46341];
      const b = [INT32_MIN, 1, -1, INT32_MIN, 46340, 46341, 46341];
      const pa = writeI32Array(mem, a);
      const pb = writeI32Array(mem, b);
      const pout = allocSentinelLanes(mem, a.length);
      launchSim(entries.get('runelle_mul_i32'), [BigInt(a.length), pa, pb, pout], mem, 1, 16);
      assert.deepEqual(readLanesI32(mem, pout, a.length), [
        { value: 0, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: INT32_MIN, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 2, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 3, pad: 0 },
        { value: 2147395600, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 5, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 6, pad: 0 },
      ]);
    }

    // 4c. row_sum_i32 (prefix overflow precedence + cols=0)
    {
      const mem = new PtxMemory();
      const data = [
        1, -2, 3,
        INT32_MAX, 1, -1,
        INT32_MIN, -1, 1,
        INT32_MAX, -INT32_MAX, INT32_MIN,
      ];
      const pd = writeI32Array(mem, data);
      const pout = allocSentinelLanes(mem, 4);
      launchSim(entries.get('runelle_row_sum_i32'), [4n, 3n, pd, pout], mem, 1, 8);
      assert.deepEqual(readLanesI32(mem, pout, 4), [
        { value: 2, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 1, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 1, pad: 0 },
        { value: INT32_MIN, status: STATUS_OK, fault_index: -1, pad: 0 },
      ]);
      const poutEmpty = allocSentinelLanes(mem, 2);
      launchSim(entries.get('runelle_row_sum_i32'), [2n, 0n, pd, poutEmpty], mem, 1, 4);
      assert.deepEqual(readLanesI32(mem, poutEmpty, 2), [
        { value: 0, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 0, status: STATUS_OK, fault_index: -1, pad: 0 },
      ]);
    }

    // 4d. matmul_i32 (batched + mul overflow + prefix sum overflow + k=0)
    {
      const mem = new PtxMemory();
      const a = [
        1, 2, 3,
        4, 5, 6,
        INT32_MAX, 1, -1,
        INT32_MIN, 0, 0,
      ];
      const b = [
        7, 8,
        9, 10,
        11, 12,
        1, -1,
        1, 0,
        1, 0,
      ];
      const pa = writeI32Array(mem, a);
      const pb = writeI32Array(mem, b);
      const pout = allocSentinelLanes(mem, 8);
      launchSim(entries.get('runelle_matmul_i32'), [2n, 2n, 3n, 2n, pa, pb, pout], mem, 1, 16);
      assert.deepEqual(readLanesI32(mem, pout, 8), [
        { value: 58, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 64, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 139, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 154, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 1, pad: 0 }, // INT_MAX + 1 overflows at p=1 despite -1 at p=2
        { value: -INT32_MAX, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: INT32_MIN, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 0, pad: 0 }, // INT_MIN * -1 overflows at p=0
      ]);
      const poutZeroK = allocSentinelLanes(mem, 2);
      launchSim(entries.get('runelle_matmul_i32'), [1n, 2n, 0n, 1n, pa, pb, poutZeroK], mem, 1, 4);
      assert.deepEqual(readLanesI32(mem, poutZeroK, 2), [
        { value: 0, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 0, status: STATUS_OK, fault_index: -1, pad: 0 },
      ]);
    }

    // 4e. matmul_f32: non-fused FMA counterexample, subnormal, -0.0 canon, NaN/Inf precedence, overflow
    {
      // Confirm non-fused FMA counterexample against repo's exact binary32 oracle
      const fmaPairs = [
        ['3f800001', '3f7fffff'], // (1 + 2^-23)*(1 - 2^-24) -> RN product is 1.0f (0x3f800000)
        ['bf800000', '3f800000'], // -1.0f
      ];
      const exactBits = exactF32Dot(fmaPairs) >>> 0;
      assert.equal(exactBits, 0x00000000, 'non-fused RN dot must equal +0.0 (unlike FMA 0x337fffff)');

      const mem = new PtxMemory();
      // Shape: batches=1, m=4, k=3, n=2 (8 output lanes)
      // Row 0: col0 = FMA counterexample (+0.0), col1 = subnormal 0x00000003 * 0.5 = 0x00000002
      // Row 1: col0 = -0.0 * 1.0 -> +0.0, col1 = -0.0 * -1.0 -> +0.0
      // Row 2: col0 = FLT_MAX*1 + FLT_MAX*1 (overflow at p=1) vs qNaN at p=2 -> NaN(3) fault_index=2!
      //        col1 = -Inf input at p=0 -> Inf(4) fault_index=0
      // Row 3: col0 = arithmetic mul overflow (FLT_MAX * 2.0 at p=0) -> Inf(4) fault_index=0
      //        col1 = signaling negative NaN at p=1 -> NaN(3) fault_index=1
      const a = [
        0x3f800001, 0xbf800000, 0x00000000,
        0x80000000, 0x00000000, 0x00000000,
        0x7f7fffff, 0x7f7fffff, 0x7fc01234,
        0x7f7fffff, 0x00000000, 0x00000000,
      ];
      const b = [
        0x3f7fffff, 0x00000003,
        0x3f800000, 0x00000000,
        0x3f800000, 0x3f000000,
      ];
      // Use a clean 1x2x3x2 layout for exact row/col mapping above:
      const b2 = [
        0x3f7fffff, 0x3f000000, // p=0
        0x3f800000, 0x00000000, // p=1
        0x3f800000, 0x3f800000, // p=2
      ];
      // Verify 4 individual targeted matmul_f32 launches:
      // Launch A: FMA counterexample + subnormal
      const paA = writeU32Array(mem, [0x3f800001, 0xbf800000, 0x00000003, 0x80000000]);
      const pbA = writeU32Array(mem, [0x3f7fffff, 0x3f800000]);
      const outA = allocSentinelLanes(mem, 2);
      launchSim(entries.get('runelle_matmul_f32'), [1n, 2n, 2n, 1n, paA, pbA, outA], mem, 1, 4);
      // Row 0: (1+2^-23)*(1-2^-24) + (-1)*1 = +0.0 (0x00000000)
      // Row 1: 0x00000003*(1-2^-24) + (-0.0)*1 = subnormal 0x00000003 (preserved, no FTZ)
      assert.deepEqual(readLanesF32(mem, outA, 2), [
        { bits: 0x00000000, status: STATUS_OK, fault_index: -1, pad: 0 },
        { bits: 0x00000003, status: STATUS_OK, fault_index: -1, pad: 0 },
      ]);
      // Subnormal exact rounding check: 0x00000003 * 0.5 (0x3f000000) = 0x00000002 (ties-to-even)
      const paSub = writeU32Array(mem, [0x00000003, 0x80000000]);
      const pbSub = writeU32Array(mem, [0x3f000000, 0x3f800000]);
      const outSub = allocSentinelLanes(mem, 1);
      launchSim(entries.get('runelle_matmul_f32'), [1n, 1n, 2n, 1n, paSub, pbSub, outSub], mem, 1, 2);
      assert.deepEqual(readLanesF32(mem, outSub, 1), [
        { bits: 0x00000002, status: STATUS_OK, fault_index: -1, pad: 0 },
      ]);
      // -0.0 canonicalization: (-1.0 * +0.0) + (-0.0 * 1.0) -> +0.0 (0x00000000)
      const paNegZ = writeU32Array(mem, [0xbf800000, 0x80000000]);
      const pbNegZ = writeU32Array(mem, [0x00000000, 0x3f800000]);
      const outNegZ = allocSentinelLanes(mem, 1);
      launchSim(entries.get('runelle_matmul_f32'), [1n, 1n, 2n, 1n, paNegZ, pbNegZ, outNegZ], mem, 1, 2);
      assert.deepEqual(readLanesF32(mem, outNegZ, 1), [
        { bits: 0x00000000, status: STATUS_OK, fault_index: -1, pad: 0 },
      ]);
      // Input NaN precedence over earlier arithmetic overflow (FLT_MAX+FLT_MAX overflows at p=1, qNaN at p=2)
      const paPrec = writeU32Array(mem, [0x7f7fffff, 0x7f7fffff, 0x7fc01234]);
      const pbPrec = writeU32Array(mem, [0x3f800000, 0x3f800000, 0x3f800000]);
      const outPrec = allocSentinelLanes(mem, 1);
      launchSim(entries.get('runelle_matmul_f32'), [1n, 1n, 3n, 1n, paPrec, pbPrec, outPrec], mem, 1, 2);
      assert.deepEqual(readLanesF32(mem, outPrec, 1), [
        { bits: 0x00000000, status: STATUS_FLOAT_NAN, fault_index: 2, pad: 0 },
      ]);
      // Input -Inf, OK, and negative signaling NaN (all multiply by b[0]=1.0f)
      const paErr = writeU32Array(mem, [0xff800000, 0x3f800000, 0xff800001]);
      const pbErr = writeU32Array(mem, [0x3f800000]);
      const outErr = allocSentinelLanes(mem, 3);
      launchSim(entries.get('runelle_matmul_f32'), [1n, 3n, 1n, 1n, paErr, pbErr, outErr], mem, 1, 8);
      assert.deepEqual(readLanesF32(mem, outErr, 3), [
        { bits: 0x00000000, status: STATUS_FLOAT_INF, fault_index: 0, pad: 0 },
        { bits: 0x3f800000, status: STATUS_OK, fault_index: -1, pad: 0 },
        { bits: 0x00000000, status: STATUS_FLOAT_NAN, fault_index: 0, pad: 0 },
      ]);
      // Arithmetic mul overflow: FLT_MAX * 2.0f -> STATUS_FLOAT_INF (4) at p=0
      const paMulOv = writeU32Array(mem, [0x7f7fffff]);
      const pbMulOv = writeU32Array(mem, [0x40000000]);
      const outMulOv = allocSentinelLanes(mem, 1);
      launchSim(entries.get('runelle_matmul_f32'), [1n, 1n, 1n, 1n, paMulOv, pbMulOv, outMulOv], mem, 1, 2);
      assert.deepEqual(readLanesF32(mem, outMulOv, 1), [
        { bits: 0x00000000, status: STATUS_FLOAT_INF, fault_index: 0, pad: 0 },
      ]);
      // k == 0 -> +0.0, STATUS_OK, fault_index = -1
      const outZeroK = allocSentinelLanes(mem, 1);
      launchSim(entries.get('runelle_matmul_f32'), [1n, 1n, 0n, 1n, paSub, pbSub, outZeroK], mem, 1, 2);
      assert.deepEqual(readLanesF32(mem, outZeroK, 1), [
        { bits: 0x00000000, status: STATUS_OK, fault_index: -1, pad: 0 },
      ]);
    }
  });

  test('5. ptxas hardware assembly validation (honestly reports ptxasVerified: false when ptxas is absent)', () => {
    const r = runBounded(ptxBinA, ['--arch', 'sm_120'], { input: STANDARD_ALL_KERNELS, env: poisonEnv });
    assert.equal(r.status, 0, r.stderr.toString());
    const ptxPath = path.join(tmp, 'runelle_kernels.ptx');
    fs.writeFileSync(ptxPath, r.stdout);

    const statusReport = { ptxasVerified: false, arch: 'sm_120' };
    if (HAS_PTXAS) {
      const cubinPath = path.join(tmp, 'runelle_kernels.cubin');
      const res = spawnSync('ptxas', ['-arch=sm_120', ptxPath, '-o', cubinPath], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 30000,
      });
      assert.equal(res.status, 0, `ptxas rejected pure-Runelle PTX: ${res.stderr}`);
      assert.equal(fs.existsSync(cubinPath), true);
      statusReport.ptxasVerified = true;
    } else {
      assert.equal(statusReport.ptxasVerified, false);
    }
    assert.equal(typeof statusReport.ptxasVerified, 'boolean');
  });
});
