#!/usr/bin/env node
'use strict';

// 7-trial paired benchmark harness for Runelle Stage-4 Flagship Applications:
//   1. rmcp_daemon (rc4opt_3 + runtime-stage4 + agent-portable + concurrency)
//      vs equivalent Node.js HTTP/1.1 + MCP JSON-RPC 2.0 + SSE + RKV1 SHA-256 WAL daemon
//      (startup ms, 200-request p50/p99 latency, peak RSS via /proc/<pid>/status VmHWM, binary size)
//   2. rtensor_cli (rc4opt_3 + runtime-stage4)
//      vs equivalent Node.js checked Q16.16 tensor implementation
//      (cold startup, compute forward pass latency, peak RSS via C11 wait4 ru_maxrss, binary size)
//
// Asserts 100% bit-exact parity (response digests, WAL SHA-256, rtensor output_sha256)
// across every single trial.

const { createHash } = require('node:crypto');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const APPS_DIR = __dirname;
const BOOT_DIR = path.join(REPO_ROOT, 'bootstrap');
const X64_DIR = path.join(BOOT_DIR, 'linux', 'x64');
const STAGE4_DIR = path.join(X64_DIR, 'stage4');
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');

const DEFAULT_OUT = path.join(APPS_DIR, 'results-flagship-bench.json');
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

function parseArgs(argv) {
  const opts = { trials: 7, out: DEFAULT_OUT, buildDir: null };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--trials' && i + 1 < argv.length) {
      opts.trials = Number(argv[++i]);
    } else if (argv[i] === '--out' && i + 1 < argv.length) {
      opts.out = path.resolve(argv[++i]);
    } else if (argv[i] === '--build-dir' && i + 1 < argv.length) {
      opts.buildDir = path.resolve(argv[++i]);
    } else {
      throw new Error(`Unknown argument: ${argv[i]}`);
    }
  }
  if (!Number.isInteger(opts.trials) || opts.trials < 1 || opts.trials > 50) {
    throw new Error('--trials must be integer 1..50');
  }
  return opts;
}

const sha256Hex = buf => createHash('sha256').update(buf).digest('hex');

function quantile(sorted, q) {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function summarize(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    samples: values.map(v => Number(v.toFixed(4))),
    min: Number(sorted[0].toFixed(4)),
    p50: Number(quantile(sorted, 0.5).toFixed(4)),
    p95: Number(quantile(sorted, 0.95).toFixed(4)),
    p99: Number(quantile(sorted, 0.99).toFixed(4)),
    max: Number(sorted[sorted.length - 1].toFixed(4)),
  };
}

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  return quantile(s, 0.5);
}

function readVmHwmKib(pid) {
  const txt = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
  const m = txt.match(/^VmHWM:\s+(\d+)\s+kB$/m);
  if (!m) throw new Error(`Missing VmHWM for pid ${pid}`);
  return Number(m[1]);
}

function writeTimingHarness(tmpDir) {
  const src = `#define _DEFAULT_SOURCE
#define _POSIX_C_SOURCE 200809L
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#include <fcntl.h>

int main(int argc, char **argv) {
  if (argc < 3) return 2;
  const char *out_path = argv[1];
  int out_fd = open(out_path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
  if (out_fd < 0) return 2;

  struct timespec t0, t1;
  clock_gettime(CLOCK_MONOTONIC, &t0);
  pid_t pid = fork();
  if (pid < 0) return 2;
  if (pid == 0) {
    if (dup2(out_fd, STDOUT_FILENO) < 0) _exit(126);
    close(out_fd);
    execv(argv[2], &argv[2]);
    _exit(127);
  }
  close(out_fd);
  int status = 0;
  struct rusage ru;
  if (wait4(pid, &status, 0, &ru) < 0) return 2;
  clock_gettime(CLOCK_MONOTONIC, &t1);
  double ms = (double)(t1.tv_sec - t0.tv_sec) * 1000.0 +
              (double)(t1.tv_nsec - t0.tv_nsec) / 1000000.0;
  int code = WIFEXITED(status) ? WEXITSTATUS(status) : -WTERMSIG(status);
  printf("%.6f %ld %d\\n", ms, ru.ru_maxrss, code);
  return 0;
}
`;
  const cPath = path.join(tmpDir, 'timer.c');
  const exePath = path.join(tmpDir, 'timer');
  fs.writeFileSync(cPath, src);
  execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', cPath, '-o', exePath], {
    env: CLEAN_ENV,
    timeout: 15000,
  });
  return exePath;
}

function runTimed(timerExe, outCapturePath, exe, args = [], env = CLEAN_ENV) {
  const r = spawnSync(timerExe, [outCapturePath, exe, ...args], {
    env,
    encoding: 'utf8',
    timeout: 30000,
  });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`timer failed (${r.status}): ${r.stderr}`);
  const parts = r.stdout.trim().split(/\s+/);
  const ms = Number(parts[0]);
  const rssKib = Number(parts[1]);
  const code = Number(parts[2]);
  if (code !== 0) {
    throw new Error(`${exe} exited ${code}`);
  }
  return { ms, rssKib, stdout: fs.readFileSync(outCapturePath, 'utf8') };
}

