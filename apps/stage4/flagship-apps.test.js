'use strict';

// End-to-end verification suite for Runelle Stage-4 Flagship Applications:
//   - apps/stage4/rmcp_daemon.runelle (HTTP/1.1 + MCP JSON-RPC 2.0 + SSE + RKV1 WAL + pthread worker pool)
//   - apps/stage4/rtensor_cli.runelle (Standard syntax checked Q16.16 tensor CLI + --emit-gpu-kernel)
//   - apps/stage4/rtensor_spell.runelle (Spell syntax counterpart; byte-identical output digests)
//   - apps/stage4/results-flagship-bench.json (7-trial paired benchmark artifact)
//   - docs/AGENT_SYSTEMS_BLUEPRINT.md (standalone architecture blueprint)

const test = require('node:test');
const assert = require('node:assert/strict');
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

const EFFECT_CHECK = path.join(REPO_ROOT, 'tools', 'verify', 'effect-check.js');
const RMCP_SRC = path.join(APPS_DIR, 'rmcp_daemon.runelle');
const RTENSOR_SRC = path.join(APPS_DIR, 'rtensor_cli.runelle');
const RTENSOR_SPELL_SRC = path.join(APPS_DIR, 'rtensor_spell.runelle');
const PTX_SRC = path.join(STAGE4_DIR, 'runellec-ptx.runelle');
const BENCH_JSON = path.join(APPS_DIR, 'results-flagship-bench.json');
const BLUEPRINT_MD = path.join(REPO_ROOT, 'docs', 'AGENT_SYSTEMS_BLUEPRINT.md');

const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const SKIP = process.platform !== 'linux' || process.arch !== 'x64';

const sha256Hex = buf => createHash('sha256').update(buf).digest('hex');

function mustBounded(exe, input, cwd, env) {
  const r = spawnSync('/usr/bin/setpriv', [
    '--no-new-privs', '/usr/bin/prlimit', '--cpu=10', '--', exe,
  ], { cwd, env, input, maxBuffer: 32 << 20, timeout: 20000 });
  if (r.error) throw r.error;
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

function httpReq(port, method, urlPath, body = null, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const data = body !== null ? Buffer.from(body, 'utf8') : null;
    const headers = { ...extraHeaders };
    if (data !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = data.length;
    }
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: urlPath,
      method,
      agent: false,
      headers,
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    if (data !== null) req.write(data);
    req.end();
  });
}

async function startDaemon(exe, args) {
  const child = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', d => { stderr += d.toString('utf8'); });
  const banner = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Daemon startup timeout; stderr=${stderr}`));
    }, 10000);
    child.stdout.on('data', d => {
      out += d.toString('utf8');
      if (out.includes('\n')) {
        clearTimeout(timer);
        resolve(out.trim());
      }
    });
    child.on('error', err => { clearTimeout(timer); reject(err); });
    child.on('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Daemon exited early (${code}): ${stderr}`));
    });
  });
  const m = banner.match(/port=(\d+)/);
  assert(m, `unexpected READY banner: ${banner}`);
  return { child, port: Number(m[1]), banner };
}

async function stopDaemon(child) {
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise(resolve => child.on('exit', resolve));
}

function workerMixStepJs(state, idx) {
  let x = (state ^ idx) & 0x7fffffff;
  x = (x ^ ((x << 13) | 0)) & 0x7fffffff;
  x = (x ^ (x >>> 17)) & 0x7fffffff;
  x = (x ^ ((x << 5) | 0)) & 0x7fffffff;
  return x;
}

function expectedWorkerChecksum(seedIn, roundsIn, workers) {
  const rounds = Math.max(1, Math.min(500000, roundsIn));
  const effPer = Math.max(1, Math.trunc(rounds / workers));
  let combined = 0;
  for (let t = 0; t < workers; t++) {
    let acc = (seedIn ^ (t * 1009 + 17)) & 0x7fffffff;
    if (acc === 0) acc = 324508639;
    for (let i = 1; i <= effPer; i++) acc = workerMixStepJs(acc, i);
    combined = workerMixStepJs(combined ^ acc, t + 1);
  }
  return combined;
}

