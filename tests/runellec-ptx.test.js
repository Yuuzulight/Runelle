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
const COLAB_IPYNB = path.join(REPO_ROOT, 'compiler', 'cuda-kit', 'runelle-colab-gpu.ipynb');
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
const STATUS_FUEL_EXHAUSTED = 9;
const STATUS_DIV_ZERO = 10;
const STATUS_BOUNDS = 11;
const STATUS_GEIS = 12;

// All 12 kernels in Standard syntax (5 core + 5 AI/ML + 2 general compiled @gpu)
const STANDARD_ALL_12_KERNELS = `program
// 5 core checked GPU kernels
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
// 5 new high-throughput & local AI/ML kernels
kernel fn add_i32_vec4(count: u32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 {
  return 0
}
kernel fn matmul_f32_tiled(batches: i32, m: i32, k: i32, n: i32, a: *const u32, b: *const u32, out: *mut LaneF32) -> i32 {
  return 0
}
kernel fn rmsnorm_f32(rows: u32, cols: u32, x: *const u32, weight: *const u32, eps_bits: u32, out: *mut LaneF32) -> i32 {
  return 0
}
kernel fn softmax_f32(rows: u32, cols: u32, x: *const u32, out: *mut LaneF32) -> i32 {
  return 0
}
kernel fn q8_matvec_f32(rows: u32, cols: u32, w_q8: *const i8, row_scales: *const u32, x_f32: *const u32, out: *mut LaneF32) -> i32 {
  return 0
}
// 2 general compiled @gpu kernels
@gpu kernel fn user_affine_div(a: *const i32, n: Int, denom: Int, scale: Int) -> Int {
  let id = tid()
  geis scale > 0
  let x = load_i32(a, id, n)
  let scaled = x * scale
  if id >= 0 && (x & 1) == 0 {
    return (scaled / denom) + ((x << 1) ^ 3) - (scaled % denom)
  } else {
    return (scaled / denom) - (x >> 1)
  }
}
@gpu kernel fn user_loop_sum(data: *const i32, n: Int, limit: Int) -> Int {
  let id = tid()
  geis limit >= 0
  let mut acc = 0
  let mut i = 0
  while i < limit {
    if i >= n {
      break
    }
    let v = load_i32(data, i, n)
    if v == 0 {
      i = i + 1
      continue
    }
    acc = acc + v
    i = i + 1
  }
  return acc + id
}
`;

// Byte-identical Spell counterpart for all 12 kernels
const SPELL_ALL_12_KERNELS = `system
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
incantation art add_i32_vec4(count: u32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 {
  return 0
}
incantation art matmul_f32_tiled(batches: i32, m: i32, k: i32, n: i32, a: *const u32, b: *const u32, out: *mut LaneF32) -> i32 {
  return 0
}
incantation art rmsnorm_f32(rows: u32, cols: u32, x: *const u32, weight: *const u32, eps_bits: u32, out: *mut LaneF32) -> i32 {
  return 0
}
incantation art softmax_f32(rows: u32, cols: u32, x: *const u32, out: *mut LaneF32) -> i32 {
  return 0
}
incantation art q8_matvec_f32(rows: u32, cols: u32, w_q8: *const i8, row_scales: *const u32, x_f32: *const u32, out: *mut LaneF32) -> i32 {
  return 0
}
@gpu incantation art user_affine_div(a: *const i32, n: Int, denom: Int, scale: Int) -> Int {
  bind id = tid()
  geis scale > 0
  bind x = load_i32(a, id, n)
  bind scaled = x * scale
  if id >= 0 && (x & 1) == 0 {
    return (scaled / denom) + ((x << 1) ^ 3) - (scaled % denom)
  } else {
    return (scaled / denom) - (x >> 1)
  }
}
@gpu incantation art user_loop_sum(data: *const i32, n: Int, limit: Int) -> Int {
  bind id = tid()
  geis limit >= 0
  bind mut acc = 0
  bind mut i = 0
  while i < limit {
    if i >= n {
      break
    }
    bind v = load_i32(data, i, n)
    if v == 0 {
      set i = i + 1
      continue
    }
    set acc = acc + v
    set i = i + 1
  }
  return acc + id
}
`;

const EXPECTED_12_ENTRIES = [
  'runelle_add_i32',
  'runelle_mul_i32',
  'runelle_row_sum_i32',
  'runelle_matmul_i32',
  'runelle_matmul_f32',
  'runelle_add_i32_vec4',
  'runelle_matmul_f32_tiled',
  'runelle_rmsnorm_f32',
  'runelle_softmax_f32',
  'runelle_q8_matvec_f32',
  'runelle_user_affine_div',
  'runelle_user_loop_sum',
];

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
// Strict PTX 8.0 Structural Validator & Multi-Thread Semantic Simulator
// ============================================================================

const SPECIAL_REGS = new Set(['%ctaid.x', '%ctaid.y', '%ctaid.z', '%ntid.x', '%ntid.y', '%tid.x', '%tid.y']);

function splitPtxOperands(opsStr) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of opsStr) {
    if (ch === '{' || ch === '[') depth++;
    if (ch === '}' || ch === ']') depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function parseVectorRegs(tok) {
  const m = /^\{(.+)\}$/.exec(tok);
  if (!m) return null;
  return m[1].split(',').map(s => s.trim());
}

function parseAndValidatePtx(ptxText, expectedArch) {
  const text = normLf(ptxText);
  assert.match(text, /^\.version 8\.0$/m, 'missing .version 8.0');
  assert.match(text, new RegExp(`^\\.target ${expectedArch}$`, 'm'), `missing .target ${expectedArch}`);
  assert.match(text, /^\.address_size 64$/m, 'missing .address_size 64');
  assert.equal(/fma/i.test(text), false, 'PTX must contain ZERO fma instructions or references');
  assert.equal(/mad\.rn\.f32/i.test(text), false, 'PTX must contain ZERO fused mad.rn.f32');
  assert.equal(/\.ftz\b/i.test(text), false, 'PTX must NOT use flush-to-zero (.ftz)');
  assert.equal(/rsqrt\.approx/i.test(text), false, 'PTX must NOT use rsqrt.approx');
  assert.equal(/ex2\.approx/i.test(text), false, 'PTX must NOT use ex2.approx');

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
    const shared = new Map();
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
      const sm = /^\.shared \.align (\d+) \.b8 ([A-Za-z_][A-Za-z0-9_]*)\[(\d+)\];$/.exec(raw);
      if (sm) {
        shared.set(sm[2], { align: Number(sm[1]), bytes: Number(sm[3]) });
        continue;
      }
      const rm = /^\.reg \.(pred|u32|s32|b32|u64|s64|f32) (%[A-Za-z]+)<(\d+)>;$/.exec(raw);
      if (rm) {
        const cnt = Number(rm[3]);
        assert(cnt >= 1, `register declaration must have count >= 1 in ${name}: ${raw}`);
        regs.set(rm[2], { type: rm[1], count: cnt });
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
      let predNeg = false;
      let body = stmt;
      const prm = /^@(!?)(%[A-Za-z0-9_]+)\s+(.+)$/.exec(stmt);
      if (prm) {
        predNeg = prm[1] === '!';
        pred = prm[2];
        body = prm[3].trim();
      }
      const spaceIdx = body.indexOf(' ');
      const op = spaceIdx < 0 ? body : body.slice(0, spaceIdx);
      const opsStr = spaceIdx < 0 ? '' : body.slice(spaceIdx + 1).trim();
      const args = opsStr ? splitPtxOperands(opsStr) : [];
      if (op.startsWith('st.global.')) {
        assert(args[1] && (args[1].startsWith('%') || args[1].startsWith('{')), `st.global must store from a register, got ${raw}`);
      }
      instrs.push({ op, args, pred, predNeg, raw });
    }
    assert(closed, `unclosed entry ${name}`);
    assert(instrs.length > 0 && instrs[instrs.length - 1].op === 'ret', `${name} must end with ret;`);

    const regType = tok => {
      if (SPECIAL_REGS.has(tok)) return 'u32';
      const rm2 = /^(%[A-Za-z]+)(\d+)$/.exec(tok);
      assert(rm2, `unrecognized register ${tok} in ${name}`);
      const decl = regs.get(rm2[1]);
      assert(decl, `undeclared register family ${rm2[1]} for ${tok} in ${name}`);
      const idx = Number(rm2[2]);
      assert(idx >= 0 && idx < decl.count, `register index out of range: ${tok} (max < ${decl.count}) in ${name}`);
      return decl.type;
    };

    // Strict register validation + signed/unsigned type checks matching ptxas
    for (const ins of instrs) {
      if (ins.pred) assert.equal(regType(ins.pred), 'pred', `non-pred guard ${ins.pred} in ${ins.raw}`);
      for (const a of ins.args) {
        const vr = parseVectorRegs(a);
        if (vr) {
          vr.forEach(regType);
          continue;
        }
        const bm = /^\[(%[A-Za-z0-9_]+)(?:\+(\d+))?\]$/.exec(a);
        if (bm) regType(bm[1]);
        else if (a.startsWith('%')) regType(a);
      }
      if (ins.op === 'bra') {
        assert(labels.has(ins.args[0]), `missing branch label ${ins.args[0]} in ${name}`);
      }
      if (ins.op === 'add.s32' || ins.op === 'sub.s32' || ins.op === 'div.s32' || ins.op === 'rem.s32') {
        for (const a of ins.args) if (a.startsWith('%')) assert.equal(regType(a), 's32', `ptxas type mismatch in ${name}: ${ins.raw}`);
      }
      if (ins.op === 'add.u32' || ins.op === 'sub.u32') {
        for (const a of ins.args) if (a.startsWith('%')) assert.equal(regType(a), 'u32', `ptxas type mismatch in ${name}: ${ins.raw}`);
      }
      if (ins.op === 'shl.b32' || ins.op === 'shr.s32' || ins.op === 'shr.u32') {
        if (ins.args[2] && ins.args[2].startsWith('%')) {
          assert.equal(regType(ins.args[2]), 'u32', `shift count must be .u32 in ${name}: ${ins.raw}`);
        }
      }
      if (ins.op === 'mov.u64' && shared.has(ins.args[1])) {
        assert.equal(regType(ins.args[0]), 'u64', `shared addr must be .u64 in ${name}: ${ins.raw}`);
      }
    }
    entries.set(name, { name, params, regs, shared, labels, instrs });
  }
  return entries;
}