function mustBounded(exe, input, cwd, env) {
  const r = spawnSync('/usr/bin/setpriv', [
    '--no-new-privs', '/usr/bin/prlimit', '--cpu=10', '--', exe,
  ], { cwd, env, input, maxBuffer: 32 << 20, timeout: 20000 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${exe} exit ${r.status}: ${r.stderr.toString()}`);
  return r.stdout;
}

function bootstrapAndBuild(tmpDir) {
  const cleanEnv = { ...CLEAN_ENV, TMPDIR: tmpDir };
  const poisonDir = path.join(tmpDir, 'poison');
  fs.mkdirSync(poisonDir, { recursive: true });
  for (const tool of ['node', 'rustc', 'as']) {
    fs.writeFileSync(
      path.join(poisonDir, tool),
      `#!/bin/sh\necho "FORBIDDEN:${tool}" >&2\nexit 99\n`,
      { mode: 0o755 }
    );
  }
  const poisonEnv = { PATH: `${poisonDir}:/usr/bin:/bin`, LC_ALL: 'C', TMPDIR: tmpDir };

  const rc3Dir = path.join(tmpDir, 'rc3-seed');
  fs.mkdirSync(rc3Dir, { recursive: true });
  const entrySrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'entry.S'), 'utf8')
    .replace(/^\.endmacro$/gm, '.endm');
  fs.writeFileSync(path.join(rc3Dir, 'entry.S'), entrySrc);
  fs.writeFileSync(path.join(rc3Dir, 'runtime.c'), fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'runtime.c')));
  execFileSync('cc', [
    '-c', 'entry.S', '-D__exit=_exit',
    ...['start', 'read', 'write', 'get', 'put', 'abort'].map(s => `-D_runelle_${s}=runelle_${s}`),
    '-o', 'entry.o',
  ], { cwd: rc3Dir, env: cleanEnv, timeout: 15000 });
  execFileSync('cc', ['-O2', '-c', 'runtime.c', '-o', 'runtime.o'], { cwd: rc3Dir, env: cleanEnv, timeout: 15000 });

  const rt4Obj = path.join(tmpDir, 'runtime-stage4.o');
  const rtAgentObj = path.join(tmpDir, 'runtime-stage4-agent-portable.o');
  const rtConcObj = path.join(tmpDir, 'runtime-stage4-concurrency.o');
  for (const [src, obj] of [
    ['runtime-stage4.c', rt4Obj],
    ['runtime-stage4-agent-portable.c', rtAgentObj],
    ['runtime-stage4-concurrency.c', rtConcObj],
  ]) {
    execFileSync('cc', [
      '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror',
      '-c', path.join(STAGE4_DIR, src), '-o', obj,
    ], { env: cleanEnv, timeout: 15000 });
  }

  const snapSrc = fs.readFileSync(path.join(BOOT_DIR, 'compiler.runelle'));
  const histSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'compiler-f8228236.runelle'));
  const rc3Src = fs.readFileSync(path.join(X64_DIR, 'runellec.runelle'));
  fs.writeFileSync(path.join(rc3Dir, 'seed.js'), fs.readFileSync(path.join(BOOT_DIR, 'seed.js')));
  fs.writeFileSync(path.join(rc3Dir, 'hist.runelle'), histSrc);
  execFileSync(process.execPath, ['seed.js', 'hist.runelle', 'seed.bin'], { cwd: rc3Dir, timeout: 15000 });
  const wrapLink = (name, raw) => {
    fs.writeFileSync(path.join(rc3Dir, `${name}.raw`), raw);
    execFileSync('as', ['--64', '-o', `${name}.o`], {
      cwd: rc3Dir, env: cleanEnv,
      input: `.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "${name}.raw"\n`,
      timeout: 15000,
    });
    execFileSync('cc', ['runtime.o', 'entry.o', `${name}.o`, '-Wl,-z,noexecstack', '-o', name], {
      cwd: rc3Dir, env: cleanEnv, timeout: 15000,
    });
    return path.join(rc3Dir, name);
  };
  const s0 = wrapLink('s0', fs.readFileSync(path.join(rc3Dir, 'seed.bin')));
  const hist = wrapLink('hist', mustBounded(s0, histSrc, rc3Dir, cleanEnv));
  const s1 = wrapLink('s1', mustBounded(hist, snapSrc, rc3Dir, cleanEnv));
  const s3 = wrapLink('s3', mustBounded(s1, snapSrc, rc3Dir, cleanEnv));
  const rc1 = wrapLink('rc1', mustBounded(s3, rc3Src, rc3Dir, cleanEnv));
  fs.writeFileSync(path.join(rc3Dir, 'rc2.o'), mustBounded(rc1, rc3Src, rc3Dir, cleanEnv));
  execFileSync('cc', ['runtime.o', 'entry.o', 'rc2.o', '-Wl,-z,noexecstack', '-o', 'rc2'], { cwd: rc3Dir, env: cleanEnv, timeout: 15000 });
  fs.writeFileSync(path.join(rc3Dir, 'rc3.o'), mustBounded(path.join(rc3Dir, 'rc2'), rc3Src, rc3Dir, cleanEnv));
  execFileSync('cc', ['runtime.o', 'entry.o', 'rc3.o', '-Wl,-z,noexecstack', '-o', 'rc3'], { cwd: rc3Dir, env: cleanEnv, timeout: 15000 });

  const s4Dir = path.join(tmpDir, 's4');
  execFileSync('/bin/sh', [
    path.join(STAGE4_DIR, 'stage4-build.sh'), 'bootstrap',
    '--runellec3', path.join(rc3Dir, 'rc3'),
    '--entry-obj', path.join(rc3Dir, 'entry.o'),
    '--runtime-obj', rt4Obj,
    '--out-dir', s4Dir,
  ], { env: poisonEnv, timeout: 30000 });

  const optSrc = fs.readFileSync(path.join(STAGE4_DIR, 'runellec4-opt.runelle'));
  let prev = path.join(s4Dir, 'rc4_3');
  for (const st of [1, 2, 3]) {
    const oBuf = mustBounded(prev, optSrc, s4Dir, poisonEnv);
    const oPath = path.join(s4Dir, `rc4opt_${st}.o`);
    const ePath = path.join(s4Dir, `rc4opt_${st}`);
    fs.writeFileSync(oPath, oBuf);
    execFileSync('cc', [rt4Obj, oPath, '-Wl,-z,noexecstack', '-o', ePath], { env: poisonEnv, timeout: 15000 });
    prev = ePath;
  }

  const rc4optExe = path.join(s4Dir, 'rc4opt_3');
  const rc4optObjSha = sha256Hex(fs.readFileSync(path.join(s4Dir, 'rc4opt_3.o')));

  const buildApp = (name, libs, extraObjs) => {
    let combined = '';
    for (const l of libs) {
      combined += fs.readFileSync(path.join(STDLIB_S4_DIR, `${l}.runelle`), 'utf8') + '\n';
    }
    combined += fs.readFileSync(path.join(APPS_DIR, `${name}.runelle`), 'utf8') + '\n';
    const objPath = path.join(tmpDir, `${name}.o`);
    const exePath = path.join(tmpDir, name);
    fs.writeFileSync(objPath, mustBounded(rc4optExe, combined, tmpDir, poisonEnv));
    execFileSync('cc', [rt4Obj, ...extraObjs, objPath, '-Wl,-z,noexecstack', '-o', exePath], {
      env: poisonEnv,
      timeout: 15000,
    });
    return exePath;
  };

  const rmcpExe = buildApp(
    'rmcp_daemon',
    ['mem', 'vec', 'str', 'hashmap', 'buf', 'hash', 'io', 'net', 'json_dom', 'mcp', 'sync', 'thread'],
    [rtAgentObj, rtConcObj]
  );
  const rtensorExe = buildApp(
    'rtensor_cli',
    ['mem', 'vec', 'str', 'buf', 'hash', 'io'],
    []
  );
  return { rmcpExe, rtensorExe, rc4optObjSha };
}

