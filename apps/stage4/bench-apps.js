#!/usr/bin/env node
'use strict';

// Runelle Stage-4 First-Party CLI Apps — 15-Trial Rotated Interleaved Paired Benchmark Suite
//
// Compares pure Stage-4 Runelle native ELF64 binaries compiled by rc4opt_3 & rc4_3
// (under poisoned node/rustc/as PATH — zero JS/Rust/LLVM/GNU-as in compilation)
// against real host baselines (/usr/bin/grep, /usr/bin/jq, node):
//   1. rgrep_log_search:      rgrep (rc4opt_3) vs rgrep (rc4_3) vs /usr/bin/grep -F -c vs node
//   2. rjq_json_query:        rjq (rc4opt_3)   vs rjq (rc4_3)   vs /usr/bin/jq -c      vs node
//   3. rkv_wal_batch_verify:  rkv (rc4opt_3)   vs rkv (rc4_3)   vs node (1,000-op SHA-256 WAL batch + reload + verify)
//   4. cold_startup:          minimal single-invocation startup latency & RSS across all tools
//
// Zero compile-time folding of benchmark data: all corpora are generated on disk and loaded at runtime.
// Every native and host execution is bounded by setpriv --no-new-privs + prlimit --cpu=10 + timeout 20s.

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const APPS_DIR = __dirname;
const BOOT_DIR = path.join(REPO_ROOT, 'bootstrap');
const X64_DIR = path.join(BOOT_DIR, 'linux', 'x64');
const STAGE4_DIR = path.join(X64_DIR, 'stage4');
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');

const RC4_SRC_PATH = path.join(STAGE4_DIR, 'runellec4.runelle');
const RC4OPT_SRC_PATH = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const RT4_SRC_PATH = path.join(STAGE4_DIR, 'runtime-stage4.c');
const DRIVER_SH = path.join(STAGE4_DIR, 'stage4-build.sh');
const RUNELLEC3_SRC_PATH = path.join(X64_DIR, 'runellec.runelle');

const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

const round2 = n => Math.round(n * 100) / 100;
const round3 = n => Math.round(n * 1000) / 1000;

function quantile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  return {
    n: sorted.length,
    min_ms: round3(sorted[0]),
    median_ms: round3(quantile(sorted, 0.5)),
    mean_ms: round3(sum / sorted.length),
    p95_ms: round3(quantile(sorted, 0.95)),
    max_ms: round3(sorted[sorted.length - 1]),
    samples_ms: samples.map(round3),
  };
}

function getVersion(exe, args = ['--version']) {
  const r = spawnSync(exe, args, { encoding: 'utf8', timeout: 5000 });
  return r.status === 0 ? r.stdout.split('\n')[0].trim() : 'unknown';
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
  if (r.status !== 0) {
    throw new Error(`${exe} exited ${r.status}: ${r.stderr.toString()}`);
  }
  return r.stdout;
}

function readTextSectionBytes(objPath, env) {
  const out = execFileSync('readelf', ['-SW', objPath], { encoding: 'utf8', env, timeout: 15000 });
  const m = out.match(/\.text\s+PROGBITS\s+[0-9a-f]+\s+[0-9a-f]+\s+([0-9a-f]+)/);
  if (!m) throw new Error(`No .text section in ${objPath}`);
  return parseInt(m[1], 16);
}

function assertCleanElfExe(exePath, env) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} must have GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env, timeout: 15000 });
  const needed = dyn.split('\n').filter(l => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `${exePath} must only NEED libc.so.6, got: ${needed.join(', ')}`);
  assert.match(needed[0], /\[libc\.so\.6\]/);
}

// Minimal C11 wait4 + CLOCK_MONOTONIC timing & kernel peak RSS runner.
const TIMING_HARNESS_C = `
#define _GNU_SOURCE
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/resource.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

int main(int argc, char **argv) {
    if (argc < 2) return 99;
    struct timespec t0, t1;
    clock_gettime(CLOCK_MONOTONIC, &t0);
    pid_t pid = fork();
    if (pid < 0) return 98;
    if (pid == 0) {
        char **cargv = (char **)malloc((size_t)(argc + 6) * sizeof(char *));
        if (!cargv) _exit(97);
        cargv[0] = "/usr/bin/setpriv";
        cargv[1] = "--no-new-privs";
        cargv[2] = "/usr/bin/prlimit";
        cargv[3] = "--cpu=10";
        cargv[4] = "--";
        for (int i = 1; i < argc; i++) cargv[4 + i] = argv[i];
        cargv[4 + argc] = NULL;
        execv("/usr/bin/setpriv", cargv);
        _exit(127);
    }
    int status = 0;
    struct rusage ru;
    while (wait4(pid, &status, 0, &ru) < 0) {
        if (errno != EINTR) return 96;
    }
    clock_gettime(CLOCK_MONOTONIC, &t1);
    long long ns = (long long)(t1.tv_sec - t0.tv_sec) * 1000000000LL + (long long)(t1.tv_nsec - t0.tv_nsec);
    int code = WIFEXITED(status) ? WEXITSTATUS(status) : (128 + WTERMSIG(status));
    fprintf(stderr, "HARNESS_NS=%lld HARNESS_RSS_KB=%ld HARNESS_EXIT=%d\\n", ns, ru.ru_maxrss, code);
    return code;
}
`;

function runTimed(harnessExe, cmdArgs, cwd, env) {
  const r = spawnSync(harnessExe, cmdArgs, {
    cwd,
    env,
    encoding: 'utf8',
    maxBuffer: 16 << 20,
    timeout: 20000,
  });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    throw new Error(`${cmdArgs.join(' ')} exited ${r.status}: ${r.stderr}`);
  }
  const m = r.stderr.match(/HARNESS_NS=(\d+) HARNESS_RSS_KB=(\d+) HARNESS_EXIT=(\d+)/);
  if (!m) throw new Error(`Missing harness output for ${cmdArgs[0]}: ${r.stderr}`);
  return {
    ms: Number(m[1]) / 1e6,
    rss_kb: Number(m[2]),
    stdout: r.stdout.trim(),
  };
}