class PtxMemory {
  constructor() {
    this.nextBase = 0x10000n;
    this.regions = [];
  }
  alloc(bytes, align = 16) {
    const rem = Number(this.nextBase % BigInt(align));
    if (rem !== 0) this.nextBase += BigInt(align - rem);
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
  readS8(addr) {
    const { buf, off } = this.resolve(addr, 1);
    return buf.readInt8(off);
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
  writeS8(addr, val) {
    const { buf, off } = this.resolve(addr, 1);
    buf.writeInt8(val, off);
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
function rniF32ToS32(f) {
  const bits = floatToF32Bits(f);
  const sign = (bits & 0x80000000) ? -1 : 1;
  const exp = ((bits >>> 23) & 0xff) - 127;
  if (exp < -1) return 0;
  const mant = (bits & 0x007fffff) | 0x00800000;
  if (exp === -1) return (bits & 0x007fffff) === 0 ? 0 : sign;
  if (exp >= 23) {
    if (exp >= 31) return sign < 0 ? INT32_MIN : INT32_MAX;
    return sign * (mant << (exp - 23));
  }
  const shift = 23 - exp;
  const ip = mant >>> shift;
  const rem = mant & ((1 << shift) - 1);
  const half = 1 << (shift - 1);
  const mag = (rem > half || (rem === half && (ip & 1) !== 0)) ? ip + 1 : ip;
  return sign * mag;
}

function createThreadState(entry, paramValues, mem, sharedMem, sharedAddrs, ids) {
  const state = new Map();
  const paramMap = new Map();
  entry.params.forEach((p, idx) => paramMap.set(p.name, paramValues[idx]));
  return {
    pc: 0,
    steps: 0,
    done: false,
    waitingBarrier: false,
    state,
    paramMap,
    mem,
    sharedMem,
    sharedAddrs,
    ids,
  };
}

function stepThread(entry, th) {
  const { state, paramMap, mem, sharedMem, sharedAddrs, ids } = th;
  const readVal = tok => {
    if (tok === '%ctaid.x') return BigInt(ids.ctaidX >>> 0);
    if (tok === '%ctaid.y') return BigInt(ids.ctaidY >>> 0);
    if (tok === '%ctaid.z') return BigInt(ids.ctaidZ >>> 0);
    if (tok === '%ntid.x') return BigInt(ids.ntidX >>> 0);
    if (tok === '%ntid.y') return BigInt(ids.ntidY >>> 0);
    if (tok === '%tid.x') return BigInt(ids.tidX >>> 0);
    if (tok === '%tid.y') return BigInt(ids.tidY >>> 0);
    if (sharedAddrs.has(tok)) return sharedAddrs.get(tok);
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

  while (!th.done && th.pc < entry.instrs.length) {
    assert(++th.steps < 500000, `PTX simulator step limit exceeded in ${entry.name}`);
    const ins = entry.instrs[th.pc++];
    if (ins.pred) {
      const pv = !!readVal(ins.pred);
      if (ins.predNeg ? pv : !pv) continue;
    }
    const { op, args } = ins;

    if (op === 'ret') { th.done = true; return; }
    if (op === 'bar.sync') { th.waitingBarrier = true; return; }
    if (op === 'bra') { th.pc = entry.labels.get(args[0]); continue; }
    if (op === 'ld.param.u32' || op === 'ld.param.s32' || op === 'ld.param.u64') {
      const pname = args[1].slice(1, -1);
      assert(paramMap.has(pname), `unknown param ${pname}`);
      const pv = paramMap.get(pname);
      state.set(args[0], op === 'ld.param.s32' ? BigInt(toS32(pv)) : toU64(pv));
      continue;
    }
    if (op === 'cvta.to.global.u64') { state.set(args[0], toU64(readVal(args[1]))); continue; }
    if (op === 'mov.u32' || op === 'mov.b32') { state.set(args[0], BigInt(toU32(readVal(args[1])))); continue; }
    if (op === 'mov.s32') { state.set(args[0], BigInt(toS32(readVal(args[1])))); continue; }
    if (op === 'mov.s64') { state.set(args[0], toS64(readVal(args[1]))); continue; }
    if (op === 'mov.u64') { state.set(args[0], toU64(readVal(args[1]))); continue; }
    if (op === 'mad.lo.u32') { state.set(args[0], BigInt(toU32(readVal(args[1]) * readVal(args[2]) + readVal(args[3])))); continue; }
    if (op === 'mul.wide.u32') { state.set(args[0], toU64(toU32(readVal(args[1]))) * toU64(toU32(readVal(args[2])))); continue; }
    if (op === 'mul.wide.s32') { state.set(args[0], BigInt(toS32(readVal(args[1]))) * BigInt(toS32(readVal(args[2])))); continue; }
    if (op === 'mul.lo.u64') { state.set(args[0], toU64(toU64(readVal(args[1])) * toU64(readVal(args[2])))); continue; }
    if (op === 'cvt.s64.s32') { state.set(args[0], BigInt(toS32(readVal(args[1])))); continue; }
    if (op === 'cvt.s32.s64') { state.set(args[0], BigInt(toS32(readVal(args[1])))); continue; }
    if (op === 'cvt.u64.u32') { state.set(args[0], toU64(toU32(readVal(args[1])))); continue; }
    if (op === 'cvt.u64.s32') { state.set(args[0], toU64(BigInt(toS32(readVal(args[1]))))); continue; }
    if (op === 'cvt.rn.f32.u32') { state.set(args[0], BigInt(floatToF32Bits(Math.fround(toU32(readVal(args[1])))))); continue; }
    if (op === 'cvt.rn.f32.s32') { state.set(args[0], BigInt(floatToF32Bits(Math.fround(toS32(readVal(args[1])))))); continue; }
    if (op === 'cvt.rni.s32.f32') { state.set(args[0], BigInt(rniF32ToS32(f32BitsToFloat(toU32(readVal(args[1])))))); continue; }
    if (op === 'neg.s64') { state.set(args[0], toS64(-toS64(readVal(args[1])))); continue; }
    if (op === 'add.s64') { state.set(args[0], toS64(toS64(readVal(args[1])) + toS64(readVal(args[2])))); continue; }
    if (op === 'sub.s64') { state.set(args[0], toS64(toS64(readVal(args[1])) - toS64(readVal(args[2])))); continue; }
    if (op === 'add.u64') { state.set(args[0], toU64(toU64(readVal(args[1])) + toU64(readVal(args[2])))); continue; }
    if (op === 'add.s32') { state.set(args[0], BigInt(toS32(readVal(args[1]) + readVal(args[2])))); continue; }
    if (op === 'sub.s32') { state.set(args[0], BigInt(toS32(readVal(args[1]) - readVal(args[2])))); continue; }
    if (op === 'add.u32') { state.set(args[0], BigInt(toU32(readVal(args[1]) + readVal(args[2])))); continue; }
    if (op === 'sub.u32') { state.set(args[0], BigInt(toU32(readVal(args[1]) - readVal(args[2])))); continue; }
    if (op === 'div.u64') { state.set(args[0], toU64(readVal(args[1])) / toU64(readVal(args[2]))); continue; }
    if (op === 'rem.u64') { state.set(args[0], toU64(readVal(args[1])) % toU64(readVal(args[2]))); continue; }
    if (op === 'div.s32') {
      const a = toS32(readVal(args[1]));
      const b = toS32(readVal(args[2]));
      assert(b !== 0 && !(a === INT32_MIN && b === -1), `unguarded div.s32 trap in ${entry.name}`);
      state.set(args[0], BigInt(Math.trunc(a / b) | 0));
      continue;
    }
    if (op === 'rem.s32') {
      const a = toS32(readVal(args[1]));
      const b = toS32(readVal(args[2]));
      assert(b !== 0 && !(a === INT32_MIN && b === -1), `unguarded rem.s32 trap in ${entry.name}`);
      state.set(args[0], BigInt((a % b) | 0));
      continue;
    }
    if (op === 'shl.b64') { state.set(args[0], toU64(toU64(readVal(args[1])) << toU64(readVal(args[2])))); continue; }
    if (op === 'shl.b32') { state.set(args[0], BigInt(toU32(toU32(readVal(args[1])) << (toU32(readVal(args[2])) & 31)))); continue; }
    if (op === 'shr.u32') { state.set(args[0], BigInt((toU32(readVal(args[1])) >>> (toU32(readVal(args[2])) & 31)) >>> 0)); continue; }
    if (op === 'shr.s32') { state.set(args[0], BigInt(toS32(readVal(args[1])) >> (toU32(readVal(args[2])) & 31))); continue; }
    if (op === 'and.b32') { state.set(args[0], BigInt(toU32(readVal(args[1]) & readVal(args[2])))); continue; }
    if (op === 'or.b32') { state.set(args[0], BigInt(toU32(readVal(args[1]) | readVal(args[2])))); continue; }
    if (op === 'xor.b32') { state.set(args[0], BigInt(toU32(readVal(args[1]) ^ readVal(args[2])))); continue; }
    if (op === 'not.b32') { state.set(args[0], BigInt(toU32(~readVal(args[1])))); continue; }
    if (op === 'and.b64') { state.set(args[0], toU64(toU64(readVal(args[1])) & toU64(readVal(args[2])))); continue; }
    if (op === 'or.b64') { state.set(args[0], toU64(toU64(readVal(args[1])) | toU64(readVal(args[2])))); continue; }
    if (op === 'or.pred') { state.set(args[0], (readVal(args[1]) || readVal(args[2])) ? 1n : 0n); continue; }
    if (op === 'and.pred') { state.set(args[0], (readVal(args[1]) && readVal(args[2])) ? 1n : 0n); continue; }
    if (op === 'setp.ge.u32') { state.set(args[0], (toU32(readVal(args[1])) >>> 0) >= (toU32(readVal(args[2])) >>> 0) ? 1n : 0n); continue; }
    if (op === 'setp.eq.u32') { state.set(args[0], (toU32(readVal(args[1])) >>> 0) === (toU32(readVal(args[2])) >>> 0) ? 1n : 0n); continue; }
    if (op === 'setp.ne.u32') { state.set(args[0], (toU32(readVal(args[1])) >>> 0) !== (toU32(readVal(args[2])) >>> 0) ? 1n : 0n); continue; }
    if (op === 'setp.ge.u64') { state.set(args[0], toU64(readVal(args[1])) >= toU64(readVal(args[2])) ? 1n : 0n); continue; }
    if (op === 'setp.gt.u64') { state.set(args[0], toU64(readVal(args[1])) > toU64(readVal(args[2])) ? 1n : 0n); continue; }
    if (op === 'setp.ne.u64') { state.set(args[0], toU64(readVal(args[1])) !== toU64(readVal(args[2])) ? 1n : 0n); continue; }
    if (op === 'setp.lt.s64') { state.set(args[0], toS64(readVal(args[1])) < toS64(readVal(args[2])) ? 1n : 0n); continue; }
    if (op === 'setp.gt.s64') { state.set(args[0], toS64(readVal(args[1])) > toS64(readVal(args[2])) ? 1n : 0n); continue; }
    if (op === 'setp.eq.s32') { state.set(args[0], toS32(readVal(args[1])) === toS32(readVal(args[2])) ? 1n : 0n); continue; }
    if (op === 'setp.ne.s32') { state.set(args[0], toS32(readVal(args[1])) !== toS32(readVal(args[2])) ? 1n : 0n); continue; }
    if (op === 'setp.le.s32') { state.set(args[0], toS32(readVal(args[1])) <= toS32(readVal(args[2])) ? 1n : 0n); continue; }
    if (op === 'setp.lt.s32') { state.set(args[0], toS32(readVal(args[1])) < toS32(readVal(args[2])) ? 1n : 0n); continue; }
    if (op === 'setp.ge.s32') { state.set(args[0], toS32(readVal(args[1])) >= toS32(readVal(args[2])) ? 1n : 0n); continue; }
    if (op === 'setp.gt.s32') { state.set(args[0], toS32(readVal(args[1])) > toS32(readVal(args[2])) ? 1n : 0n); continue; }
    if (op === 'setp.lt.f32') { state.set(args[0], f32BitsToFloat(toU32(readVal(args[1]))) < f32BitsToFloat(toU32(readVal(args[2]))) ? 1n : 0n); continue; }
    if (op === 'setp.gt.f32') { state.set(args[0], f32BitsToFloat(toU32(readVal(args[1]))) > f32BitsToFloat(toU32(readVal(args[2]))) ? 1n : 0n); continue; }
    if (op === 'selp.s32') { state.set(args[0], BigInt(toS32(readVal(args[3]) ? readVal(args[1]) : readVal(args[2])))); continue; }
    if (op === 'selp.b32') { state.set(args[0], BigInt(toU32(readVal(args[3]) ? readVal(args[1]) : readVal(args[2])))); continue; }
    if (op === 'ld.global.s8') { state.set(args[0], BigInt(mem.readS8(readAddr(args[1])))); continue; }
    if (op === 'ld.global.s32') { state.set(args[0], BigInt(mem.readS32(readAddr(args[1])))); continue; }
    if (op === 'ld.global.b32') { state.set(args[0], BigInt(mem.readU32(readAddr(args[1])))); continue; }
    if (op === 'ld.global.v4.s32') {
      const addr = readAddr(args[1]);
      assert.equal(addr & 15n, 0n, `unaligned ld.global.v4.s32 at 0x${addr.toString(16)}`);
      const vr = parseVectorRegs(args[0]);
      assert.equal(vr.length, 4);
      for (let j = 0; j < 4; j++) state.set(vr[j], BigInt(mem.readS32(addr + BigInt(j * 4))));
      continue;
    }
    if (op === 'st.global.v4.s32') {
      const addr = readAddr(args[0]);
      assert.equal(addr & 15n, 0n, `unaligned st.global.v4.s32 at 0x${addr.toString(16)}`);
      const vr = parseVectorRegs(args[1]);
      assert.equal(vr.length, 4);
      for (let j = 0; j < 4; j++) mem.writeS32(addr + BigInt(j * 4), toS32(readVal(vr[j])));
      continue;
    }
    if (op === 'st.global.s32') { mem.writeS32(readAddr(args[0]), toS32(readVal(args[1]))); continue; }
    if (op === 'st.global.b32') { mem.writeU32(readAddr(args[0]), toU32(readVal(args[1]))); continue; }
    if (op === 'st.shared.b32') { sharedMem.writeU32(readAddr(args[0]), toU32(readVal(args[1]))); continue; }
    if (op === 'ld.shared.b32') { state.set(args[0], BigInt(sharedMem.readU32(readAddr(args[1])))); continue; }
    if (op === 'mul.rn.f32') {
      state.set(args[0], BigInt(floatToF32Bits(Math.fround(f32BitsToFloat(toU32(readVal(args[1]))) * f32BitsToFloat(toU32(readVal(args[2])))))));
      continue;
    }
    if (op === 'add.rn.f32') {
      state.set(args[0], BigInt(floatToF32Bits(Math.fround(f32BitsToFloat(toU32(readVal(args[1]))) + f32BitsToFloat(toU32(readVal(args[2])))))));
      continue;
    }
    if (op === 'sub.rn.f32') {
      state.set(args[0], BigInt(floatToF32Bits(Math.fround(f32BitsToFloat(toU32(readVal(args[1]))) - f32BitsToFloat(toU32(readVal(args[2])))))));
      continue;
    }
    if (op === 'div.rn.f32') {
      state.set(args[0], BigInt(floatToF32Bits(Math.fround(f32BitsToFloat(toU32(readVal(args[1]))) / f32BitsToFloat(toU32(readVal(args[2])))))));
      continue;
    }
    if (op === 'sqrt.rn.f32') {
      state.set(args[0], BigInt(floatToF32Bits(Math.fround(Math.sqrt(f32BitsToFloat(toU32(readVal(args[1]))))))));
      continue;
    }
    throw new Error(`Unsupported PTX instruction in simulator: ${ins.raw}`);
  }
}

function launchSim3D(entry, paramValues, mem, grid, block) {
  const [gx, gy, gz] = grid;
  const [bx, by] = block;
  for (let cz = 0; cz < gz; cz++) {
    for (let cy = 0; cy < gy; cy++) {
      for (let cx = 0; cx < gx; cx++) {
        const sharedMem = new PtxMemory();
        const sharedAddrs = new Map();
        for (const [sname, meta] of entry.shared.entries()) {
          sharedAddrs.set(sname, sharedMem.alloc(meta.bytes, meta.align));
        }
        const threads = [];
        for (let ty = 0; ty < by; ty++) {
          for (let tx = 0; tx < bx; tx++) {
            threads.push(createThreadState(entry, paramValues, mem, sharedMem, sharedAddrs, {
              ctaidX: cx, ctaidY: cy, ctaidZ: cz, ntidX: bx, ntidY: by, tidX: tx, tidY: ty,
            }));
          }
        }
        while (threads.some(t => !t.done)) {
          for (const th of threads) {
            if (!th.done && !th.waitingBarrier) stepThread(entry, th);
          }
          const active = threads.filter(t => !t.done);
          if (active.length === 0) break;
          assert(active.every(t => t.waitingBarrier), `bar.sync deadlock detected in ${entry.name}`);
          for (const th of active) th.waitingBarrier = false;
        }
      }
    }
  }
}

function launchSim(entry, paramValues, mem, blocks, threads) {
  launchSim3D(entry, paramValues, mem, [blocks, 1, 1], [threads, 1]);
}

function writeI8Array(mem, arr) {
  const ptr = mem.alloc(Math.max(arr.length, 1), 16);
  for (let i = 0; i < arr.length; i++) mem.writeS8(ptr + BigInt(i), arr[i]);
  return ptr;
}

function writeI32Array(mem, arr, align = 16) {
  const ptr = mem.alloc(Math.max(arr.length, 1) * 4, align);
  for (let i = 0; i < arr.length; i++) mem.writeS32(ptr + BigInt(i * 4), arr[i]);
  return ptr;
}

function writeU32Array(mem, arr) {
  const ptr = mem.alloc(Math.max(arr.length, 1) * 4, 16);
  for (let i = 0; i < arr.length; i++) mem.writeU32(ptr + BigInt(i * 4), arr[i] >>> 0);
  return ptr;
}

function allocSentinelLanes(mem, count, align = 16) {
  const ptr = mem.alloc(Math.max(count, 1) * 16, align);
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

function jsExpMinimaxRnBits(zBits) {
  const f = f32BitsToFloat(zBits >>> 0);
  if (f < f32BitsToFloat(0xc2ae0000)) return 0;
  const t = Math.fround(f * f32BitsToFloat(0x3fb8aa3b));
  let k = rniF32ToS32(t);
  if (k > 0) k = 0;
  if (k < -126) return 0;
  const fk = Math.fround(k);
  const hi = Math.fround(fk * f32BitsToFloat(0x3f317200));
  let r = Math.fround(f - hi);
  const lo = Math.fround(fk * f32BitsToFloat(0x35bfbe8e));
  r = Math.fround(r - lo);
  const cs = [0x39500d01, 0x3ab60b61, 0x3c088889, 0x3d2aaaab, 0x3e2aaaab, 0x3f000000, 0x3f800000, 0x3f800000];
  let p = f32BitsToFloat(cs[0]);
  for (let i = 1; i < cs.length; i++) {
    p = Math.fround(Math.fround(p * r) + f32BitsToFloat(cs[i]));
  }
  const scale = f32BitsToFloat(((k + 127) << 23) >>> 0);
  const out = floatToF32Bits(Math.fround(p * scale));
  return out === 0x80000000 ? 0 : out;
}

test('pure-Runelle PTX backend guardrails (zero hardcoded paths, verify_ptx_driver.cu & GPU-less refusal)', () => {
  const forbiddenRe = [
    /\/home\/[A-Za-z0-9_.-]+\//,
    new RegExp(['runelle', 'worktrees/'].join('-')),
  ];
  for (const f of [PTX_SRC_PATH, STAGE4_PTX_MD, VERIFY_DRIVER_CU, HOME_ALL_SH, COLAB_IPYNB, __filename]) {
    assert.equal(fs.existsSync(f), true, `Missing deliverable: ${f}`);
    const content = normLf(fs.readFileSync(f, 'utf8'));
    for (const re of forbiddenRe) {
      assert.equal(re.test(content), false, `${f} contains forbidden path matching ${re}`);
    }
  }
  const driverSrc = normLf(fs.readFileSync(VERIFY_DRIVER_CU, 'utf8'));
  assert.match(driverSrc, /cuDevicePrimaryCtxRetain/);
  assert.match(driverSrc, /cuDevicePrimaryCtxRelease/);
  assert.match(driverSrc, /cuModuleLoadDataEx/);
  for (const name of EXPECTED_12_ENTRIES) {
    assert.match(driverSrc, new RegExp(name), `verify_ptx_driver.cu missing ${name}`);
  }
  const nb = JSON.parse(fs.readFileSync(COLAB_IPYNB, 'utf8'));
  assert.equal(nb.cells.length, 6);

  if (HAS_BASH && !HAS_PTXAS) {
    const res = spawnSync('bash', [HOME_ALL_SH, '--verify-pure-ptx'], { encoding: 'utf8', timeout: 15000 });
    assert.equal(res.status, 2, 'GPU-less --verify-pure-ptx must exit 2 honestly');
    assert.match(res.stderr, /ptxasVerified:\s*false/);
  }
});

test.describe('Pure-Runelle Native PTX 8.0+ Code Generator v2 (runellec-ptx.runelle, 12 kernels)', { skip: !IS_LINUX_X64 }, () => {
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

  test('1. rc4_3 and rc4opt_3 compile runellec-ptx.runelle cleanly with byte-identical PTX (all 12 kernels, runA === runB === opt)', () => {
    assertCleanElfExe(ptxBinA, CLEAN_ENV);
    assertCleanElfExe(ptxBinOpt, CLEAN_ENV);

    const rA = runBounded(ptxBinA, [], { input: STANDARD_ALL_12_KERNELS, env: poisonEnv });
    const rB = runBounded(ptxBinB, [], { input: STANDARD_ALL_12_KERNELS, env: poisonEnv });
    const rOpt = runBounded(ptxBinOpt, [], { input: STANDARD_ALL_12_KERNELS, env: poisonEnv });
    assert.equal(rA.status, 0, rA.stderr.toString());
    assert.equal(rB.status, 0, rB.stderr.toString());
    assert.equal(rOpt.status, 0, rOpt.stderr.toString());

    const ptxA = normLf(rA.stdout.toString('utf8'));
    const ptxB = normLf(rB.stdout.toString('utf8'));
    const ptxOpt = normLf(rOpt.stdout.toString('utf8'));
    assert.equal(ptxA, ptxB, 'runA !== runB for rc4_3-compiled runellec-ptx');
    assert.equal(ptxA, ptxOpt, 'rc4_3 PTX !== rc4opt_3 PTX');
  });

  test('2. Standard === Spell byte-identical PTX across all 12 kernels and --arch selection', () => {
    for (const arch of ['sm_75', 'sm_80', 'sm_89', 'sm_120']) {
      const rStd = runBounded(ptxBinA, ['--arch', arch], { input: STANDARD_ALL_12_KERNELS, env: poisonEnv });
      const rSpl = runBounded(ptxBinA, ['--arch', arch], { input: SPELL_ALL_12_KERNELS, env: poisonEnv });
      assert.equal(rStd.status, 0, `${arch} std: ${rStd.stderr.toString()}`);
      assert.equal(rSpl.status, 0, `${arch} spell: ${rSpl.stderr.toString()}`);
      const ptxStd = normLf(rStd.stdout.toString('utf8'));
      const ptxSpl = normLf(rSpl.stdout.toString('utf8'));
      assert.equal(ptxStd, ptxSpl, `Standard !== Spell PTX mismatch for ${arch}`);
      const entries = parseAndValidatePtx(ptxStd, arch);
      assert.deepEqual([...entries.keys()], EXPECTED_12_ENTRIES);
    }

    const srcFile = path.join(tmp, 'kernels12.runelle');
    fs.writeFileSync(srcFile, SPELL_ALL_12_KERNELS);
    const rDef = runBounded(ptxBinA, [srcFile], { env: poisonEnv });
    assert.equal(rDef.status, 0, rDef.stderr.toString());
    assert.match(normLf(rDef.stdout.toString('utf8')), /^\.target sm_120$/m);
  });

  test('3. Rejects invalid --arch, empty general kernel, duplicates, wrong param count, immutable assign, bad intrinsics & dangling @gpu', () => {
    const badCases = [
      { args: ['--arch', 'sm_50'], input: STANDARD_ALL_12_KERNELS },
      { args: ['--arch'], input: STANDARD_ALL_12_KERNELS },
      { args: [], input: 'program\n' },
      { args: [], input: 'program\nkernel fn unknown_op(a: i32) -> i32 {}\n' },
      { args: [], input: 'program\nkernel fn add_i32(a: i32) -> i32 {}\n' },
      {
        args: [],
        input: 'program\nkernel fn add_i32(a: u32, b: *const i32, c: *const i32, d: *mut LaneI32) -> i32 {}\nincantation art add_i32(a: u32, b: *const i32, c: *const i32, d: *mut LaneI32) -> i32 {}\n',
      },
      { args: [], input: 'program\nkernel art add_i32(a: u32, b: *const i32, c: *const i32, d: *mut LaneI32) -> i32 {}\n' },
      { args: [], input: 'program\n@gpu kernel fn k(x: Int) -> Int { x = 1\n return x }\n' },
      { args: [], input: 'program\n@gpu kernel fn k(x: Int) -> Int { return y }\n' },
      { args: [], input: 'program\n@gpu kernel fn k(x: Int) -> Int { break\n return x }\n' },
      { args: [], input: 'program\n@gpu kernel fn k(x: Int) -> Int { return load_i32(x, 0, 1) }\n' },
      { args: [], input: 'program\n@gpu\n' },
      { args: [], input: 'program\n@gpu kernel fn k(a: *const i32) -> Int { return a }\n' },
      { args: [], input: 'program\n@gpu kernel fn k(x: Int) -> Int { return 2147483648 }\n' },
    ];
    for (const c of badCases) {
      const r = runBounded(ptxBinA, c.args, { input: c.input, env: poisonEnv });
      assert.equal(r.status, 2, `Expected exit 2 for ${JSON.stringify(c)}, got ${r.status}`);
      assert.equal(r.stdout.length, 0, 'Must emit zero PTX on error');
    }
  });

  test('4. Semantic PTX simulator verifies 5 core kernels (INT_MIN/INT_MAX/overflow/NaN/Inf/-0.0/non-fused RN)', () => {
    const r = runBounded(ptxBinA, ['--arch', 'sm_120'], { input: STANDARD_ALL_12_KERNELS, env: poisonEnv });
    assert.equal(r.status, 0, r.stderr.toString());
    const entries = parseAndValidatePtx(normLf(r.stdout.toString('utf8')), 'sm_120');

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
      assert.equal(got[a.length].status, STATUS_UNWRITTEN);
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

    // 4c. row_sum_i32
    {
      const mem = new PtxMemory();
      const pd = writeI32Array(mem, [1, -2, 3, INT32_MAX, 1, -1, INT32_MIN, -1, 1, INT32_MAX, -INT32_MAX, INT32_MIN]);
      const pout = allocSentinelLanes(mem, 4);
      launchSim(entries.get('runelle_row_sum_i32'), [4n, 3n, pd, pout], mem, 1, 8);
      assert.deepEqual(readLanesI32(mem, pout, 4), [
        { value: 2, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 1, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 1, pad: 0 },
        { value: INT32_MIN, status: STATUS_OK, fault_index: -1, pad: 0 },
      ]);
    }

    // 4d. matmul_i32
    {
      const mem = new PtxMemory();
      const pa = writeI32Array(mem, [1, 2, 3, 4, 5, 6, INT32_MAX, 1, -1, INT32_MIN, 0, 0]);
      const pb = writeI32Array(mem, [7, 8, 9, 10, 11, 12, 1, -1, 1, 0, 1, 0]);
      const pout = allocSentinelLanes(mem, 8);
      launchSim(entries.get('runelle_matmul_i32'), [2n, 2n, 3n, 2n, pa, pb, pout], mem, 1, 16);
      assert.deepEqual(readLanesI32(mem, pout, 8), [
        { value: 58, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 64, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 139, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 154, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 1, pad: 0 },
        { value: -INT32_MAX, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: INT32_MIN, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 0, pad: 0 },
      ]);
    }

    // 4e. matmul_f32 (non-fused FMA counterexample, subnormals, -0.0 canon, NaN precedence)
    {
      const exactBits = exactF32Dot([['3f800001', '3f7fffff'], ['bf800000', '3f800000']]) >>> 0;
      assert.equal(exactBits, 0x00000000);
      const mem = new PtxMemory();
      const pa = writeU32Array(mem, [0x3f800001, 0xbf800000, 0x00000003, 0x80000000]);
      const pb = writeU32Array(mem, [0x3f7fffff, 0x3f800000]);
      const pout = allocSentinelLanes(mem, 2);
      launchSim(entries.get('runelle_matmul_f32'), [1n, 2n, 2n, 1n, pa, pb, pout], mem, 1, 4);
      assert.deepEqual(readLanesF32(mem, pout, 2), [
        { bits: 0x00000000, status: STATUS_OK, fault_index: -1, pad: 0 },
        { bits: 0x00000003, status: STATUS_OK, fault_index: -1, pad: 0 },
      ]);
    }
  });

  test('5. Semantic PTX simulator verifies 5 new high-throughput & AI/ML kernels', () => {
    const r = runBounded(ptxBinOpt, ['--arch', 'sm_120'], { input: STANDARD_ALL_12_KERNELS, env: poisonEnv });
    assert.equal(r.status, 0, r.stderr.toString());
    const ptxText = normLf(r.stdout.toString('utf8'));
    assert.match(ptxText, /ld\.global\.v4\.s32/);
    assert.match(ptxText, /st\.global\.v4\.s32/);
    assert.match(ptxText, /bar\.sync 0;/);
    assert.match(ptxText, /sqrt\.rn\.f32/);
    assert.match(ptxText, /div\.rn\.f32/);
    assert.match(ptxText, /ld\.global\.s8/);
    const entries = parseAndValidatePtx(ptxText, 'sm_120');

    // 5a. add_i32_vec4 (aligned vec4 fast path + scalar tail + unaligned pointer fallback)
    {
      const mem = new PtxMemory();
      const a = [5, INT32_MAX, INT32_MAX, INT32_MIN, INT32_MIN, 0, -7, 100, 1, INT32_MAX, -5];
      const b = [-2, 0, 1, 0, -1, 0, 7, -200, 2, 1, 5];
      const pa = writeI32Array(mem, a, 16);
      const pb = writeI32Array(mem, b, 16);
      const pout = allocSentinelLanes(mem, a.length + 1, 16);
      launchSim(entries.get('runelle_add_i32_vec4'), [BigInt(a.length), pa, pb, pout], mem, 1, 8);
      const got = readLanesI32(mem, pout, a.length + 1);
      assert.deepEqual(got.slice(0, a.length), [
        { value: 3, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: INT32_MAX, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 2, pad: 0 },
        { value: INT32_MIN, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 4, pad: 0 },
        { value: 0, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 0, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: -100, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 3, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 9, pad: 0 },
        { value: 0, status: STATUS_OK, fault_index: -1, pad: 0 },
      ]);
      assert.equal(got[a.length].status, STATUS_UNWRITTEN);

      // Unaligned base pointer (offset +4 bytes) exercises scalar fallback cleanly
      const paUn = mem.alloc(20, 16) + 4n;
      for (let i = 0; i < 4; i++) mem.writeS32(paUn + BigInt(i * 4), [1, 2, INT32_MAX, 4][i]);
      const pbUn = writeI32Array(mem, [10, 20, 1, 40], 16);
      const poutUn = allocSentinelLanes(mem, 4, 16);
      launchSim(entries.get('runelle_add_i32_vec4'), [4n, paUn, pbUn, poutUn], mem, 1, 4);
      assert.deepEqual(readLanesI32(mem, poutUn, 4), [
        { value: 11, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 22, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 2, pad: 0 },
        { value: 44, status: STATUS_OK, fault_index: -1, pad: 0 },
      ]);
    }

    // 5b. matmul_f32_tiled (16x16 shared + bar.sync 0; multi-tile 2x17x18x17 matches scalar matmul_f32 bit-for-bit!)
    {
      const batches = 2, m = 17, k = 18, n = 17;
      const a = new Array(batches * m * k).fill(0x3f000000);
      const b = new Array(batches * k * n).fill(0x3e800000);
      // Batch 0, (0,0): FMA counterexample -> +0.0
      a[0] = 0x3f800001; a[1] = 0xbf800000;
      for (let p = 2; p < k; p++) a[p] = 0;
      b[0] = 0x3f7fffff; b[n] = 0x3f800000;
      // Batch 1, (16,16): overflow at p=1 overridden by qNaN at p=17 (across tile boundary!)
      const aOff = m * k + 16 * k;
      const bOff = k * n;
      a[aOff + 0] = 0x7f7fffff; a[aOff + 1] = 0x7f7fffff; a[aOff + 17] = 0x7fc01234;
      b[bOff + 0 * n + 16] = 0x40000000;
      b[bOff + 1 * n + 16] = 0x40000000;
      b[bOff + 17 * n + 16] = 0x3f800000;

      const mem = new PtxMemory();
      const pa = writeU32Array(mem, a);
      const pb = writeU32Array(mem, b);
      const total = batches * m * n;
      const outTiled = allocSentinelLanes(mem, total);
      const outScalar = allocSentinelLanes(mem, total);
      launchSim3D(entries.get('runelle_matmul_f32_tiled'), [BigInt(batches), BigInt(m), BigInt(k), BigInt(n), pa, pb, outTiled], mem, [2, 2, 2], [16, 16]);
      launchSim(entries.get('runelle_matmul_f32'), [BigInt(batches), BigInt(m), BigInt(k), BigInt(n), pa, pb, outScalar], mem, Math.ceil(total / 64), 64);

      const tiledLanes = readLanesF32(mem, outTiled, total);
      const scalarLanes = readLanesF32(mem, outScalar, total);
      assert.deepEqual(tiledLanes, scalarLanes, 'matmul_f32_tiled must match scalar matmul_f32 bit-for-bit');
      assert.deepEqual(tiledLanes[0], { bits: 0x00000000, status: STATUS_OK, fault_index: -1, pad: 0 });
      assert.deepEqual(tiledLanes[total - 1], { bits: 0x00000000, status: STATUS_FLOAT_NAN, fault_index: 17, pad: 0 });

      // k == 0
      const outZ = allocSentinelLanes(mem, 2);
      launchSim3D(entries.get('runelle_matmul_f32_tiled'), [1n, 2n, 0n, 1n, pa, pb, outZ], mem, [1, 1, 1], [16, 16]);
      assert.deepEqual(readLanesF32(mem, outZ, 2), [
        { bits: 0, status: STATUS_OK, fault_index: -1, pad: 0 },
        { bits: 0, status: STATUS_OK, fault_index: -1, pad: 0 },
      ]);
    }

    // 5c. rmsnorm_f32 (OK + NaN/Inf + negative eps sqrt->NaN + 0/0->NaN + -0.0/subnormal)
    {
      const mem = new PtxMemory();
      const x = [
        floatToF32Bits(1.0), floatToF32Bits(-2.0), floatToF32Bits(3.0), floatToF32Bits(-4.0),
        floatToF32Bits(0.5), 0x7fc00001, floatToF32Bits(1.0), floatToF32Bits(2.0),
        0x80000000, 0x00000003, floatToF32Bits(2.0), floatToF32Bits(0.0),
      ];
      const w = [floatToF32Bits(1.0), floatToF32Bits(0.5), floatToF32Bits(-1.5), floatToF32Bits(2.0)];
      const eps = 0x3727c5ac; // 1e-5f
      const px = writeU32Array(mem, x);
      const pw = writeU32Array(mem, w);
      const pout = allocSentinelLanes(mem, 12);
      launchSim(entries.get('runelle_rmsnorm_f32'), [3n, 4n, px, pw, BigInt(eps), pout], mem, 1, 8);
      const got = readLanesF32(mem, pout, 12);
      // Verify row 0 exact RN calculation: sum_sq = 30, mean = 7.5, denom = sqrt(7.5 + 1e-5)
      const sumSq = Math.fround(Math.fround(Math.fround(1 + 4) + 9) + 16);
      const denom = Math.fround(Math.sqrt(Math.fround(Math.fround(sumSq / 4) + f32BitsToFloat(eps))));
      for (let j = 0; j < 4; j++) {
        const expBits = floatToF32Bits(Math.fround(Math.fround(f32BitsToFloat(x[j]) / denom) * f32BitsToFloat(w[j])));
        assert.deepEqual(got[j], { bits: expBits === 0x80000000 ? 0 : expBits, status: STATUS_OK, fault_index: -1, pad: 0 });
      }
      // Row 1: row-atomic NaN fault at col=1
      for (let j = 0; j < 4; j++) {
        assert.deepEqual(got[4 + j], { bits: 0, status: STATUS_FLOAT_NAN, fault_index: 1, pad: 0 });
      }
      // Row 2: OK (preserves subnormal + canonicalizes -0.0)
      assert.equal(got[8].status, STATUS_OK);
      assert.equal(got[8].bits, 0);

      // Fault injection: negative eps -> sqrt(neg) = NaN (status 3, fault_index -1)
      const pNegEps = allocSentinelLanes(mem, 4);
      launchSim(entries.get('runelle_rmsnorm_f32'), [1n, 4n, px, pw, BigInt(floatToF32Bits(-100.0)), pNegEps], mem, 1, 4);
      assert.deepEqual(readLanesF32(mem, pNegEps, 4)[0], { bits: 0, status: STATUS_FLOAT_NAN, fault_index: -1, pad: 0 });

      // Fault injection: Inf eps -> STATUS_FLOAT_INF (4, fault_index -1)
      const pInfEps = allocSentinelLanes(mem, 4);
      launchSim(entries.get('runelle_rmsnorm_f32'), [1n, 4n, px, pw, 0x7f800000n, pInfEps], mem, 1, 4);
      assert.deepEqual(readLanesF32(mem, pInfEps, 4)[0], { bits: 0, status: STATUS_FLOAT_INF, fault_index: -1, pad: 0 });

      // Fault injection: all zeros with eps=0 -> 0/0 = NaN (status 3, fault_index 0)
      const pZero = writeU32Array(mem, [0, 0]);
      const pZOut = allocSentinelLanes(mem, 2);
      launchSim(entries.get('runelle_rmsnorm_f32'), [1n, 2n, pZero, pw, 0n, pZOut], mem, 1, 4);
      assert.deepEqual(readLanesF32(mem, pZOut, 2)[0], { bits: 0, status: STATUS_FLOAT_NAN, fault_index: 0, pad: 0 });
    }

    // 5d. softmax_f32 (bit-identical against JS Horner minimax RN oracle + extreme range + +Inf fault)
    {
      const mem = new PtxMemory();
      const x = [
        floatToF32Bits(-2.0), floatToF32Bits(0.0), floatToF32Bits(1.5), floatToF32Bits(-100.0),
        floatToF32Bits(1.0), floatToF32Bits(2.0), 0x7f800000, floatToF32Bits(3.0),
        0xff7fffff, 0x7f7fffff, floatToF32Bits(0.0), 0x80000000, // [-FLT_MAX, +FLT_MAX, 0, -0]
      ];
      const px = writeU32Array(mem, x);
      const pout = allocSentinelLanes(mem, 12);
      launchSim(entries.get('runelle_softmax_f32'), [3n, 4n, px, pout], mem, 1, 8);
      const got = readLanesF32(mem, pout, 12);

      // Verify row 0 bit-for-bit against exact JS mirror of Cody-Waite degree-7 Horner minimax RN
      const r0Max = floatToF32Bits(1.5);
      const exps = [0, 1, 2, 3].map(j => {
        const z = floatToF32Bits(Math.fround(f32BitsToFloat(x[j]) - f32BitsToFloat(r0Max)));
        return jsExpMinimaxRnBits(z);
      });
      let sum = 0;
      for (const e of exps) sum = Math.fround(sum + f32BitsToFloat(e));
      let probSum = 0;
      for (let j = 0; j < 4; j++) {
        const pBits = floatToF32Bits(Math.fround(f32BitsToFloat(exps[j]) / sum));
        assert.deepEqual(got[j], { bits: pBits === 0x80000000 ? 0 : pBits, status: STATUS_OK, fault_index: -1, pad: 0 });
        probSum += f32BitsToFloat(got[j].bits);
      }
      assert(Math.abs(probSum - 1.0) < 1e-5, `softmax probs should sum to 1, got ${probSum}`);
      assert.equal(got[3].bits, 0); // exp(-101.5) underflows cleanly to +0.0

      // Row 1: row-atomic +Inf fault at col=2
      for (let j = 0; j < 4; j++) {
        assert.deepEqual(got[4 + j], { bits: 0, status: STATUS_FLOAT_INF, fault_index: 2, pad: 0 });
      }
      // Row 2: extreme finite range puts probability 1.0 at col=1, 0.0 elsewhere
      assert.deepEqual(got.slice(8, 12), [
        { bits: 0, status: STATUS_OK, fault_index: -1, pad: 0 },
        { bits: 0x3f800000, status: STATUS_OK, fault_index: -1, pad: 0 },
        { bits: 0, status: STATUS_OK, fault_index: -1, pad: 0 },
        { bits: 0, status: STATUS_OK, fault_index: -1, pad: 0 },
      ]);
    }

    // 5e. q8_matvec_f32 (signed int8 -128..127 + scale NaN + x NaN + scale mul overflow + cols=0)
    {
      const mem = new PtxMemory();
      const w = [1, -2, 3, -4, -128, 0, 127, 1, 5, 5, 5, 5, 2, -2, 2, -2];
      const scales = [floatToF32Bits(0.5), floatToF32Bits(0.25), 0x7fc00002, 0x7f7fffff];
      const x = [floatToF32Bits(2.0), floatToF32Bits(-3.0), floatToF32Bits(1.5), 0x80000000];
      const pw = writeI8Array(mem, w);
      const ps = writeU32Array(mem, scales);
      const px = writeU32Array(mem, x);
      const pout = allocSentinelLanes(mem, 4);
      launchSim(entries.get('runelle_q8_matvec_f32'), [4n, 4n, pw, ps, px, pout], mem, 1, 8);
      assert.deepEqual(readLanesF32(mem, pout, 4), [
        // row 0: (2 + 6 + 4.5 + 0) * 0.5 = 6.25
        { bits: floatToF32Bits(6.25), status: STATUS_OK, fault_index: -1, pad: 0 },
        // row 1: (-256 + 0 + 190.5 + 0) * 0.25 = -16.375
        { bits: floatToF32Bits(-16.375), status: STATUS_OK, fault_index: -1, pad: 0 },
        // row 2: NaN row scale -> fault_index = -1
        { bits: 0, status: STATUS_FLOAT_NAN, fault_index: -1, pad: 0 },
        // row 3: (4 + 6 + 3 + 0) = 13, 13 * FLT_MAX -> Inf, fault_index = -1
        { bits: 0, status: STATUS_FLOAT_INF, fault_index: -1, pad: 0 },
      ]);
      // x NaN fault -> fault_index = col index (1)
      const pxBad = writeU32Array(mem, [floatToF32Bits(1.0), 0x7fc00001, 0, 0]);
      const poutBad = allocSentinelLanes(mem, 1);
      launchSim(entries.get('runelle_q8_matvec_f32'), [1n, 4n, pw, ps, pxBad, poutBad], mem, 1, 4);
      assert.deepEqual(readLanesF32(mem, poutBad, 1), [
        { bits: 0, status: STATUS_FLOAT_NAN, fault_index: 1, pad: 0 },
      ]);
    }
  });

  test('6. General checked @gpu kernel compiler verifies arbitrary bodies + all fault injections (overflow/div0/fuel/bounds/geis)', () => {
    const r = runBounded(ptxBinA, ['--arch', 'sm_120'], { input: STANDARD_ALL_12_KERNELS, env: poisonEnv });
    assert.equal(r.status, 0, r.stderr.toString());
    const entries = parseAndValidatePtx(normLf(r.stdout.toString('utf8')), 'sm_120');

    // 6a. user_affine_div (OK even/odd, OOB, div0, INT_MIN/-1, geis, overflow)
    {
      const fn = entries.get('runelle_user_affine_div');
      const mem = new PtxMemory();
      const pa = writeI32Array(mem, [4, 5, -6, 7]);
      // OK + OOB (lane 4 >= n=4)
      const pOut = allocSentinelLanes(mem, 5);
      launchSim(fn, [5n, 16n, pa, 4n, 3n, 2n, pOut], mem, 1, 8);
      assert.deepEqual(readLanesI32(mem, pOut, 5), [
        // id=0, x=4 (even): scaled=8, (8/3) + ((8)^3) - (8%3) = 2 + 11 - 2 = 11
        { value: 11, status: STATUS_OK, fault_index: -1, pad: 0 },
        // id=1, x=5 (odd): scaled=10, (10/3) - (5>>1) = 3 - 2 = 1
        { value: 1, status: STATUS_OK, fault_index: -1, pad: 0 },
        // id=2, x=-6 (even): scaled=-12, (-12/3) + ((-12)^3) - (-12%3) = -4 + (-9) - 0 = -13
        { value: -13, status: STATUS_OK, fault_index: -1, pad: 0 },
        // id=3, x=7 (odd): scaled=14, (14/3) - (7>>1) = 4 - 3 = 1
        { value: 1, status: STATUS_OK, fault_index: -1, pad: 0 },
        // id=4: OOB fault_index=4
        { value: 0, status: STATUS_BOUNDS, fault_index: 4, pad: 0 },
      ]);
      // div0
      const pDiv0 = allocSentinelLanes(mem, 2);
      launchSim(fn, [2n, 16n, pa, 4n, 0n, 1n, pDiv0], mem, 1, 4);
      assert.deepEqual(readLanesI32(mem, pDiv0, 2), [
        { value: 0, status: STATUS_DIV_ZERO, fault_index: 0, pad: 0 },
        { value: 0, status: STATUS_DIV_ZERO, fault_index: 1, pad: 0 },
      ]);
      // INT_MIN / -1 -> STATUS_DIV_ZERO
      const pMin = writeI32Array(mem, [INT32_MIN]);
      const pMinOut = allocSentinelLanes(mem, 1);
      launchSim(fn, [1n, 16n, pMin, 1n, -1n, 1n, pMinOut], mem, 1, 2);
      assert.deepEqual(readLanesI32(mem, pMinOut, 1), [
        { value: 0, status: STATUS_DIV_ZERO, fault_index: 0, pad: 0 },
      ]);
      // geis (scale=0) -> STATUS_GEIS
      const pGeis = allocSentinelLanes(mem, 2);
      launchSim(fn, [2n, 16n, pa, 4n, 1n, 0n, pGeis], mem, 1, 4);
      assert.deepEqual(readLanesI32(mem, pGeis, 2), [
        { value: 0, status: STATUS_GEIS, fault_index: 0, pad: 0 },
        { value: 0, status: STATUS_GEIS, fault_index: 1, pad: 0 },
      ]);
      // overflow (INT_MAX * 2) -> STATUS_OVERFLOW
      const pOvArr = writeI32Array(mem, [INT32_MAX]);
      const pOvOut = allocSentinelLanes(mem, 1);
      launchSim(fn, [1n, 16n, pOvArr, 1n, 1n, 2n, pOvOut], mem, 1, 2);
      assert.deepEqual(readLanesI32(mem, pOvOut, 1), [
        { value: 0, status: STATUS_OVERFLOW, fault_index: 0, pad: 0 },
      ]);
    }

    // 6b. user_loop_sum (continue/break, fuel exhaustion, geis, overflow)
    {
      const fn = entries.get('runelle_user_loop_sum');
      const mem = new PtxMemory();
      const pd = writeI32Array(mem, [3, 0, 4, 5]);
      const pOk = allocSentinelLanes(mem, 4);
      launchSim(fn, [4n, 16n, pd, 4n, 6n, pOk], mem, 1, 8);
      assert.deepEqual(readLanesI32(mem, pOk, 4), [
        { value: 12, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 13, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 14, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 15, status: STATUS_OK, fault_index: -1, pad: 0 },
      ]);
      // fuel=2 on 4 iterations -> STATUS_FUEL_EXHAUSTED (9), fault_index=2
      const pFuel = allocSentinelLanes(mem, 2);
      launchSim(fn, [2n, 2n, pd, 4n, 4n, pFuel], mem, 1, 4);
      assert.deepEqual(readLanesI32(mem, pFuel, 2), [
        { value: 0, status: STATUS_FUEL_EXHAUSTED, fault_index: 2, pad: 0 },
        { value: 0, status: STATUS_FUEL_EXHAUSTED, fault_index: 2, pad: 0 },
      ]);
      // geis (limit=-1) -> STATUS_GEIS (12)
      const pGeis = allocSentinelLanes(mem, 1);
      launchSim(fn, [1n, 16n, pd, 4n, -1n, pGeis], mem, 1, 2);
      assert.deepEqual(readLanesI32(mem, pGeis, 1), [
        { value: 0, status: STATUS_GEIS, fault_index: 0, pad: 0 },
      ]);
      // overflow in loop body
      const pdOv = writeI32Array(mem, [INT32_MAX, 1]);
      const pOv = allocSentinelLanes(mem, 1);
      launchSim(fn, [1n, 16n, pdOv, 2n, 2n, pOv], mem, 1, 2);
      assert.deepEqual(readLanesI32(mem, pOv, 1), [
        { value: 0, status: STATUS_OVERFLOW, fault_index: 0, pad: 0 },
      ]);
    }

    // 6c. Extra general @gpu kernel: short-circuit && / ||, shadowing, ~, -INT_MIN, shift checks, hex, else if
    {
      const extraSrc = `program
@gpu kernel fn edge_ops(mode: Int, v: Int, arr: *const i32, len: Int) -> Int {
  let id = tid()
  if mode == 0 {
    if id < len && load_i32(arr, id, len) > 0 {
      let v = 99
      return v
    } else if id >= len || v == 0 {
      return ~0x0000000f
    } else {
      return -v
    }
  } else if mode == 1 {
    return 1 << v
  } else {
    return (-2147483648) % v
  }
}
`;
      const extraR = runBounded(ptxBinA, ['--arch', 'sm_120'], { input: extraSrc, env: poisonEnv });
      assert.equal(extraR.status, 0, extraR.stderr.toString());
      const eEntries = parseAndValidatePtx(normLf(extraR.stdout.toString('utf8')), 'sm_120');
      const eFn = eEntries.get('runelle_edge_ops');
      const mem = new PtxMemory();
      const parr = writeI32Array(mem, [5, -1]);

      // mode=0: lane 0 -> shadowed 99, lane 1 -> -v, lane 2 -> short-circuit OOB-safe ~0xf = -16
      const o0 = allocSentinelLanes(mem, 3);
      launchSim(eFn, [3n, 8n, 0n, 7n, parr, 2n, o0], mem, 1, 4);
      assert.deepEqual(readLanesI32(mem, o0, 3), [
        { value: 99, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: -7, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: -16, status: STATUS_OK, fault_index: -1, pad: 0 },
      ]);
      // mode=0, v=INT32_MIN -> unary negate overflows!
      const oNeg = allocSentinelLanes(mem, 2);
      launchSim(eFn, [2n, 8n, 0n, BigInt(INT32_MIN), parr, 2n, oNeg], mem, 1, 4);
      assert.deepEqual(readLanesI32(mem, oNeg, 2), [
        { value: 99, status: STATUS_OK, fault_index: -1, pad: 0 },
        { value: 0, status: STATUS_OVERFLOW, fault_index: 1, pad: 0 },
      ]);
      // mode=1, v=32 -> checked shift overflow!
      const oSh = allocSentinelLanes(mem, 1);
      launchSim(eFn, [1n, 8n, 1n, 32n, parr, 2n, oSh], mem, 1, 2);
      assert.deepEqual(readLanesI32(mem, oSh, 1), [
        { value: 0, status: STATUS_OVERFLOW, fault_index: 0, pad: 0 },
      ]);
      // mode=2, v=-1 -> INT32_MIN % -1 -> STATUS_DIV_ZERO!
      const oRem = allocSentinelLanes(mem, 1);
      launchSim(eFn, [1n, 8n, 2n, -1n, parr, 2n, oRem], mem, 1, 2);
      assert.deepEqual(readLanesI32(mem, oRem, 1), [
        { value: 0, status: STATUS_DIV_ZERO, fault_index: 0, pad: 0 },
      ]);
    }
  });

  test('7. ptxas hardware assembly validation (honestly reports ptxasVerified: false when ptxas is absent)', () => {
    const r = runBounded(ptxBinA, ['--arch', 'sm_120'], { input: STANDARD_ALL_12_KERNELS, env: poisonEnv });
    assert.equal(r.status, 0, r.stderr.toString());
    const ptxPath = path.join(tmp, 'runelle_kernels_12.ptx');
    fs.writeFileSync(ptxPath, r.stdout);

    const statusReport = { ptxasVerified: false, arch: 'sm_120', kernels: 12 };
    if (HAS_PTXAS) {
      const cubinPath = path.join(tmp, 'runelle_kernels_12.cubin');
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
    assert.equal(statusReport.kernels, 12);
  });
});