function compileExistingBuildDir(buildDir) {
  const rmcpExe = path.join(buildDir, 'rmcp_daemon');
  const rtensorExe = path.join(buildDir, 'rtensor_cli');
  const rc4optObj = path.join(buildDir, 'rc4opt_3.o');
  if (!fs.existsSync(rmcpExe) || !fs.existsSync(rtensorExe)) {
    throw new Error(`Missing prebuilt binaries in ${buildDir}`);
  }
  const rc4optObjSha = fs.existsSync(rc4optObj) ? sha256Hex(fs.readFileSync(rc4optObj)) : 'prebuilt';
  return { rmcpExe, rtensorExe, rc4optObjSha };
}

function writeNodeDaemons(tmpDir) {
  const rmcpNode = path.join(tmpDir, 'rmcp_daemon_node.js');
  fs.writeFileSync(rmcpNode, `'use strict';
const fs = require('node:fs');
const http = require('node:http');
const { createHash } = require('node:crypto');

const args = process.argv.slice(2);
let portReq = 0, workers = 2, walPath = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--port') portReq = Number(args[++i]);
  else if (args[i] === '--wal') walPath = args[++i];
  else if (args[i] === '--workers') workers = Number(args[++i]);
}

function mixStep(state, idx) {
  let x = (state ^ idx) & 0x7fffffff;
  x = (x ^ ((x << 13) | 0)) & 0x7fffffff;
  x = (x ^ (x >>> 17)) & 0x7fffffff;
  x = (x ^ ((x << 5) | 0)) & 0x7fffffff;
  return x;
}

function runWorkerChecksum(seedIn, roundsIn) {
  const rounds = Math.max(1, Math.min(500000, roundsIn | 0));
  const nTasks = workers;
  const effPer = Math.max(1, Math.trunc(rounds / nTasks));
  let combined = 0;
  for (let t = 0; t < nTasks; t++) {
    let acc = (seedIn ^ (t * 1009 + 17)) & 0x7fffffff;
    if (acc === 0) acc = 324508639;
    for (let i = 1; i <= effPer; i++) acc = mixStep(acc, i);
    combined = mixStep(combined ^ acc, t + 1);
  }
  totalWorkerJobs += nTasks;
  return { checksum: combined, tasks: nTasks, workers, total_worker_jobs: totalWorkerJobs };
}

function encodeWalFrame(op, key, val) {
  const kb = Buffer.from(key, 'utf8');
  const vb = Buffer.from(val, 'utf8');
  const recLen = 9 + kb.length + vb.length;
  const payload = Buffer.allocUnsafe(8 + recLen);
  payload.write('RKV1', 0, 'ascii');
  payload.writeUInt32LE(recLen, 4);
  payload[8] = op;
  payload.writeUInt32LE(kb.length, 9);
  payload.writeUInt32LE(vb.length, 13);
  kb.copy(payload, 17);
  vb.copy(payload, 17 + kb.length);
  const digest = createHash('sha256').update(payload).digest();
  return Buffer.concat([payload, digest]);
}

const kv = new Map();
const events = [];
let evtSeq = 0;
let walBuf = Buffer.alloc(0);
let walRecords = 0;
let totalWorkerJobs = 0;
let reqTotal = 0, reqHealth = 0, reqMetrics = 0, reqMcp = 0, reqSse = 0, toolCalls = 0, errorsTotal = 0;
const startMs = Date.now();

function pushEvt(type, data) {
  evtSeq++;
  events.push({ seq: evtSeq, type, data });
  if (events.length > 128) events.shift();
}

const tools = [
  { name: 'kv_set', description: 'Persist key/value pair into SHA-256 RKV1 WAL', inputSchema: { type: 'object', properties: { key: { type: 'string' }, value: { type: 'string' } }, required: ['key', 'value'] } },
  { name: 'kv_get', description: 'Read key value from WAL-backed store', inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] } },
  { name: 'sha256', description: 'Compute FIPS 180-4 SHA-256 digest', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
  { name: 'grep_text', description: 'Fixed-string line search returning matching lines', inputSchema: { type: 'object', properties: { text: { type: 'string' }, pattern: { type: 'string' } }, required: ['text', 'pattern'] } },
  { name: 'worker_checksum', description: 'Parallel scalar checksum', inputSchema: { type: 'object', properties: { seed: { type: 'integer' }, rounds: { type: 'integer' } } } },
];

const send = (res, status, ctype, body) => {
  const buf = Buffer.from(body, 'utf8');
  res.writeHead(status, {
    'Content-Type': ctype,
    'Content-Length': buf.length,
    'Connection': 'close',
    'X-Runelle-Daemon': 'rmcp-node',
  });
  res.end(buf);
};

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    reqTotal++;
    if (req.method === 'GET' && u.pathname === '/health') {
      reqHealth++;
      return send(res, 200, 'application/json', JSON.stringify({
        status: 'ok', daemon: 'rmcp_daemon_node', runtime: 'node-' + process.version,
        port: server.address().port, workers, keys: kv.size, wal_records: walRecords, vsys: 0,
      }));
    }
    if (req.method === 'GET' && u.pathname === '/metrics') {
      reqMetrics++;
      return send(res, 200, 'application/json', JSON.stringify({
        requests_total: reqTotal, health_requests: reqHealth, metrics_requests: reqMetrics,
        mcp_requests: reqMcp, sse_requests: reqSse, tool_calls: toolCalls, errors_total: errorsTotal,
        kv_keys: kv.size, wal_records: walRecords, events_total: evtSeq,
        worker_jobs: totalWorkerJobs, pool_workers: workers, uptime_ms: Date.now() - startMs,
      }));
    }
    if (req.method === 'GET' && u.pathname === '/events') {
      reqSse++;
      const sinceParam = u.searchParams.get('since');
      const leid = req.headers['last-event-id'];
      const since = sinceParam !== null ? Number(sinceParam) : (leid ? Number(leid) : 0);
      let out = '';
      for (const e of events) {
        if (e.seq > since) out += 'id: ' + e.seq + '\\nevent: ' + e.type + '\\ndata: ' + e.data + '\\n\\n';
      }
      out += ': eof\\n\\n';
      return send(res, 200, 'text/event-stream', out);
    }
    if (req.method === 'POST' && u.pathname === '/mcp') {
      reqMcp++;
      let msg;
      try { msg = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { return send(res, 200, 'application/json', JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } })); }
      const id = msg.id ?? -1;
      if (msg.method === 'notifications/initialized') return send(res, 202, 'application/json', '');
      if (msg.method === 'initialize') {
        return send(res, 200, 'application/json', JSON.stringify({
          jsonrpc: '2.0', id,
          result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'rmcp_daemon_node', version: '1.0.0' } },
        }));
      }
      if (msg.method === 'tools/list') {
        return send(res, 200, 'application/json', JSON.stringify({ jsonrpc: '2.0', id, result: { tools } }));
      }
      if (msg.method === 'tools/call') {
        toolCalls++;
        const name = msg.params?.name;
        const a = msg.params?.arguments || {};
        let text = '';
        if (name === 'kv_set') {
          const frame = encodeWalFrame(1, a.key, a.value);
          const sha = createHash('sha256').update(frame).digest('hex');
          walBuf = Buffer.concat([walBuf, frame]);
          walRecords++;
          if (walPath) fs.writeFileSync(walPath, walBuf);
          kv.set(a.key, a.value);
          text = JSON.stringify({ ok: true, key: a.key, wal_records: walRecords, sha256: sha });
          pushEvt('kv_set', text);
        } else if (name === 'kv_get') {
          text = kv.has(a.key)
            ? JSON.stringify({ found: true, key: a.key, value: kv.get(a.key) })
            : JSON.stringify({ found: false, key: a.key });
        } else if (name === 'sha256') {
          const dig = createHash('sha256').update(a.text, 'utf8').digest('hex');
          text = JSON.stringify({ sha256: dig, bytes: Buffer.byteLength(a.text, 'utf8') });
          pushEvt('sha256', text);
        } else if (name === 'grep_text') {
          const lines = a.text.split('\\n');
          if (a.text.endsWith('\\n')) lines.pop();
          const matched = lines.filter(l => l.includes(a.pattern));
          text = JSON.stringify({ matches: matched.length, lines: matched });
          pushEvt('grep_text', text);
        } else if (name === 'worker_checksum') {
          text = JSON.stringify(runWorkerChecksum(a.seed ?? 1, a.rounds ?? 1000));
          pushEvt('worker_checksum', text);
        } else {
          errorsTotal++;
          return send(res, 200, 'application/json', JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32602, message: 'unknown tool' } }));
        }
        return send(res, 200, 'application/json', JSON.stringify({
          jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError: false },
        }));
      }
      errorsTotal++;
      return send(res, 200, 'application/json', JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found' } }));
    }
    errorsTotal++;
    return send(res, 404, 'application/json', JSON.stringify({ error: 'not_found', path: u.pathname }));
  });
});

server.listen(portReq, '127.0.0.1', () => {
  const port = server.address().port;
  pushEvt('ready', JSON.stringify({ port, workers, wal_records: walRecords }));
  process.stdout.write('READY port=' + port + ' workers=' + workers + ' wal_records=' + walRecords + ' keys=' + kv.size + '\\n');
});
`);

  const rtensorNode = path.join(tmpDir, 'rtensor_node.js');
  fs.writeFileSync(rtensorNode, `'use strict';
const { createHash } = require('node:crypto');

const Q16_ONE = 65536;
const Q16_LN2 = 45426;
const Q16_HALF_LN2 = 22713;
const Q16_EPS = 65;
const Q16_RES_SCALE = 49152;
const I32_MAX = 2147483647;
const I32_MIN = -2147483648;

let dim = 16, layers = 2, seed = 42, iters = 1;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--dim') dim = Number(args[++i]);
  else if (args[i] === '--layers') layers = Number(args[++i]);
  else if (args[i] === '--seed') seed = Number(args[++i]);
  else if (args[i] === '--iters') iters = Number(args[++i]);
}

function checkedAdd(a, b) {
  const s = a + b;
  if (s > I32_MAX || s < I32_MIN) throw new Error('overflow');
  return s | 0;
}

function q16Mul(a, b) {
  const p = BigInt(a) * BigInt(b);
  const neg = p < 0n;
  const ap = neg ? -p : p;
  const q = Number((ap + 32768n) >> 16n);
  if (q > I32_MAX) throw new Error('q16Mul overflow');
  return neg ? -q : q;
}

function q16Div(a, b) {
  if (b === 0) throw new Error('div0');
  const neg = (a < 0) !== (b < 0);
  const ua = BigInt(Math.abs(a));
  const ub = BigInt(Math.abs(b));
  const q = Number(((ua << 16n) * 2n + ub) / (2n * ub));
  if (q > I32_MAX) throw new Error('q16Div overflow');
  return neg ? -q : q;
}

function q16Sqrt(a) {
  if (a < 0) throw new Error('sqrt neg');
  if (a === 0) return 0;
  const target = BigInt(a) << 16n;
  let lo = 0, hi = 11863283;
  while (lo < hi) {
    const mid = lo + ((hi - lo + 1) >> 1);
    const bm = BigInt(mid);
    if (bm * bm <= target) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function q16ExpHorner(x) {
  if (x <= -786432) return 0;
  if (x === 0) return Q16_ONE;
  const k = Math.trunc((x - Q16_HALF_LN2) / Q16_LN2);
  const r = x - k * Q16_LN2;
  let p = 13;
  p = q16Mul(p, r) + 91;
  p = q16Mul(p, r) + 546;
  p = q16Mul(p, r) + 2731;
  p = q16Mul(p, r) + 10923;
  p = q16Mul(p, r) + 32768;
  p = q16Mul(p, r) + 65536;
  p = q16Mul(p, r) + 65536;
  if (p < 0) return 0;
  const sh = -k;
  if (sh >= 31) return 0;
  return p >> sh;
}

function rngNext(state) {
  let x = state & I32_MAX;
  if (x === 0) x = 324508639;
  x = (x ^ ((x << 13) | 0)) & I32_MAX;
  x = (x ^ (x >>> 17)) & I32_MAX;
  x = (x ^ ((x << 5) | 0)) & I32_MAX;
  return x;
}

function rmsnorm(x, w, n, eps, out) {
  let sumSq = 0;
  for (let i = 0; i < n; i++) sumSq = checkedAdd(sumSq, q16Mul(x[i], x[i]));
  const meanSq = checkedAdd(Math.trunc(sumSq / n), eps);
  const rms = q16Sqrt(meanSq);
  const invRms = q16Div(Q16_ONE, rms);
  for (let i = 0; i < n; i++) out[i] = q16Mul(q16Mul(x[i], invRms), w[i]);
}

function softmax(x, n, out) {
  let mx = x[0];
  for (let i = 1; i < n; i++) if (x[i] > mx) mx = x[i];
  const exps = new Int32Array(n);
  let sumE = 0;
  for (let i = 0; i < n; i++) {
    const e = q16ExpHorner(x[i] - mx);
    exps[i] = e;
    sumE = checkedAdd(sumE, e);
  }
  for (let i = 0; i < n; i++) out[i] = q16Div(exps[i], sumE);
}

function q8Matvec(wq8, scales, x, rows, cols, out) {
  for (let r = 0; r < rows; r++) {
    const base = r * cols;
    let acc = 0;
    for (let c = 0; c < cols; c++) {
      const term = q16Mul(x[c], wq8[base + c] * 512);
      acc = checkedAdd(acc, term);
    }
    out[r] = q16Mul(acc, scales[r]);
  }
}

function fnv1a32(buf) {
  let h = 0x811c9dc5;
  for (let i = 0; i < buf.length; i++) {
    h ^= buf[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function toBytes(arr) {
  const b = Buffer.allocUnsafe(arr.length * 4);
  for (let i = 0; i < arr.length; i++) b.writeInt32LE(arr[i], i * 4);
  return b;
}

const x0 = new Int32Array(dim);
const gamma1 = new Int32Array(dim);
const gamma2 = new Int32Array(dim);
const sQ = new Int32Array(dim);
const sU = new Int32Array(dim);
const sO = new Int32Array(dim);
const wq = new Int8Array(dim * dim);
const wu = new Int8Array(dim * dim);
const wo = new Int8Array(dim * dim);

let rng = rngNext(seed + 1337);
for (let i = 0; i < dim; i++) { rng = rngNext(rng); x0[i] = (rng % 262145) - 131072; }
for (let i = 0; i < dim; i++) {
  rng = rngNext(rng); gamma1[i] = 49152 + (rng % 32768);
  rng = rngNext(rng); gamma2[i] = 49152 + (rng % 32768);
  rng = rngNext(rng); sQ[i] = 32768 + (rng % 32768);
  rng = rngNext(rng); sU[i] = 32768 + (rng % 32768);
  rng = rngNext(rng); sO[i] = 32768 + (rng % 32768);
}
for (let i = 0; i < dim * dim; i++) { rng = rngNext(rng); wq[i] = (rng % 193) - 96; }
for (let i = 0; i < dim * dim; i++) { rng = rngNext(rng); wu[i] = (rng % 193) - 96; }
for (let i = 0; i < dim * dim; i++) { rng = rngNext(rng); wo[i] = (rng % 193) - 96; }

const bufRms = new Int32Array(dim);
const bufSm = new Int32Array(dim);
const bufMv = new Int32Array(dim);
const bufH = new Int32Array(dim);
const bufQ = new Int32Array(dim);
const bufA = new Int32Array(dim);
const bufU = new Int32Array(dim);
const bufG = new Int32Array(dim);
const bufO = new Int32Array(dim);
const cur = new Int32Array(dim);

rmsnorm(x0, gamma1, dim, Q16_EPS, bufRms);
softmax(bufRms, dim, bufSm);
q8Matvec(wq, sQ, bufSm, dim, dim, bufMv);

let smSum = 0;
for (let i = 0; i < dim; i++) smSum += bufSm[i];

for (let it = 0; it < iters; it++) {
  cur.set(x0);
  for (let ly = 0; ly < layers; ly++) {
    rmsnorm(cur, gamma1, dim, Q16_EPS, bufH);
    q8Matvec(wq, sQ, bufH, dim, dim, bufQ);
    softmax(bufQ, dim, bufA);
    rmsnorm(bufA, gamma2, dim, Q16_EPS, bufH);
    q8Matvec(wu, sU, bufH, dim, dim, bufU);
    for (let i = 0; i < dim; i++) bufG[i] = q16Mul(bufU[i] > 0 ? bufU[i] : 0, bufA[i]);
    q8Matvec(wo, sO, bufG, dim, dim, bufO);
    for (let i = 0; i < dim; i++) cur[i] = q16Mul(checkedAdd(cur[i], bufO[i]), Q16_RES_SCALE);
  }
}

const rmsB = toBytes(bufRms);
const smB = toBytes(bufSm);
const mvB = toBytes(bufMv);
const fwdB = toBytes(cur);
const sha = createHash('sha256').update(Buffer.concat([rmsB, smB, mvB, fwdB])).digest('hex');
process.stdout.write(JSON.stringify({
  schema: 'rtensor-v1', dim, layers, seed, iters,
  rmsnorm_fnv: fnv1a32(rmsB), softmax_fnv: fnv1a32(smB),
  q8_matvec_fnv: fnv1a32(mvB), forward_fnv: fnv1a32(fwdB),
  output_sha256: sha, softmax_sum_q16: smSum,
}) + '\\n');
`);
  return { rmcpNode, rtensorNode };
}