function bootstrapAndBuild(tmp, cleanEnv, poisonEnv) {
  const rc3Dir = path.join(tmp, 'rc3-seed');
  fs.mkdirSync(rc3Dir);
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

  const rt4Obj = path.join(tmp, 'runtime-stage4.o');
  const rtAgentObj = path.join(tmp, 'runtime-stage4-agent-portable.o');
  const rtConcObj = path.join(tmp, 'runtime-stage4-concurrency.o');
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

  const s4Dir = path.join(tmp, 's4');
  execFileSync('/bin/sh', [
    path.join(STAGE4_DIR, 'stage4-build.sh'), 'bootstrap',
    '--runellec3', path.join(rc3Dir, 'rc3'),
    '--entry-obj', path.join(rc3Dir, 'entry.o'),
    '--runtime-obj', rt4Obj,
    '--out-dir', s4Dir,
  ], { env: poisonEnv, timeout: 30000 });

  const optSrc = fs.readFileSync(path.join(STAGE4_DIR, 'runellec4-opt.runelle'));
  let prev = path.join(s4Dir, 'rc4_3');
  const objs = {};
  for (const st of [1, 2, 3]) {
    const oBuf = mustBounded(prev, optSrc, s4Dir, poisonEnv);
    const oPath = path.join(s4Dir, `rc4opt_${st}.o`);
    const ePath = path.join(s4Dir, `rc4opt_${st}`);
    fs.writeFileSync(oPath, oBuf);
    execFileSync('cc', [rt4Obj, oPath, '-Wl,-z,noexecstack', '-o', ePath], { env: poisonEnv, timeout: 15000 });
    objs[st] = oBuf;
    prev = ePath;
  }
  assert(objs[2].equals(objs[3]), 'rc4opt_2.o !== rc4opt_3.o');
  const rc4optExe = path.join(s4Dir, 'rc4opt_3');

  const compileWith = (name, srcPath, libs, extraObjs) => {
    let combined = '';
    for (const l of libs) {
      combined += fs.readFileSync(path.join(STDLIB_S4_DIR, `${l}.runelle`), 'utf8') + '\n';
    }
    combined += fs.readFileSync(srcPath, 'utf8') + '\n';
    const objPath = path.join(tmp, `${name}.o`);
    const exePath = path.join(tmp, name);
    fs.writeFileSync(objPath, mustBounded(rc4optExe, combined, tmp, poisonEnv));
    execFileSync('cc', [rt4Obj, ...extraObjs, objPath, '-Wl,-z,noexecstack', '-o', exePath], {
      env: poisonEnv,
      timeout: 15000,
    });
    return exePath;
  };

  return {
    rmcpExe: compileWith(
      'rmcp_daemon',
      RMCP_SRC,
      ['mem', 'vec', 'str', 'hashmap', 'buf', 'hash', 'io', 'net', 'json_dom', 'mcp', 'sync', 'thread'],
      [rtAgentObj, rtConcObj]
    ),
    rtensorExe: compileWith('rtensor_cli', RTENSOR_SRC, ['mem', 'vec', 'str', 'buf', 'hash', 'io'], []),
    rtensorSpellExe: compileWith('rtensor_spell', RTENSOR_SPELL_SRC, ['mem', 'vec', 'str', 'buf', 'hash', 'io'], []),
    ptxExe: compileWith('runellec-ptx', PTX_SRC, [], []),
  };
}