function bootstrapCompilers(tmpDir, cleanEnv, poisonEnv) {
  const dir = path.join(tmpDir, 'rc3-seed');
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

  // Bootstrap Stage-4 rc4_3 under poisonEnv (zero node/rustc/as)
  const s4Dir = path.join(tmpDir, 'stage4-compilers');
  execFileSync('/bin/sh', [
    DRIVER_SH, 'bootstrap',
    '--runellec3', path.join(dir, 'rc3'),
    '--entry-obj', entryObj,
    '--runtime-obj', rt4Obj,
    '--out-dir', s4Dir,
  ], { cwd: tmpDir, env: poisonEnv, timeout: 20000 });
  const rc4Exe = path.join(s4Dir, 'rc4_3');

  // Self-host rc4opt_1 -> rc4opt_2 === rc4opt_3 under poisonEnv
  const optSrc = fs.readFileSync(RC4OPT_SRC_PATH);
  let prev = rc4Exe;
  const objs = {};
  const exes = {};
  for (const stage of [1, 2, 3]) {
    const objBuf = mustBounded(prev, optSrc, s4Dir, poisonEnv);
    const objPath = path.join(s4Dir, `rc4opt_${stage}.o`);
    const exePath = path.join(s4Dir, `rc4opt_${stage}`);
    fs.writeFileSync(objPath, objBuf);
    execFileSync('cc', [rt4Obj, objPath, '-Wl,-z,noexecstack', '-o', exePath], {
      cwd: s4Dir, env: poisonEnv, timeout: 15000,
    });
    objs[stage] = objBuf;
    exes[stage] = exePath;
    prev = exePath;
  }
  assert(objs[2].equals(objs[3]), 'rc4opt_2.o !== rc4opt_3.o fixed point mismatch');
  assert(fs.readFileSync(exes[2]).equals(fs.readFileSync(exes[3])), 'rc4opt_2 !== rc4opt_3 fixed point mismatch');

  return {
    rc4Exe,
    rc4optExe: exes[3],
    rt4Obj,
    rc4optObjSha256: sha256(objs[3]),
  };
}

function buildStage4App(compilerExe, rt4Obj, appName, libs, outDir, tag, poisonEnv, cleanEnv) {
  const srcPath = path.join(APPS_DIR, `${appName}.runelle`);
  const exePath = path.join(outDir, `${appName}_${tag}`);
  const objPath = path.join(outDir, `${appName}_${tag}.o`);
  execFileSync('/bin/sh', [
    DRIVER_SH, 'build',
    '--rc4', compilerExe,
    '--runtime-obj', rt4Obj,
    ...libs.flatMap(l => ['--lib', path.join(STDLIB_S4_DIR, `${l}.runelle`)]),
    srcPath,
    '-o', exePath,
    '--emit-obj', objPath,
  ], { cwd: outDir, env: poisonEnv, timeout: 20000 });
  assertCleanElfExe(exePath, cleanEnv);
  return {
    exePath,
    objPath,
    exeBytes: fs.statSync(exePath).size,
    textBytes: readTextSectionBytes(objPath, cleanEnv),
    exeSha256: sha256(fs.readFileSync(exePath)),
  };
}

// ============================================================================
// Idiomatic Real Host Node.js Reference Baselines (fair, fast, zero strawman)
// ============================================================================

const NODE_RGREP_JS = `'use strict';
const fs = require('node:fs');
const pat = process.argv[2];
const file = process.argv[3];
const buf = fs.readFileSync(file);
const patBuf = Buffer.from(pat);
let count = 0;
let pos = 0;
while (pos <= buf.length - patBuf.length) {
  const m = buf.indexOf(patBuf, pos);
  if (m === -1) break;
  count++;
  const nl = buf.indexOf(10, m + patBuf.length);
  if (nl === -1) break;
  pos = nl + 1;
}
process.stdout.write(count + '\\n');
`;

const NODE_RJQ_JS = `'use strict';
const fs = require('node:fs');
const query = process.argv[2];
const file = process.argv[3];
const root = JSON.parse(fs.readFileSync(file, 'utf8'));
function evalQuery(obj, q) {
  if (q === '.') return obj;
  let cur = obj;
  let i = 1;
  while (i < q.length) {
    if (q[i] === '[') {
      const end = q.indexOf(']', i);
      const idx = Number(q.slice(i + 1, end));
      cur = cur[idx < 0 ? cur.length + idx : idx];
      i = end + 1;
      if (q[i] === '.') i++;
    } else {
      let j = i;
      while (j < q.length && q[j] !== '.' && q[j] !== '[') j++;
      cur = cur[q.slice(i, j)];
      i = j;
      if (q[i] === '.') i++;
    }
  }
  return cur;
}
function canonicalize(v) {
  if (Array.isArray(v)) return v.map(canonicalize);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = canonicalize(v[k]);
    return out;
  }
  return v;
}
process.stdout.write(JSON.stringify(canonicalize(evalQuery(root, query))) + '\\n');
`;