function buildRequestPlan() {
  const plan = [];
  let id = 1;
  // Deterministic 200-request mix:
  //   40 GET /health, 20 GET /metrics, 30 kv_set, 30 kv_get, 30 sha256,
  //   20 grep_text, 15 worker_checksum(rounds=4000), 15 GET /events?since=1
  const add = (kind, method, urlPath, bodyObj = null) => {
    plan.push({
      kind,
      method,
      path: urlPath,
      body: bodyObj ? JSON.stringify(bodyObj) : null,
    });
  };
  for (let i = 0; i < 40; i++) add('health', 'GET', '/health');
  for (let i = 0; i < 20; i++) add('metrics', 'GET', '/metrics');
  for (let i = 0; i < 30; i++) {
    add('kv_set', 'POST', '/mcp', {
      jsonrpc: '2.0', id: id++, method: 'tools/call',
      params: { name: 'kv_set', arguments: { key: `k_${i}`, value: `val_${i}_runelle` } },
    });
  }
  for (let i = 0; i < 30; i++) {
    add('kv_get', 'POST', '/mcp', {
      jsonrpc: '2.0', id: id++, method: 'tools/call',
      params: { name: 'kv_get', arguments: { key: `k_${i}` } },
    });
  }
  for (let i = 0; i < 30; i++) {
    add('sha256', 'POST', '/mcp', {
      jsonrpc: '2.0', id: id++, method: 'tools/call',
      params: { name: 'sha256', arguments: { text: `payload-item-${i}-stage4-deterministic` } },
    });
  }
  for (let i = 0; i < 20; i++) {
    add('grep_text', 'POST', '/mcp', {
      jsonrpc: '2.0', id: id++, method: 'tools/call',
      params: {
        name: 'grep_text',
        arguments: {
          text: `INFO boot ok\nERR_AUTH fail ${i}\nINFO req ok\nERR_AUTH retry ${i}\nINFO done`,
          pattern: 'ERR_AUTH',
        },
      },
    });
  }
  for (let i = 0; i < 15; i++) {
    add('worker_checksum', 'POST', '/mcp', {
      jsonrpc: '2.0', id: id++, method: 'tools/call',
      params: { name: 'worker_checksum', arguments: { seed: 100 + i, rounds: 4000 } },
    });
  }
  for (let i = 0; i < 15; i++) add('events', 'GET', '/events?since=1');
  if (plan.length !== 200) throw new Error(`Expected 200 requests, got ${plan.length}`);
  return plan;
}