test.describe('Runelle Stage-4 Flagship Applications (rmcp_daemon, rtensor_cli, rtensor_spell)', { skip: SKIP }, () => {
  let tmp;
  let cleanEnv;
  let poisonEnv;
  let bins;

  test.before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-flagship-test-'));
    const poisonDir = path.join(tmp, 'poison');
    fs.mkdirSync(poisonDir);
    for (const tool of ['node', 'rustc', 'as']) {
      fs.writeFileSync(
        path.join(poisonDir, tool),
        `#!/bin/sh\necho "FORBIDDEN_TOOL:${tool}" >&2\nexit 99\n`,
        { mode: 0o755 }
      );
    }
    cleanEnv = { ...CLEAN_ENV, TMPDIR: tmp };
    poisonEnv = { PATH: `${poisonDir}:/usr/bin:/bin`, LC_ALL: 'C', TMPDIR: tmp };
    bins = bootstrapAndBuild(tmp, cleanEnv, poisonEnv);
  });

  test.after(() => {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('1. ELF64 hygiene (NEEDED: [libc.so.6] only, GNU_STACK RW) on all native binaries', () => {
    assertCleanElfExe(bins.rmcpExe, cleanEnv);
    assertCleanElfExe(bins.rtensorExe, cleanEnv);
    assertCleanElfExe(bins.rtensorSpellExe, cleanEnv);
    assertCleanElfExe(bins.ptxExe, cleanEnv);
  });

  test('2. effect-check.js passes with 0 violations on all 3 .runelle flagship files', () => {
    const rmcpLibs = ['mem', 'vec', 'str', 'hashmap', 'buf', 'hash', 'io', 'net', 'json_dom', 'mcp', 'sync', 'thread']
      .flatMap(l => ['--lib', path.join(STDLIB_S4_DIR, `${l}.runelle`)]);
    const r1 = execFileSync(process.execPath, [EFFECT_CHECK, '--json', ...rmcpLibs, RMCP_SRC], { encoding: 'utf8' });
    const j1 = JSON.parse(r1);
    assert.equal(j1.ok, true);
    assert.equal(j1.summary.violationsCount, 0);
    assert.equal(j1.summary.parseErrorsCount, 0);

    const rtLibs = ['mem', 'vec', 'str', 'buf', 'hash', 'io']
      .flatMap(l => ['--lib', path.join(STDLIB_S4_DIR, `${l}.runelle`)]);
    const r2 = execFileSync(process.execPath, [EFFECT_CHECK, '--json', ...rtLibs, RTENSOR_SRC, RTENSOR_SPELL_SRC], { encoding: 'utf8' });
    const j2 = JSON.parse(r2);
    assert.equal(j2.ok, true);
    assert.equal(j2.summary.violationsCount, 0);
    assert.equal(j2.summary.parseErrorsCount, 0);

    // Also verify standalone invocation (without --lib) succeeds cleanly on each file.
    for (const f of [RMCP_SRC, RTENSOR_SRC, RTENSOR_SPELL_SRC]) {
      const rs = execFileSync(process.execPath, [EFFECT_CHECK, '--json', f], { encoding: 'utf8' });
      const js = JSON.parse(rs);
      assert.equal(js.ok, true, `standalone effect-check failed on ${f}`);
      assert.equal(js.summary.violationsCount, 0);
    }
  });

  test('3. rmcp_daemon: live HTTP/1.1 + MCP JSON-RPC + SSE + worker pool + WAL restart recovery & corruption fail-closed', async () => {
    const walPath = path.join(tmp, 'daemon.wal');
    const d1 = await startDaemon(bins.rmcpExe, ['--port', '0', '--wal', walPath, '--workers', '4']);
    try {
      const health = await httpReq(d1.port, 'GET', '/health');
      assert.equal(health.status, 200);
      const hJson = JSON.parse(health.body);
      assert.equal(hJson.status, 'ok');
      assert.equal(hJson.workers, 4);
      assert.equal(hJson.port, d1.port);
      assert.equal(hJson.keys, 0);
      assert.equal(hJson.wal_records, 0);
      assert.equal(hJson.vsys, 0);

      // MCP initialize + notifications/initialized
      const init = await httpReq(d1.port, 'POST', '/mcp', JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'initialize', params: {},
      }));
      assert.equal(init.status, 200);
      assert.equal(JSON.parse(init.body).result.protocolVersion, '2024-11-05');

      const notif = await httpReq(d1.port, 'POST', '/mcp', JSON.stringify({
        jsonrpc: '2.0', method: 'notifications/initialized',
      }));
      assert.equal(notif.status, 202);

      // tools/list returns all 5 tools
      const list = await httpReq(d1.port, 'POST', '/mcp', JSON.stringify({
        jsonrpc: '2.0', id: 2, method: 'tools/list',
      }));
      assert.equal(list.status, 200);
      const toolNames = JSON.parse(list.body).result.tools.map(t => t.name).sort();
      assert.deepEqual(toolNames, ['grep_text', 'kv_get', 'kv_set', 'sha256', 'worker_checksum']);

      // kv_set x2 + overwrite + kv_get
      const set1 = JSON.parse((await httpReq(d1.port, 'POST', '/mcp', JSON.stringify({
        jsonrpc: '2.0', id: 3, method: 'tools/call',
        params: { name: 'kv_set', arguments: { key: 'agent.mode', value: 'deterministic' } },
      }))).body);
      assert.equal(set1.result.isError, false);
      const set1Payload = JSON.parse(set1.result.content[0].text);
      assert.equal(set1Payload.wal_records, 1);

      await httpReq(d1.port, 'POST', '/mcp', JSON.stringify({
        jsonrpc: '2.0', id: 4, method: 'tools/call',
        params: { name: 'kv_set', arguments: { key: 'agent.turn', value: '1' } },
      }));
      await httpReq(d1.port, 'POST', '/mcp', JSON.stringify({
        jsonrpc: '2.0', id: 5, method: 'tools/call',
        params: { name: 'kv_set', arguments: { key: 'agent.turn', value: '2' } },
      }));

      const getMiss = JSON.parse(JSON.parse((await httpReq(d1.port, 'POST', '/mcp', JSON.stringify({
        jsonrpc: '2.0', id: 6, method: 'tools/call',
        params: { name: 'kv_get', arguments: { key: 'missing' } },
      }))).body).result.content[0].text);
      assert.equal(getMiss.found, false);

      // sha256 tool matches OpenSSL FIPS 180-4
      const shaText = 'runelle flagship mcp daemon';
      const shaResp = JSON.parse(JSON.parse((await httpReq(d1.port, 'POST', '/mcp', JSON.stringify({
        jsonrpc: '2.0', id: 7, method: 'tools/call',
        params: { name: 'sha256', arguments: { text: shaText } },
      }))).body).result.content[0].text);
      assert.equal(shaResp.sha256, sha256Hex(shaText));
      assert.equal(shaResp.bytes, Buffer.byteLength(shaText));

      // grep_text tool
      const grepResp = JSON.parse(JSON.parse((await httpReq(d1.port, 'POST', '/mcp', JSON.stringify({
        jsonrpc: '2.0', id: 8, method: 'tools/call',
        params: { name: 'grep_text', arguments: { text: 'ok 1\nERR_TIMEOUT a\nok 2\nERR_TIMEOUT b\n', pattern: 'ERR_TIMEOUT' } },
      }))).body).result.content[0].text);
      assert.equal(grepResp.matches, 2);
      assert.deepEqual(grepResp.lines, ['ERR_TIMEOUT a', 'ERR_TIMEOUT b']);

      // worker_checksum executes on native OS pthread pool
      const wkResp = JSON.parse(JSON.parse((await httpReq(d1.port, 'POST', '/mcp', JSON.stringify({
        jsonrpc: '2.0', id: 9, method: 'tools/call',
        params: { name: 'worker_checksum', arguments: { seed: 42, rounds: 16000 } },
      }))).body).result.content[0].text);
      assert.equal(wkResp.checksum, expectedWorkerChecksum(42, 16000, 4));
      assert.equal(wkResp.tasks, 4);
      assert.equal(wkResp.workers, 4);
      assert.equal(wkResp.total_worker_jobs, 4);

      // JSON-RPC error cases & 404
      const badTool = JSON.parse((await httpReq(d1.port, 'POST', '/mcp', JSON.stringify({
        jsonrpc: '2.0', id: 10, method: 'tools/call',
        params: { name: 'nope', arguments: {} },
      }))).body);
      assert.equal(badTool.error.code, -32602);

      const badMethod = JSON.parse((await httpReq(d1.port, 'POST', '/mcp', JSON.stringify({
        jsonrpc: '2.0', id: 11, method: 'unknown/method',
      }))).body);
      assert.equal(badMethod.error.code, -32601);

      const badJson = JSON.parse((await httpReq(d1.port, 'POST', '/mcp', '{broken')).body);
      assert.equal(badJson.error.code, -32700);

      const nf = await httpReq(d1.port, 'GET', '/does-not-exist');
      assert.equal(nf.status, 404);

      // SSE stream (both query param and Last-Event-ID header)
      const sse = await httpReq(d1.port, 'GET', '/events?since=1');
      assert.equal(sse.status, 200);
      assert.match(sse.headers['content-type'], /text\/event-stream/);
      assert.match(sse.body, /event: kv_set/);
      assert.match(sse.body, /event: sha256/);
      assert.match(sse.body, /event: grep_text/);
      assert.match(sse.body, /event: worker_checksum/);
      assert.match(sse.body, /: eof\n\n$/);

      const sseHeader = await httpReq(d1.port, 'GET', '/events', null, { 'Last-Event-ID': '6' });
      assert.equal(sseHeader.status, 200);
      assert.doesNotMatch(sseHeader.body, /event: kv_set/);
      assert.match(sseHeader.body, /event: worker_checksum/);

      // Metrics check
      const metrics = JSON.parse((await httpReq(d1.port, 'GET', '/metrics')).body);
      assert.equal(metrics.kv_keys, 2);
      assert.equal(metrics.wal_records, 3);
      assert.equal(metrics.worker_jobs, 4);
      assert.equal(metrics.sse_requests, 2);
    } finally {
      await stopDaemon(d1.child);
    }

    // Restart recovery: new daemon replays WAL and recovers overwritten latest value.
    const d2 = await startDaemon(bins.rmcpExe, ['--port', '0', '--wal', walPath, '--workers', '2']);
    try {
      const h2 = JSON.parse((await httpReq(d2.port, 'GET', '/health')).body);
      assert.equal(h2.keys, 2);
      assert.equal(h2.wal_records, 3);

      const gMode = JSON.parse(JSON.parse((await httpReq(d2.port, 'POST', '/mcp', JSON.stringify({
        jsonrpc: '2.0', id: 20, method: 'tools/call',
        params: { name: 'kv_get', arguments: { key: 'agent.mode' } },
      }))).body).result.content[0].text);
      assert.deepEqual(gMode, { found: true, key: 'agent.mode', value: 'deterministic' });

      const gTurn = JSON.parse(JSON.parse((await httpReq(d2.port, 'POST', '/mcp', JSON.stringify({
        jsonrpc: '2.0', id: 21, method: 'tools/call',
        params: { name: 'kv_get', arguments: { key: 'agent.turn' } },
      }))).body).result.content[0].text);
      assert.deepEqual(gTurn, { found: true, key: 'agent.turn', value: '2' });
    } finally {
      await stopDaemon(d2.child);
    }

    // 1-byte WAL corruption must fail closed with exit code 2.
    const corruptWal = path.join(tmp, 'corrupt.wal');
    const walData = Buffer.from(fs.readFileSync(walPath));
    walData[Math.floor(walData.length / 2)] ^= 0x01;
    fs.writeFileSync(corruptWal, walData);
    const cr = spawnSync(bins.rmcpExe, ['--port', '0', '--wal', corruptWal], {
      encoding: 'utf8',
      timeout: 10000,
    });
    assert.equal(cr.status, 2, `expected exit 2 on corrupt WAL, got ${cr.status}: ${cr.stderr}`);
    assert.match(cr.stderr, /WAL/);
  });

  test('4. rtensor_cli === rtensor_spell bit-exact digests across configs + --emit-gpu-kernel compiles via runellec-ptx', () => {
    const configs = [
      ['--demo'],
      ['--dim', '8', '--layers', '2', '--seed', '7', '--iters', '3'],
      ['--dim', '24', '--layers', '4', '--seed', '99', '--iters', '2'],
    ];
    for (const args of configs) {
      const stdOut = execFileSync(bins.rtensorExe, args, { encoding: 'utf8', timeout: 10000 });
      const splOut = execFileSync(bins.rtensorSpellExe, args, { encoding: 'utf8', timeout: 10000 });
      assert.equal(stdOut, splOut, `Standard vs Spell mismatch for ${args.join(' ')}`);
      const j = JSON.parse(stdOut);
      assert.equal(j.schema, 'rtensor-v1');
      assert.match(j.output_sha256, /^[0-9a-f]{64}$/);
      assert.match(j.rmsnorm_fnv, /^[0-9a-f]{8}$/);
      assert.match(j.softmax_fnv, /^[0-9a-f]{8}$/);
      assert.match(j.q8_matvec_fnv, /^[0-9a-f]{8}$/);
      assert.match(j.forward_fnv, /^[0-9a-f]{8}$/);
      // Softmax probability mass in Q16.16 must equal 1.0 +/- small rounding tolerance.
      assert(Math.abs(j.softmax_sum_q16 - 65536) <= 16, `bad softmax sum: ${j.softmax_sum_q16}`);
    }

    // --emit-gpu-kernel parity and real native runellec-ptx compilation.
    const gpuStd = execFileSync(bins.rtensorExe, ['--emit-gpu-kernel'], { encoding: 'utf8', timeout: 10000 });
    const gpuSpl = execFileSync(bins.rtensorSpellExe, ['--emit-gpu-kernel'], { encoding: 'utf8', timeout: 10000 });
    assert.equal(gpuStd, gpuSpl);
    assert.match(gpuStd, /kernel fn matmul_f32/);

    const ptx = execFileSync(bins.ptxExe, ['--arch', 'sm_120', '-'], {
      input: gpuStd,
      encoding: 'utf8',
      timeout: 10000,
    });
    assert.match(ptx, /\.version 8\.0/);
    assert.match(ptx, /\.target sm_120/);
    assert.match(ptx, /\.visible \.entry runelle_add_i32/);
    assert.match(ptx, /\.visible \.entry runelle_row_sum_i32/);
    assert.match(ptx, /\.visible \.entry runelle_matmul_f32/);
    assert.match(ptx, /mul\.rn\.f32/);
    assert.match(ptx, /add\.rn\.f32/);
    assert.doesNotMatch(ptx, /\bfma\b|\.ftz/);
  });

  test('5. Benchmark dataset & blueprint integrity (7 trials, parity, confidentiality, no hardcoded paths)', () => {
    const bench = JSON.parse(fs.readFileSync(BENCH_JSON, 'utf8'));
    assert.equal(bench.trials, 7);
    assert.equal(bench.rmcp_daemon.parityVerifiedTrials, 7);
    assert.equal(bench.rtensor_cli.parityVerifiedTrials, 7);
    assert.equal(bench.rmcp_daemon.native.startupMs.samples.length, 7);
    assert.equal(bench.rmcp_daemon.node.startupMs.samples.length, 7);
    assert.equal(bench.rtensor_cli.native.computeMs.samples.length, 7);
    assert.equal(bench.rtensor_cli.node.computeMs.samples.length, 7);
    assert(bench.rmcp_daemon.native.binaryBytes < 262144);
    assert(bench.rtensor_cli.native.binaryBytes < 65536);

    // Check confidentiality & path hygiene across all deliverable files.
    const forbidden = new RegExp(['blo' + 'od', 'anomal' + 'yco', 'jkin' + 'drix', 'rat' + 'tle'].join('|'), 'i');
    const badPath = new RegExp('/home/[a-z0-9_-]+/|' + 'runelle-' + 'worktrees/', 'i');
    for (const filePath of [
      RMCP_SRC, RTENSOR_SRC, RTENSOR_SPELL_SRC,
      path.join(APPS_DIR, 'bench-flagship.js'),
      BENCH_JSON,
      BLUEPRINT_MD,
      __filename,
    ]) {
      const txt = fs.readFileSync(filePath, 'utf8');
      assert.doesNotMatch(txt, forbidden, `forbidden external token in ${filePath}`);
      assert.doesNotMatch(txt, badPath, `hardcoded local path in ${filePath}`);
    }
  });
});