const NODE_RKV_JS = `'use strict';
const fs = require('node:fs');
const { createHash } = require('node:crypto');

const OP_PUT = 1;
const OP_DEL = 2;
const MAGIC = Buffer.from('RKV1', 'ascii');

function makeFrame(op, keyBuf, valBuf) {
  const kl = keyBuf.length;
  const vl = op === OP_PUT ? valBuf.length : 0;
  const recLen = 9 + kl + vl;
  const prefix = Buffer.allocUnsafe(17 + kl + vl);
  MAGIC.copy(prefix, 0);
  prefix.writeUInt32LE(recLen, 4);
  prefix[8] = op;
  prefix.writeUInt32LE(kl, 9);
  prefix.writeUInt32LE(vl, 13);
  if (kl > 0) keyBuf.copy(prefix, 17);
  if (vl > 0) valBuf.copy(prefix, 17 + kl);
  const digest = createHash('sha256').update(prefix).digest();
  return Buffer.concat([prefix, digest]);
}

function replayWal(raw, map) {
  let pos = 0;
  let recs = 0;
  while (pos < raw.length) {
    const rem = raw.length - pos;
    if (rem < 49) process.exit(2);
    if (raw[pos] !== 82 || raw[pos + 1] !== 75 || raw[pos + 2] !== 86 || raw[pos + 3] !== 49) process.exit(2);
    const recLen = raw.readUInt32LE(pos + 4);
    if (recLen < 9 || recLen > rem - 40) process.exit(2);
    const op = raw[pos + 8];
    const kl = raw.readUInt32LE(pos + 9);
    const vl = raw.readUInt32LE(pos + 13);
    if ((op !== OP_PUT && op !== OP_DEL) || (op === OP_DEL && vl !== 0) || 9 + kl + vl !== recLen) process.exit(2);
    const prefixLen = 8 + recLen;
    const calc = createHash('sha256').update(raw.subarray(pos, pos + prefixLen)).digest();
    if (!calc.equals(raw.subarray(pos + prefixLen, pos + prefixLen + 32))) process.exit(2);
    if (map) {
      const k = raw.subarray(pos + 17, pos + 17 + kl).toString('utf8');
      if (op === OP_PUT) {
        map.set(k, raw.subarray(pos + 17 + kl, pos + 17 + kl + vl).toString('utf8'));
      } else {
        map.delete(k);
      }
    }
    pos += prefixLen + 32;
    recs++;
  }
  return recs;
}

const [cmd, dbPath, opsPath] = process.argv.slice(2);
if (cmd === 'batch') {
  const map = new Map();
  const chunks = [];
  if (fs.existsSync(dbPath)) {
    const existing = fs.readFileSync(dbPath);
    replayWal(existing, map);
    chunks.push(existing);
  }
  const lines = fs.readFileSync(opsPath, 'utf8').split('\\n');
  const empty = Buffer.alloc(0);
  const getLines = [];
  let ops = 0, puts = 0, gets = 0, hits = 0, dels = 0;
  for (let line of lines) {
    if (line.endsWith('\\r')) line = line.slice(0, -1);
    if (!line || line[0] === '#') continue;
    const verb = line.slice(0, 3);
    if (verb === 'PUT') {
      const sp = line.indexOf(' ', 4);
      const k = line.slice(4, sp);
      const v = line.slice(sp + 1);
      map.set(k, v);
      chunks.push(makeFrame(OP_PUT, Buffer.from(k, 'utf8'), Buffer.from(v, 'utf8')));
      puts++; ops++;
    } else if (verb === 'GET') {
      const k = line.slice(4);
      const v = map.get(k);
      if (v !== undefined) { getLines.push(v + '\\n'); hits++; }
      else { getLines.push('<MISSING>\\n'); }
      gets++; ops++;
    } else if (verb === 'DEL') {
      const k = line.slice(4);
      map.delete(k);
      chunks.push(makeFrame(OP_DEL, Buffer.from(k, 'utf8'), empty));
      dels++; ops++;
    } else {
      process.exit(2);
    }
  }
  const walBuf = Buffer.concat(chunks);
  fs.writeFileSync(dbPath, walBuf);
  const getSha = createHash('sha256').update(getLines.join('')).digest('hex');
  process.stdout.write(
    \`BATCH ops=\${ops} puts=\${puts} gets=\${gets} hits=\${hits} dels=\${dels} live=\${map.size} wal_bytes=\${walBuf.length} get_sha256=\${getSha}\\n\`
  );
} else if (cmd === 'verify') {
  const raw = fs.readFileSync(dbPath);
  const map = new Map();
  const recs = replayWal(raw, map);
  process.stdout.write(\`OK records=\${recs} keys=\${map.size}\\n\`);
} else {
  process.exit(2);
}
`;

// ============================================================================
// Deterministic Runtime-Loaded Corpus Generators
// ============================================================================

function generateLogCorpus(outPath, lineCount = 54000) {
  let state = 0x51a7beef >>> 0;
  const nextU32 = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
  const lines = new Array(lineCount);
  let expectedMatches = 0;
  for (let i = 0; i < lineCount; i++) {
    const r = nextU32();
    const isErr = (r % 97) === 0;
    if (isErr) expectedMatches++;
    const level = isErr
      ? 'ERROR_AUTH_TIMEOUT'
      : ((r % 5) === 0 ? 'WARN_CACHE_MISS' : 'INFO_REQ_SERVED');
    const hh = String(((i / 3600) | 0) % 24).padStart(2, '0');
    const mm = String(((i / 60) | 0) % 60).padStart(2, '0');
    const ss = String(i % 60).padStart(2, '0');
    const ms = String(i % 1000).padStart(3, '0');
    lines[i] = `2026-12-30T${hh}:${mm}:${ss}.${ms}Z svc=api-gw-0${r % 8} req=${100000 + i} status=${isErr ? 504 : 200} lat_ms=${(r % 400) + 1} msg=${level} user=u${r % 9999}`;
  }
  const content = lines.join('\n') + '\n';
  fs.writeFileSync(outPath, content);
  return {
    bytes: Buffer.byteLength(content),
    lines: lineCount,
    pattern: 'ERROR_AUTH_TIMEOUT',
    expectedMatches,
    sha256: sha256(content),
  };
}

function generateJsonCorpus(outPath, itemCount = 1200) {
  const items = new Array(itemCount);
  for (let i = 0; i < itemCount; i++) {
    // Keys already in canonical alphabetical order so `jq -c` (without -S) and `rjq` match bit-for-bit.
    items[i] = {
      active: (i % 4) !== 0,
      id: i,
      metrics: {
        cpu: (i * 17 + 3) % 100,
        mem_mb: 256 + ((i * 31) % 4096),
        p99_us: 120 + ((i * 73) % 5000),
      },
      name: `service-node-${String(i).padStart(4, '0')}`,
      region: ['ap-sg', 'eu-west', 'us-east'][i % 3],
      tags: [`tier-${i % 5}`, `zone-${i % 7}`],
    };
  }
  const doc = { cluster: 'prod-sg-01', items, version: 4 };
  const content = JSON.stringify(doc) + '\n';
  fs.writeFileSync(outPath, content);
  return {
    bytes: Buffer.byteLength(content),
    items: itemCount,
    query: '.items[777]',
    sha256: sha256(content),
  };
}

function generateRkvOpsCorpus(outPath, opCount = 1000) {
  let state = 0x13572468 >>> 0;
  const nextU32 = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
  const ops = new Array(opCount);
  let puts = 0, gets = 0, dels = 0;
  for (let i = 0; i < opCount; i++) {
    const r = nextU32();
    // Prime modulus 251 ensures realistic key overlap across PUT/GET/DEL.
    const keyIdx = (r >>> 8) % 251;
    const key = `acct:${String(keyIdx).padStart(4, '0')}`;
    const opSel = r % 20;
    if (i < 120 || opSel < 12) {
      ops[i] = `PUT ${key} balance=${1000 + ((r >>> 4) % 90000)};tier=${r % 4};seq=${i}`;
      puts++;
    } else if (opSel < 17) {
      ops[i] = `GET ${key}`;
      gets++;
    } else {
      ops[i] = `DEL ${key}`;
      dels++;
    }
  }
  const content = ops.join('\n') + '\n';
  fs.writeFileSync(outPath, content);
  return {
    bytes: Buffer.byteLength(content),
    ops: opCount,
    puts,
    gets,
    dels,
    sha256: sha256(content),
  };
}