function httpReq(port, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(body, 'utf8') : null;
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: urlPath,
      method,
      agent: false,
      headers: data ? {
        'Content-Type': 'application/json',
        'Content-Length': data.length,
      } : {},
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function runDaemonTrial(cmd, args, walPath, plan) {
  if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
  const tStart = process.hrtime.bigint();
  const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const banner = await new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', d => {
      out += d.toString('utf8');
      if (out.includes('\n')) resolve(out.trim());
    });
    child.stderr.on('data', d => process.stderr.write(d));
    child.on('error', reject);
    child.on('exit', code => reject(new Error(`Daemon exited early (${code})`)));
  });
  const startupMs = Number(process.hrtime.bigint() - tStart) / 1e6;
  const m = banner.match(/port=(\d+)/);
  if (!m) throw new Error(`Bad READY banner: ${banner}`);
  const port = Number(m[1]);

  const latsMs = [];
  const digests = [];
  const tBurstStart = process.hrtime.bigint();
  for (const step of plan) {
    const r0 = process.hrtime.bigint();
    const res = await httpReq(port, step.method, step.path, step.body);
    const dt = Number(process.hrtime.bigint() - r0) / 1e6;
    latsMs.push(dt);
    if (res.status !== 200) {
      throw new Error(`${step.kind} status=${res.status}: ${res.body}`);
    }
    if (step.kind === 'kv_set' || step.kind === 'kv_get' || step.kind === 'sha256' ||
        step.kind === 'grep_text' || step.kind === 'worker_checksum') {
      const parsed = JSON.parse(res.body);
      digests.push(parsed.result.content[0].text);
    }
  }
  const burstTotalMs = Number(process.hrtime.bigint() - tBurstStart) / 1e6;
  const peakRssKib = readVmHwmKib(child.pid);

  child.kill('SIGTERM');
  await new Promise(resolve => child.on('exit', resolve));

  const sortedLats = [...latsMs].sort((a, b) => a - b);
  const walSha = fs.existsSync(walPath)
    ? sha256Hex(fs.readFileSync(walPath))
    : sha256Hex(Buffer.alloc(0));
  return {
    startup_ms: startupMs,
    burst_total_ms: burstTotalMs,
    p50_ms: quantile(sortedLats, 0.50),
    p99_ms: quantile(sortedLats, 0.99),
    peak_rss_kib: peakRssKib,
    wal_sha256: walSha,
    tool_digest_sha256: sha256Hex(digests.join('\n')),
  };
}

async function main() {
  const opts = parseArgs(process.argv);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-flagship-bench-'));
  try {
    const { rmcpExe, rtensorExe, rc4optObjSha } = opts.buildDir
      ? compileExistingBuildDir(opts.buildDir)
      : bootstrapAndBuild(tmpDir);
    const { rmcpNode, rtensorNode } = writeNodeDaemons(tmpDir);
    const timerExe = writeTimingHarness(tmpDir);
    const plan = buildRequestPlan();

    const outCap = path.join(tmpDir, 'cap.out');
    const rmcpBinBytes = fs.statSync(rmcpExe).size;
    const rtensorBinBytes = fs.statSync(rtensorExe).size;
    const nodeBinBytes = fs.statSync(process.execPath).size;
    const rmcpScriptBytes = fs.statSync(rmcpNode).size;
    const rtensorScriptBytes = fs.statSync(rtensorNode).size;

    // 1. Daemon warmup (1 untimed full mix each)
    await runDaemonTrial(rmcpExe, ['--port', '0', '--wal', path.join(tmpDir, 'w_nat.wal'), '--workers', '4'], path.join(tmpDir, 'w_nat.wal'), plan);
    await runDaemonTrial(process.execPath, [rmcpNode, '--port', '0', '--wal', path.join(tmpDir, 'w_nod.wal'), '--workers', '4'], path.join(tmpDir, 'w_nod.wal'), plan);

    // 7 rotated interleaved paired daemon trials
    const dNative = [];
    const dNode = [];
    let daemonParityOk = 0;
    for (let t = 0; t < opts.trials; t++) {
      const natWal = path.join(tmpDir, `nat_${t}.wal`);
      const nodWal = path.join(tmpDir, `nod_${t}.wal`);
      let rNat, rNod;
      if (t % 2 === 0) {
        rNat = await runDaemonTrial(rmcpExe, ['--port', '0', '--wal', natWal, '--workers', '4'], natWal, plan);
        rNod = await runDaemonTrial(process.execPath, [rmcpNode, '--port', '0', '--wal', nodWal, '--workers', '4'], nodWal, plan);
      } else {
        rNod = await runDaemonTrial(process.execPath, [rmcpNode, '--port', '0', '--wal', nodWal, '--workers', '4'], nodWal, plan);
        rNat = await runDaemonTrial(rmcpExe, ['--port', '0', '--wal', natWal, '--workers', '4'], natWal, plan);
      }
      if (rNat.wal_sha256 !== rNod.wal_sha256) {
        throw new Error(`WAL SHA mismatch trial ${t}: native=${rNat.wal_sha256} node=${rNod.wal_sha256}`);
      }
      if (rNat.tool_digest_sha256 !== rNod.tool_digest_sha256) {
        throw new Error(`Tool digest mismatch trial ${t}`);
      }
      daemonParityOk++;
      dNative.push(rNat);
      dNode.push(rNod);
    }

    // 2. rtensor_cli vs Node.js equivalent (cold startup --iters 1 & compute --iters 50)
    const rtensorComputeArgs = ['--dim', '16', '--layers', '2', '--seed', '42', '--iters', '50'];
    const rtensorColdArgs = ['--dim', '16', '--layers', '2', '--seed', '42', '--iters', '1'];

    // Warmup
    runTimed(timerExe, outCap, rtensorExe, rtensorComputeArgs);
    runTimed(timerExe, outCap, process.execPath, [rtensorNode, ...rtensorComputeArgs]);

    const tNative = [];
    const tNode = [];
    const tNativeCold = [];
    const tNodeCold = [];
    let tensorParityOk = 0;
    let tensorSha = '';
    for (let t = 0; t < opts.trials; t++) {
      let cNat, cNod, wNat, wNod;
      if (t % 2 === 0) {
        cNat = runTimed(timerExe, outCap, rtensorExe, rtensorColdArgs);
        cNod = runTimed(timerExe, outCap, process.execPath, [rtensorNode, ...rtensorColdArgs]);
        wNat = runTimed(timerExe, outCap, rtensorExe, rtensorComputeArgs);
        wNod = runTimed(timerExe, outCap, process.execPath, [rtensorNode, ...rtensorComputeArgs]);
      } else {
        cNod = runTimed(timerExe, outCap, process.execPath, [rtensorNode, ...rtensorColdArgs]);
        cNat = runTimed(timerExe, outCap, rtensorExe, rtensorColdArgs);
        wNod = runTimed(timerExe, outCap, process.execPath, [rtensorNode, ...rtensorComputeArgs]);
        wNat = runTimed(timerExe, outCap, rtensorExe, rtensorComputeArgs);
      }
      if (cNat.stdout !== cNod.stdout || wNat.stdout !== wNod.stdout) {
        throw new Error(`rtensor parity mismatch trial ${t}:\nNAT=${wNat.stdout}\nNOD=${wNod.stdout}`);
      }
      tensorSha = JSON.parse(wNat.stdout).output_sha256;
      tensorParityOk++;
      tNativeCold.push(cNat);
      tNodeCold.push(cNod);
      tNative.push(wNat);
      tNode.push(wNod);
    }

    const cpus = os.cpus();
    const gccVer = execFileSync('gcc', ['--version'], { encoding: 'utf8', env: CLEAN_ENV }).split('\n')[0];

    const report = {
      schemaVersion: 1,
      trials: opts.trials,
      schedule: 'rotated-interleaved-paired (even: native-first, odd: node-first)',
      host: {
        platform: process.platform,
        arch: process.arch,
        cpuModel: cpus[0]?.model || 'unknown',
        cpuCount: cpus.length,
        gccVersion: gccVer,
        nodeVersion: process.version,
      },
      compiler: {
        name: 'rc4opt_3',
        rc4optObjSha256: rc4optObjSha,
        builtUnderPoisonedPath: !opts.buildDir,
      },
      rmcp_daemon: {
        requestsPerTrial: 200,
        requestMix: {
          health: 40, metrics: 20, kv_set: 30, kv_get: 30,
          sha256: 30, grep_text: 20, worker_checksum: 15, events: 15,
        },
        workers: 4,
        connectionMode: 'Connection: close (fresh loopback TCP per request)',
        parityVerifiedTrials: daemonParityOk,
        walSha256: dNative[0].wal_sha256,
        toolDigestSha256: dNative[0].tool_digest_sha256,
        notes: 'Native rmcp_daemon runs real OS pthread worker pool via runtime-stage4-concurrency.c and pure-Runelle SHA-256; Node.js baseline runs worker_checksum synchronously and uses OpenSSL node:crypto SHA-256 (conservative in Node favor).',
        native: {
          binaryBytes: rmcpBinBytes,
          startupMs: summarize(dNative.map(x => x.startup_ms)),
          burstTotalMs: summarize(dNative.map(x => x.burst_total_ms)),
          reqP50Ms: summarize(dNative.map(x => x.p50_ms)),
          reqP99Ms: summarize(dNative.map(x => x.p99_ms)),
          peakRssKib: summarize(dNative.map(x => x.peak_rss_kib)),
        },
        node: {
          runtimeBinaryBytes: nodeBinBytes,
          scriptBytes: rmcpScriptBytes,
          startupMs: summarize(dNode.map(x => x.startup_ms)),
          burstTotalMs: summarize(dNode.map(x => x.burst_total_ms)),
          reqP50Ms: summarize(dNode.map(x => x.p50_ms)),
          reqP99Ms: summarize(dNode.map(x => x.p99_ms)),
          peakRssKib: summarize(dNode.map(x => x.peak_rss_kib)),
        },
        ratios: {
          startupSpeedupNativeOverNode: Number((median(dNode.map(x => x.startup_ms)) / median(dNative.map(x => x.startup_ms))).toFixed(3)),
          burstSpeedupNativeOverNode: Number((median(dNode.map(x => x.burst_total_ms)) / median(dNative.map(x => x.burst_total_ms))).toFixed(3)),
          p50SpeedupNativeOverNode: Number((median(dNode.map(x => x.p50_ms)) / median(dNative.map(x => x.p50_ms))).toFixed(3)),
          p99SpeedupNativeOverNode: Number((median(dNode.map(x => x.p99_ms)) / median(dNative.map(x => x.p99_ms))).toFixed(3)),
          rssReductionNodeOverNative: Number((median(dNode.map(x => x.peak_rss_kib)) / median(dNative.map(x => x.peak_rss_kib))).toFixed(3)),
          binaryRatioNodeOverNative: Number((nodeBinBytes / rmcpBinBytes).toFixed(1)),
        },
      },
      rtensor_cli: {
        computeArgs: rtensorComputeArgs,
        coldArgs: rtensorColdArgs,
        parityVerifiedTrials: tensorParityOk,
        outputSha256: tensorSha,
        native: {
          binaryBytes: rtensorBinBytes,
          coldStartupMs: summarize(tNativeCold.map(x => x.ms)),
          coldPeakRssKib: summarize(tNativeCold.map(x => x.rssKib)),
          computeMs: summarize(tNative.map(x => x.ms)),
          computePeakRssKib: summarize(tNative.map(x => x.rssKib)),
        },
        node: {
          runtimeBinaryBytes: nodeBinBytes,
          scriptBytes: rtensorScriptBytes,
          coldStartupMs: summarize(tNodeCold.map(x => x.ms)),
          coldPeakRssKib: summarize(tNodeCold.map(x => x.rssKib)),
          computeMs: summarize(tNode.map(x => x.ms)),
          computePeakRssKib: summarize(tNode.map(x => x.rssKib)),
        },
        ratios: {
          coldStartupSpeedupNativeOverNode: Number((median(tNodeCold.map(x => x.ms)) / median(tNativeCold.map(x => x.ms))).toFixed(3)),
          computeSpeedupNativeOverNode: Number((median(tNode.map(x => x.ms)) / median(tNative.map(x => x.ms))).toFixed(3)),
          rssReductionNodeOverNative: Number((median(tNode.map(x => x.rssKib)) / median(tNative.map(x => x.rssKib))).toFixed(3)),
          binaryRatioNodeOverNative: Number((nodeBinBytes / rtensorBinBytes).toFixed(1)),
        },
      },
    };

    fs.writeFileSync(opts.out, JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({
      out: path.relative(REPO_ROOT, opts.out),
      trials: opts.trials,
      rmcp_startup_ms: [report.rmcp_daemon.native.startupMs.p50, report.rmcp_daemon.node.startupMs.p50],
      rmcp_p50_ms: [report.rmcp_daemon.native.reqP50Ms.p50, report.rmcp_daemon.node.reqP50Ms.p50],
      rmcp_p99_ms: [report.rmcp_daemon.native.reqP99Ms.p50, report.rmcp_daemon.node.reqP99Ms.p50],
      rmcp_rss_kib: [report.rmcp_daemon.native.peakRssKib.p50, report.rmcp_daemon.node.peakRssKib.p50],
      rmcp_bin_bytes: rmcpBinBytes,
      rtensor_cold_ms: [report.rtensor_cli.native.coldStartupMs.p50, report.rtensor_cli.node.coldStartupMs.p50],
      rtensor_compute_ms: [report.rtensor_cli.native.computeMs.p50, report.rtensor_cli.node.computeMs.p50],
      rtensor_rss_kib: [report.rtensor_cli.native.computePeakRssKib.p50, report.rtensor_cli.node.computePeakRssKib.p50],
      rtensor_bin_bytes: rtensorBinBytes,
      rtensor_sha256: tensorSha,
      wal_sha256: report.rmcp_daemon.walSha256,
    }, null, 2));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