function main() {
  const argv = process.argv.slice(2);
  let confirmTrials = 15;
  let quickTrials = 7;
  let coldTrials = 3;
  let startupTrials = 15;
  let outPath = path.join(APPS_DIR, 'results-apps-bench.json');
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--trials' && i + 1 < argv.length) confirmTrials = Number(argv[++i]);
    else if (argv[i] === '--quick-trials' && i + 1 < argv.length) quickTrials = Number(argv[++i]);
    else if (argv[i] === '--cold-trials' && i + 1 < argv.length) coldTrials = Number(argv[++i]);
    else if (argv[i] === '--startup-trials' && i + 1 < argv.length) startupTrials = Number(argv[++i]);
    else if (argv[i] === '--out' && i + 1 < argv.length) outPath = path.resolve(argv[++i]);
    else if (argv[i] === '--quick') { confirmTrials = 5; quickTrials = 3; coldTrials = 2; startupTrials = 5; }
  }

  const grepBin = '/usr/bin/grep';
  const jqBin = '/usr/bin/jq';
  const nodeBin = process.execPath;
  assert(fs.existsSync(grepBin), 'missing /usr/bin/grep');
  assert(fs.existsSync(jqBin), 'missing /usr/bin/jq');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-stage4-apps-bench-'));
  try {
    const poisonDir = path.join(tmp, 'poison');
    fs.mkdirSync(poisonDir);
    for (const tool of ['node', 'rustc', 'as']) {
      fs.writeFileSync(
        path.join(poisonDir, tool),
        `#!/bin/sh\necho "FORBIDDEN_TOOL_INVOKED:${tool}" >&2\nexit 99\n`,
        { mode: 0o755 }
      );
    }
    const cleanEnv = { ...CLEAN_ENV, TMPDIR: tmp };
    const poisonEnv = { PATH: `${poisonDir}:/usr/bin:/bin`, LC_ALL: 'C', TMPDIR: tmp };
    const nodeEnv = { PATH: `${path.dirname(nodeBin)}:/usr/bin:/bin`, LC_ALL: 'C', TMPDIR: tmp };

    // Build minimal C11 timing/RSS harness
    const harnessSrc = path.join(tmp, 'harness.c');
    const harnessExe = path.join(tmp, 'harness');
    fs.writeFileSync(harnessSrc, TIMING_HARNESS_C);
    execFileSync('/usr/bin/gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', harnessSrc, '-o', harnessExe], {
      cwd: tmp, env: cleanEnv, timeout: 15000,
    });

    console.error('[bench-apps] Bootstrapping rc4_3 and self-hosting rc4opt_3 under poison shims...');
    const { rc4Exe, rc4optExe, rt4Obj, rc4optObjSha256 } = bootstrapCompilers(tmp, cleanEnv, poisonEnv);

    // Compile all 3 Stage-4 apps under poisonEnv with both rc4_3 and rc4opt_3
    const binDir = path.join(tmp, 'bins');
    fs.mkdirSync(binDir);
    const appSpecs = [
      { name: 'rgrep', libs: ['mem', 'str', 'buf', 'io'] },
      { name: 'rjq', libs: ['mem', 'vec', 'str', 'hashmap', 'buf', 'io', 'json_dom'] },
      { name: 'rkv', libs: ['mem', 'vec', 'str', 'hashmap', 'buf', 'hash', 'io'] },
    ];
    const built = {};
    for (const sp of appSpecs) {
      const bBase = buildStage4App(rc4Exe, rt4Obj, sp.name, sp.libs, binDir, 'rc4_3', poisonEnv, cleanEnv);
      const bOpt = buildStage4App(rc4optExe, rt4Obj, sp.name, sp.libs, binDir, 'rc4opt_3', poisonEnv, cleanEnv);
      built[sp.name] = {
        rc4_3: bBase,
        rc4opt_3: bOpt,
        text_reduction_pct: round2((1 - bOpt.textBytes / bBase.textBytes) * 100),
      };
      console.error(
        `[bench-apps] Built ${sp.name}: rc4_3=${bBase.exeBytes}B (.text ${bBase.textBytes}B) -> ` +
        `rc4opt_3=${bOpt.exeBytes}B (.text ${bOpt.textBytes}B, -${built[sp.name].text_reduction_pct}%)`
      );
    }

    // Write Node reference scripts
    const nodeRgrepJs = path.join(tmp, 'node_rgrep.js');
    const nodeRjqJs = path.join(tmp, 'node_rjq.js');
    const nodeRkvJs = path.join(tmp, 'node_rkv.js');
    fs.writeFileSync(nodeRgrepJs, NODE_RGREP_JS);
    fs.writeFileSync(nodeRjqJs, NODE_RJQ_JS);
    fs.writeFileSync(nodeRkvJs, NODE_RKV_JS);

    // Generate runtime-loaded corpora
    const dataDir = path.join(tmp, 'corpora');
    fs.mkdirSync(dataDir);
    const logPath = path.join(dataDir, 'server.log');
    const logMeta = generateLogCorpus(logPath, 54000);
    const jsonPath = path.join(dataDir, 'cluster.json');
    const jsonMeta = generateJsonCorpus(jsonPath, 1200);
    const opsPath = path.join(dataDir, 'ops1000.txt');
    const opsMeta = generateRkvOpsCorpus(opsPath, 1000);

    // Tiny inputs for dedicated cold-startup benchmark
    const tinyLog = path.join(dataDir, 'tiny.log');
    fs.writeFileSync(tinyLog, '2026-12-30Z ERROR_AUTH_TIMEOUT ok\n');
    const tinyJson = path.join(dataDir, 'tiny.json');
    fs.writeFileSync(tinyJson, '{"k":42}\n');
    const tinyDb = path.join(dataDir, 'tiny.rkv');
    const initTiny = runBounded(built.rkv.rc4opt_3.exePath, ['put', tinyDb, 'k', 'v'], { cwd: dataDir, env: cleanEnv });
    assert.equal(initTiny.status, 0);

    const workloads = [];

    // ------------------------------------------------------------------------
    // Workload 1: rgrep on multi-MB generated log corpus
    // ------------------------------------------------------------------------
    {
      const engines = ['rgrep_rc4_3', 'rgrep_rc4opt_3', 'host_grep', 'node_script'];
      const makeCmd = (eng, coldTag) => {
        if (eng === 'rgrep_rc4_3' || eng === 'rgrep_rc4opt_3') {
          let bin = eng === 'rgrep_rc4_3' ? built.rgrep.rc4_3.exePath : built.rgrep.rc4opt_3.exePath;
          if (coldTag) {
            const copy = path.join(tmp, `cold_${eng}_${coldTag}`);
            fs.copyFileSync(bin, copy);
            fs.chmodSync(copy, 0o755);
            bin = copy;
          }
          return { cmd: [bin, '-c', logMeta.pattern, logPath], env: cleanEnv };
        }
        if (eng === 'host_grep') {
          let bin = grepBin;
          if (coldTag) {
            const copy = path.join(tmp, `cold_${eng}_${coldTag}`);
            fs.copyFileSync(bin, copy);
            fs.chmodSync(copy, 0o755);
            bin = copy;
          }
          return { cmd: [bin, '-F', '-c', logMeta.pattern, logPath], env: cleanEnv };
        }
        let scr = nodeRgrepJs;
        if (coldTag) {
          scr = path.join(tmp, `cold_${eng}_${coldTag}.js`);
          fs.copyFileSync(nodeRgrepJs, scr);
        }
        return { cmd: [nodeBin, scr, logMeta.pattern, logPath], env: nodeEnv };
      };

      let expectedOut = String(logMeta.expectedMatches);
      let parityChecks = 0;
      const runOne = (eng, coldTag = null) => {
        const { cmd, env } = makeCmd(eng, coldTag);
        const res = runTimed(harnessExe, cmd, tmp, env);
        assert.equal(res.stdout, expectedOut, `rgrep parity mismatch (${eng}): got ${res.stdout}, want ${expectedOut}`);
        parityChecks++;
        return res;
      };

      const coldS = Object.fromEntries(engines.map(e => [e, []]));
      for (let t = 0; t < coldTrials; t++) {
        for (let k = 0; k < engines.length; k++) {
          const eng = engines[(t + k) % engines.length];
          coldS[eng].push(runOne(eng, `t${t}`).ms);
        }
      }
      for (let w = 0; w < 2; w++) for (const eng of engines) runOne(eng);
      const quickS = Object.fromEntries(engines.map(e => [e, []]));
      for (let t = 0; t < quickTrials; t++) {
        for (let k = 0; k < engines.length; k++) {
          const eng = engines[(t + k) % engines.length];
          quickS[eng].push(runOne(eng).ms);
        }
      }
      const warmS = Object.fromEntries(engines.map(e => [e, []]));
      const rssS = Object.fromEntries(engines.map(e => [e, []]));
      for (let t = 0; t < confirmTrials; t++) {
        for (let k = 0; k < engines.length; k++) {
          const eng = engines[(t + k) % engines.length];
          const res = runOne(eng);
          warmS[eng].push(res.ms);
          rssS[eng].push(res.rss_kb);
        }
      }

      const enginesOut = {};
      for (const eng of engines) {
        const warm = summarize(warmS[eng]);
        const quick = summarize(quickS[eng]);
        const cold = summarize(coldS[eng]);
        const rssSorted = [...rssS[eng]].sort((a, b) => a - b);
        const binaryBytes = eng === 'rgrep_rc4_3' ? built.rgrep.rc4_3.exeBytes
          : eng === 'rgrep_rc4opt_3' ? built.rgrep.rc4opt_3.exeBytes
          : eng === 'host_grep' ? fs.statSync(grepBin).size
          : fs.statSync(nodeBin).size;
        enginesOut[eng] = {
          warm_median_ms: warm.median_ms,
          warm_p95_ms: warm.p95_ms,
          warm_mean_ms: warm.mean_ms,
          warm_min_ms: warm.min_ms,
          warm_max_ms: warm.max_ms,
          quick_median_ms: quick.median_ms,
          cold_median_ms: cold.median_ms,
          rss_median_kb: Math.round(quantile(rssSorted, 0.5)),
          rss_max_kb: rssSorted[rssSorted.length - 1],
          binary_bytes: binaryBytes,
          warm_samples_ms: warm.samples_ms,
        };
      }

      const pairedOptVsBase = warmS.rgrep_rc4_3.map((v, i) => v / warmS.rgrep_rc4opt_3[i]).sort((a, b) => a - b);
      const pairedNodeVsOpt = warmS.node_script.map((v, i) => v / warmS.rgrep_rc4opt_3[i]).sort((a, b) => a - b);
      const pairedOptVsGrep = warmS.rgrep_rc4opt_3.map((v, i) => v / warmS.host_grep[i]).sort((a, b) => a - b);

      console.error(
        `[bench-apps] rgrep (${(logMeta.bytes / (1024 * 1024)).toFixed(2)} MiB, parity=${parityChecks}/${parityChecks}): ` +
        `rc4_3=${enginesOut.rgrep_rc4_3.warm_median_ms}ms rc4opt_3=${enginesOut.rgrep_rc4opt_3.warm_median_ms}ms ` +
        `grep=${enginesOut.host_grep.warm_median_ms}ms node=${enginesOut.node_script.warm_median_ms}ms`
      );

      workloads.push({
        id: 'rgrep_log_search',
        name: 'rgrep Multi-MB Log Search (-c fixed string)',
        corpus: logMeta,
        expected_output: expectedOut,
        parity_checks_passed: parityChecks,
        parity_100_pct: true,
        code_size: {
          rc4_3_exe_bytes: built.rgrep.rc4_3.exeBytes,
          rc4opt_3_exe_bytes: built.rgrep.rc4opt_3.exeBytes,
          rc4_3_text_bytes: built.rgrep.rc4_3.textBytes,
          rc4opt_3_text_bytes: built.rgrep.rc4opt_3.textBytes,
          text_reduction_pct: built.rgrep.text_reduction_pct,
        },
        engines: enginesOut,
        paired_ratios: {
          rc4_3_over_rc4opt_3_median: round3(quantile(pairedOptVsBase, 0.5)),
          rc4_3_over_rc4opt_3_min: round3(pairedOptVsBase[0]),
          rc4_3_over_rc4opt_3_max: round3(pairedOptVsBase[pairedOptVsBase.length - 1]),
          node_over_rc4opt_3_median: round3(quantile(pairedNodeVsOpt, 0.5)),
          rc4opt_3_over_host_grep_median: round3(quantile(pairedOptVsGrep, 0.5)),
        },
      });
    }

    // ------------------------------------------------------------------------
    // Workload 2: rjq on structured JSON query
    // ------------------------------------------------------------------------
    {
      const engines = ['rjq_rc4_3', 'rjq_rc4opt_3', 'host_jq', 'node_script'];
      const makeCmd = (eng, coldTag) => {
        if (eng === 'rjq_rc4_3' || eng === 'rjq_rc4opt_3') {
          let bin = eng === 'rjq_rc4_3' ? built.rjq.rc4_3.exePath : built.rjq.rc4opt_3.exePath;
          if (coldTag) {
            const copy = path.join(tmp, `cold_${eng}_${coldTag}`);
            fs.copyFileSync(bin, copy);
            fs.chmodSync(copy, 0o755);
            bin = copy;
          }
          return { cmd: [bin, jsonMeta.query, jsonPath], env: cleanEnv };
        }
        if (eng === 'host_jq') {
          let bin = jqBin;
          if (coldTag) {
            const copy = path.join(tmp, `cold_${eng}_${coldTag}`);
            fs.copyFileSync(bin, copy);
            fs.chmodSync(copy, 0o755);
            bin = copy;
          }
          return { cmd: [bin, '-c', jsonMeta.query, jsonPath], env: cleanEnv };
        }
        let scr = nodeRjqJs;
        if (coldTag) {
          scr = path.join(tmp, `cold_${eng}_${coldTag}.js`);
          fs.copyFileSync(nodeRjqJs, scr);
        }
        return { cmd: [nodeBin, scr, jsonMeta.query, jsonPath], env: nodeEnv };
      };

      let expectedOut = null;
      let parityChecks = 0;
      const runOne = (eng, coldTag = null) => {
        const { cmd, env } = makeCmd(eng, coldTag);
        const res = runTimed(harnessExe, cmd, tmp, env);
        if (expectedOut === null) expectedOut = res.stdout;
        else assert.equal(res.stdout, expectedOut, `rjq parity mismatch (${eng}): got ${res.stdout}, want ${expectedOut}`);
        parityChecks++;
        return res;
      };

      const coldS = Object.fromEntries(engines.map(e => [e, []]));
      for (let t = 0; t < coldTrials; t++) {
        for (let k = 0; k < engines.length; k++) {
          const eng = engines[(t + k) % engines.length];
          coldS[eng].push(runOne(eng, `t${t}`).ms);
        }
      }
      for (let w = 0; w < 2; w++) for (const eng of engines) runOne(eng);
      const quickS = Object.fromEntries(engines.map(e => [e, []]));
      for (let t = 0; t < quickTrials; t++) {
        for (let k = 0; k < engines.length; k++) {
          const eng = engines[(t + k) % engines.length];
          quickS[eng].push(runOne(eng).ms);
        }
      }
      const warmS = Object.fromEntries(engines.map(e => [e, []]));
      const rssS = Object.fromEntries(engines.map(e => [e, []]));
      for (let t = 0; t < confirmTrials; t++) {
        for (let k = 0; k < engines.length; k++) {
          const eng = engines[(t + k) % engines.length];
          const res = runOne(eng);
          warmS[eng].push(res.ms);
          rssS[eng].push(res.rss_kb);
        }
      }

      const enginesOut = {};
      for (const eng of engines) {
        const warm = summarize(warmS[eng]);
        const quick = summarize(quickS[eng]);
        const cold = summarize(coldS[eng]);
        const rssSorted = [...rssS[eng]].sort((a, b) => a - b);
        const binaryBytes = eng === 'rjq_rc4_3' ? built.rjq.rc4_3.exeBytes
          : eng === 'rjq_rc4opt_3' ? built.rjq.rc4opt_3.exeBytes
          : eng === 'host_jq' ? fs.statSync(jqBin).size
          : fs.statSync(nodeBin).size;
        enginesOut[eng] = {
          warm_median_ms: warm.median_ms,
          warm_p95_ms: warm.p95_ms,
          warm_mean_ms: warm.mean_ms,
          warm_min_ms: warm.min_ms,
          warm_max_ms: warm.max_ms,
          quick_median_ms: quick.median_ms,
          cold_median_ms: cold.median_ms,
          rss_median_kb: Math.round(quantile(rssSorted, 0.5)),
          rss_max_kb: rssSorted[rssSorted.length - 1],
          binary_bytes: binaryBytes,
          warm_samples_ms: warm.samples_ms,
        };
      }

      const pairedOptVsBase = warmS.rjq_rc4_3.map((v, i) => v / warmS.rjq_rc4opt_3[i]).sort((a, b) => a - b);
      const pairedNodeVsOpt = warmS.node_script.map((v, i) => v / warmS.rjq_rc4opt_3[i]).sort((a, b) => a - b);
      const pairedOptVsJq = warmS.rjq_rc4opt_3.map((v, i) => v / warmS.host_jq[i]).sort((a, b) => a - b);

      console.error(
        `[bench-apps] rjq (${(jsonMeta.bytes / 1024).toFixed(1)} KiB, parity=${parityChecks}/${parityChecks}): ` +
        `rc4_3=${enginesOut.rjq_rc4_3.warm_median_ms}ms rc4opt_3=${enginesOut.rjq_rc4opt_3.warm_median_ms}ms ` +
        `jq=${enginesOut.host_jq.warm_median_ms}ms node=${enginesOut.node_script.warm_median_ms}ms`
      );

      workloads.push({
        id: 'rjq_json_query',
        name: 'rjq Structured JSON Query & Canonical Formatting',
        corpus: jsonMeta,
        expected_output: expectedOut,
        parity_checks_passed: parityChecks,
        parity_100_pct: true,
        code_size: {
          rc4_3_exe_bytes: built.rjq.rc4_3.exeBytes,
          rc4opt_3_exe_bytes: built.rjq.rc4opt_3.exeBytes,
          rc4_3_text_bytes: built.rjq.rc4_3.textBytes,
          rc4opt_3_text_bytes: built.rjq.rc4opt_3.textBytes,
          text_reduction_pct: built.rjq.text_reduction_pct,
        },
        engines: enginesOut,
        paired_ratios: {
          rc4_3_over_rc4opt_3_median: round3(quantile(pairedOptVsBase, 0.5)),
          rc4_3_over_rc4opt_3_min: round3(pairedOptVsBase[0]),
          rc4_3_over_rc4opt_3_max: round3(pairedOptVsBase[pairedOptVsBase.length - 1]),
          node_over_rc4opt_3_median: round3(quantile(pairedNodeVsOpt, 0.5)),
          rc4opt_3_over_host_jq_median: round3(quantile(pairedOptVsJq, 0.5)),
        },
      });
    }

    // ------------------------------------------------------------------------
    // Workload 3: rkv 1,000-op SHA-256 WAL batch + cross-process reload + verify
    // ------------------------------------------------------------------------
    {
      const engines = ['rkv_rc4_3', 'rkv_rc4opt_3', 'node_script'];
      let expectedBatchOut = null;
      let expectedVerifyOut = null;
      let expectedWalSha = null;
      let parityChecks = 0;
      let dbCounter = 0;

      const runOne = (eng, coldTag = null) => {
        const dbPath = path.join(tmp, `wal_${eng}_${dbCounter++}.rkv`);
        let batchCmd, verifyCmd, env;
        if (eng === 'rkv_rc4_3' || eng === 'rkv_rc4opt_3') {
          let bin = eng === 'rkv_rc4_3' ? built.rkv.rc4_3.exePath : built.rkv.rc4opt_3.exePath;
          if (coldTag) {
            const copy = path.join(tmp, `cold_${eng}_${coldTag}`);
            fs.copyFileSync(bin, copy);
            fs.chmodSync(copy, 0o755);
            bin = copy;
          }
          batchCmd = [bin, 'batch', dbPath, opsPath];
          verifyCmd = [bin, 'verify', dbPath];
          env = cleanEnv;
        } else {
          let scr = nodeRkvJs;
          if (coldTag) {
            scr = path.join(tmp, `cold_${eng}_${coldTag}.js`);
            fs.copyFileSync(nodeRkvJs, scr);
          }
          batchCmd = [nodeBin, scr, 'batch', dbPath, opsPath];
          verifyCmd = [nodeBin, scr, 'verify', dbPath];
          env = nodeEnv;
        }

        const rBatch = runTimed(harnessExe, batchCmd, tmp, env);
        const walSha = sha256(fs.readFileSync(dbPath));
        const rVerify = runTimed(harnessExe, verifyCmd, tmp, env);
        fs.unlinkSync(dbPath);

        if (expectedBatchOut === null) {
          expectedBatchOut = rBatch.stdout;
          expectedVerifyOut = rVerify.stdout;
          expectedWalSha = walSha;
        } else {
          assert.equal(rBatch.stdout, expectedBatchOut, `rkv batch parity mismatch (${eng})`);
          assert.equal(walSha, expectedWalSha, `rkv WAL binary SHA-256 mismatch (${eng})`);
          assert.equal(rVerify.stdout, expectedVerifyOut, `rkv verify parity mismatch (${eng})`);
        }
        parityChecks++;
        return {
          batch_ms: rBatch.ms,
          verify_ms: rVerify.ms,
          ms: rBatch.ms + rVerify.ms,
          rss_kb: Math.max(rBatch.rss_kb, rVerify.rss_kb),
        };
      };

      const coldS = Object.fromEntries(engines.map(e => [e, []]));
      for (let t = 0; t < coldTrials; t++) {
        for (let k = 0; k < engines.length; k++) {
          const eng = engines[(t + k) % engines.length];
          coldS[eng].push(runOne(eng, `t${t}`).ms);
        }
      }
      for (let w = 0; w < 2; w++) for (const eng of engines) runOne(eng);
      const quickS = Object.fromEntries(engines.map(e => [e, []]));
      for (let t = 0; t < quickTrials; t++) {
        for (let k = 0; k < engines.length; k++) {
          const eng = engines[(t + k) % engines.length];
          quickS[eng].push(runOne(eng).ms);
        }
      }
      const warmS = Object.fromEntries(engines.map(e => [e, []]));
      const batchS = Object.fromEntries(engines.map(e => [e, []]));
      const verifyS = Object.fromEntries(engines.map(e => [e, []]));
      const rssS = Object.fromEntries(engines.map(e => [e, []]));
      for (let t = 0; t < confirmTrials; t++) {
        for (let k = 0; k < engines.length; k++) {
          const eng = engines[(t + k) % engines.length];
          const res = runOne(eng);
          warmS[eng].push(res.ms);
          batchS[eng].push(res.batch_ms);
          verifyS[eng].push(res.verify_ms);
          rssS[eng].push(res.rss_kb);
        }
      }

      const enginesOut = {};
      for (const eng of engines) {
        const warm = summarize(warmS[eng]);
        const batchSum = summarize(batchS[eng]);
        const verifySum = summarize(verifyS[eng]);
        const quick = summarize(quickS[eng]);
        const cold = summarize(coldS[eng]);
        const rssSorted = [...rssS[eng]].sort((a, b) => a - b);
        const binaryBytes = eng === 'rkv_rc4_3' ? built.rkv.rc4_3.exeBytes
          : eng === 'rkv_rc4opt_3' ? built.rkv.rc4opt_3.exeBytes
          : fs.statSync(nodeBin).size;
        enginesOut[eng] = {
          warm_median_ms: warm.median_ms,
          warm_p95_ms: warm.p95_ms,
          warm_mean_ms: warm.mean_ms,
          warm_min_ms: warm.min_ms,
          warm_max_ms: warm.max_ms,
          batch_median_ms: batchSum.median_ms,
          verify_median_ms: verifySum.median_ms,
          quick_median_ms: quick.median_ms,
          cold_median_ms: cold.median_ms,
          rss_median_kb: Math.round(quantile(rssSorted, 0.5)),
          rss_max_kb: rssSorted[rssSorted.length - 1],
          binary_bytes: binaryBytes,
          warm_samples_ms: warm.samples_ms,
        };
      }

      const pairedOptVsBase = warmS.rkv_rc4_3.map((v, i) => v / warmS.rkv_rc4opt_3[i]).sort((a, b) => a - b);
      const pairedNodeVsOpt = warmS.node_script.map((v, i) => v / warmS.rkv_rc4opt_3[i]).sort((a, b) => a - b);

      console.error(
        `[bench-apps] rkv (1000 ops + WAL reload/verify, parity=${parityChecks}/${parityChecks}, wal_sha=${expectedWalSha.slice(0, 12)}...): ` +
        `rc4_3=${enginesOut.rkv_rc4_3.warm_median_ms}ms rc4opt_3=${enginesOut.rkv_rc4opt_3.warm_median_ms}ms ` +
        `(batch=${enginesOut.rkv_rc4opt_3.batch_median_ms}ms + verify=${enginesOut.rkv_rc4opt_3.verify_median_ms}ms) ` +
        `node=${enginesOut.node_script.warm_median_ms}ms`
      );

      workloads.push({
        id: 'rkv_wal_batch_verify',
        name: 'rkv 1,000-Op SHA-256 WAL Batch + Cross-Process Reload & Verify',
        corpus: opsMeta,
        expected_batch_output: expectedBatchOut,
        expected_verify_output: expectedVerifyOut,
        expected_wal_sha256: expectedWalSha,
        parity_checks_passed: parityChecks,
        parity_100_pct: true,
        code_size: {
          rc4_3_exe_bytes: built.rkv.rc4_3.exeBytes,
          rc4opt_3_exe_bytes: built.rkv.rc4opt_3.exeBytes,
          rc4_3_text_bytes: built.rkv.rc4_3.textBytes,
          rc4opt_3_text_bytes: built.rkv.rc4opt_3.textBytes,
          text_reduction_pct: built.rkv.text_reduction_pct,
        },
        engines: enginesOut,
        paired_ratios: {
          rc4_3_over_rc4opt_3_median: round3(quantile(pairedOptVsBase, 0.5)),
          rc4_3_over_rc4opt_3_min: round3(pairedOptVsBase[0]),
          rc4_3_over_rc4opt_3_max: round3(pairedOptVsBase[pairedOptVsBase.length - 1]),
          node_over_rc4opt_3_median: round3(quantile(pairedNodeVsOpt, 0.5)),
        },
      });
    }

    // ------------------------------------------------------------------------
    // Dedicated Minimal Cold-Startup & Footprint Comparison (15 rotated trials)
    // ------------------------------------------------------------------------
    const startupTargets = [
      { id: 'rgrep_rc4opt_3', cmd: [built.rgrep.rc4opt_3.exePath, '-c', 'ERROR_AUTH_TIMEOUT', tinyLog], env: cleanEnv, want: '1', bin: built.rgrep.rc4opt_3.exePath },
      { id: 'rjq_rc4opt_3', cmd: [built.rjq.rc4opt_3.exePath, '.k', tinyJson], env: cleanEnv, want: '42', bin: built.rjq.rc4opt_3.exePath },
      { id: 'rkv_rc4opt_3', cmd: [built.rkv.rc4opt_3.exePath, 'verify', tinyDb], env: cleanEnv, want: 'OK records=1 keys=1', bin: built.rkv.rc4opt_3.exePath },
      { id: 'host_grep', cmd: [grepBin, '-F', '-c', 'ERROR_AUTH_TIMEOUT', tinyLog], env: cleanEnv, want: '1', bin: grepBin },
      { id: 'host_jq', cmd: [jqBin, '-c', '.k', tinyJson], env: cleanEnv, want: '42', bin: jqBin },
      { id: 'node_rgrep', cmd: [nodeBin, nodeRgrepJs, 'ERROR_AUTH_TIMEOUT', tinyLog], env: nodeEnv, want: '1', bin: nodeBin },
      { id: 'node_rjq', cmd: [nodeBin, nodeRjqJs, '.k', tinyJson], env: nodeEnv, want: '42', bin: nodeBin },
      { id: 'node_rkv', cmd: [nodeBin, nodeRkvJs, 'verify', tinyDb], env: nodeEnv, want: 'OK records=1 keys=1', bin: nodeBin },
    ];
    const startMs = Object.fromEntries(startupTargets.map(x => [x.id, []]));
    const startRss = Object.fromEntries(startupTargets.map(x => [x.id, []]));
    for (let t = 0; t < startupTrials; t++) {
      for (let k = 0; k < startupTargets.length; k++) {
        const tgt = startupTargets[(t + k) % startupTargets.length];
        const res = runTimed(harnessExe, tgt.cmd, tmp, tgt.env);
        assert.equal(res.stdout, tgt.want, `startup parity mismatch (${tgt.id})`);
        startMs[tgt.id].push(res.ms);
        startRss[tgt.id].push(res.rss_kb);
      }
    }
    const coldStartupSummary = {};
    for (const tgt of startupTargets) {
      const s = summarize(startMs[tgt.id]);
      const rssSorted = [...startRss[tgt.id]].sort((a, b) => a - b);
      coldStartupSummary[tgt.id] = {
        median_ms: s.median_ms,
        p95_ms: s.p95_ms,
        min_ms: s.min_ms,
        rss_median_kb: Math.round(quantile(rssSorted, 0.5)),
        binary_bytes: fs.statSync(tgt.bin).size,
        samples_ms: s.samples_ms,
      };
    }

    const report = {
      schema_version: 1,
      generated_utc: new Date().toISOString(),
      environment: {
        platform: process.platform,
        arch: process.arch,
        cpu_model: os.cpus()[0]?.model || 'unknown',
        cpu_count: os.cpus().length,
        grep: getVersion(grepBin),
        jq: getVersion(jqBin),
        gcc: getVersion('/usr/bin/gcc'),
        node: process.version,
      },
      compiler_provenance: {
        rc4opt_3_obj_sha256: rc4optObjSha256,
        built_under_poisoned_path: ['node', 'rustc', 'as'],
        elf_needed: ['libc.so.6'],
        elf_stack: 'GNU_STACK RW',
      },
      methodology: {
        cold_trials: coldTrials,
        warmup_runs_per_engine: 2,
        quick_trials: quickTrials,
        confirmation_trials: confirmTrials,
        startup_trials: startupTrials,
        schedule: 'cyclic rotated interleaved paired trials',
        runtime_loaded_corpora: true,
        hang_protection: 'setpriv --no-new-privs prlimit --cpu=10 + timeout 20s',
      },
      cold_startup: coldStartupSummary,
      workloads,
    };

    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
    console.error(`[bench-apps] Wrote ${outPath}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (require.main === module) {
  main();
}
