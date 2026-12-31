'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile, execFileSync, spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

const REPO_ROOT = path.resolve(__dirname, '..');
const BOOT_DIR = path.join(REPO_ROOT, 'bootstrap');
const X64_DIR = path.join(BOOT_DIR, 'linux', 'x64');
const STAGE4_DIR = path.join(X64_DIR, 'stage4');
const STDLIB_DIR = path.join(REPO_ROOT, 'stdlib');
const STDLIB_S4_DIR = path.join(STDLIB_DIR, 'stage4');

const RC4_SRC_PATH = path.join(STAGE4_DIR, 'runellec4.runelle');
const RC4OPT_SRC_PATH = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const RT4_SRC_PATH = path.join(STAGE4_DIR, 'runtime-stage4.c');
const RT4_EV_SRC_PATH = path.join(STAGE4_DIR, 'runtime-stage4-eventloop.c');
const LSP_SRC_PATH = path.join(STAGE4_DIR, 'runelle-lsp.runelle');
const REG_SRC_PATH = path.join(STAGE4_DIR, 'runelle-registry.runelle');
const REG_CLI_JS = path.join(REPO_ROOT, 'tools', 'registry', 'registry-cli.js');
const { createBundle, sha256Hex } = require(path.join(REPO_ROOT, 'tools', 'registry', 'registry-server.js'));

const VSCODE_PKG_PATH = path.join(REPO_ROOT, 'editors', 'vscode', 'package.json');
const VSCODE_EXT_PATH = path.join(REPO_ROOT, 'editors', 'vscode', 'extension.js');
const DOC_PATH = path.join(REPO_ROOT, 'docs', 'ZERO_NODE_TOOLCHAIN.md');

const LSP_LIBS = ['mem', 'vec', 'str', 'hashmap', 'io', 'buf', 'path', 'json_dom'];
const REG_LIBS = ['vec', 'str', 'hashmap', 'io', 'buf', 'hash', 'event_loop', 'json_dom'];

const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const SKIP = process.platform !== 'linux' || process.arch !== 'x64';

function runBounded(exe, args = [], opts = {}) {
  const { input, cwd, env = CLEAN_ENV, timeout = 30000 } = opts;
  const r = spawnSync('/usr/bin/setpriv', [
    '--no-new-privs', '/usr/bin/prlimit', '--cpu=15', '--', exe, ...args,
  ], { cwd, env, input, maxBuffer: 32 << 20, timeout });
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

function bootstrapRc4Opt(rootDir, cleanEnv, poisonEnv) {
  const dir = path.join(rootDir, 'boot');
  fs.mkdirSync(dir, { recursive: true });
  const entrySrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'entry.S'), 'utf8')
    .replace(/^\.endmacro$/gm, '.endm');
  fs.writeFileSync(path.join(dir, 'entry.S'), entrySrc);
  fs.copyFileSync(path.join(BOOT_DIR, 'darwin', 'runtime.c'), path.join(dir, 'runtime.c'));

  const entryObj = path.join(dir, 'entry.o');
  const runtimeObj = path.join(dir, 'runtime.o');
  const rt4Obj = path.join(dir, 'runtime-stage4.o');
  const rt4EvObj = path.join(dir, 'runtime-stage4-eventloop.o');

  execFileSync('cc', [
    '-c', 'entry.S', '-D__exit=_exit',
    ...['start', 'read', 'write', 'get', 'put', 'abort'].map(s => `-D_runelle_${s}=runelle_${s}`),
    '-o', entryObj,
  ], { cwd: dir, env: cleanEnv, timeout: 15000 });
  execFileSync('cc', ['-O2', '-c', 'runtime.c', '-o', runtimeObj], { cwd: dir, env: cleanEnv, timeout: 15000 });
  execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT4_SRC_PATH, '-o', rt4Obj], { cwd: dir, env: cleanEnv, timeout: 15000 });
  execFileSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT4_EV_SRC_PATH, '-o', rt4EvObj], { cwd: dir, env: cleanEnv, timeout: 15000 });

  const histSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'compiler-f8228236.runelle'));
  const snapSrc = fs.readFileSync(path.join(BOOT_DIR, 'compiler.runelle'));
  const rc3Src = fs.readFileSync(path.join(X64_DIR, 'runellec.runelle'));
  fs.copyFileSync(path.join(BOOT_DIR, 'seed.js'), path.join(dir, 'seed.js'));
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

  // Stage-4 & optimizing compiler strictly under poisonEnv (zero Node/Rust/GNU-as)
  const rc4Src = fs.readFileSync(RC4_SRC_PATH);
  fs.writeFileSync(path.join(dir, 'rc4_1.o'), mustBounded(path.join(dir, 'rc3'), rc4Src, dir, poisonEnv));
  execFileSync('cc', [rt4Obj, entryObj, 'rc4_1.o', '-Wl,-z,noexecstack', '-o', 'rc4_1'], { cwd: dir, env: poisonEnv, timeout: 15000 });
  fs.writeFileSync(path.join(dir, 'rc4_2.o'), mustBounded(path.join(dir, 'rc4_1'), rc4Src, dir, poisonEnv));
  execFileSync('cc', [rt4Obj, 'rc4_2.o', '-Wl,-z,noexecstack', '-o', 'rc4_2'], { cwd: dir, env: poisonEnv, timeout: 15000 });
  fs.writeFileSync(path.join(dir, 'rc4_3.o'), mustBounded(path.join(dir, 'rc4_2'), rc4Src, dir, poisonEnv));
  execFileSync('cc', [rt4Obj, 'rc4_3.o', '-Wl,-z,noexecstack', '-o', 'rc4_3'], { cwd: dir, env: poisonEnv, timeout: 15000 });

  const optSrc = fs.readFileSync(RC4OPT_SRC_PATH);
  fs.writeFileSync(path.join(dir, 'rc4opt_1.o'), mustBounded(path.join(dir, 'rc4_3'), optSrc, dir, poisonEnv));
  execFileSync('cc', [rt4Obj, 'rc4opt_1.o', '-Wl,-z,noexecstack', '-o', 'rc4opt_1'], { cwd: dir, env: poisonEnv, timeout: 15000 });
  fs.writeFileSync(path.join(dir, 'rc4opt_2.o'), mustBounded(path.join(dir, 'rc4opt_1'), optSrc, dir, poisonEnv));
  execFileSync('cc', [rt4Obj, 'rc4opt_2.o', '-Wl,-z,noexecstack', '-o', 'rc4opt_2'], { cwd: dir, env: poisonEnv, timeout: 15000 });
  fs.writeFileSync(path.join(dir, 'rc4opt_3.o'), mustBounded(path.join(dir, 'rc4opt_2'), optSrc, dir, poisonEnv));
  execFileSync('cc', [rt4Obj, 'rc4opt_3.o', '-Wl,-z,noexecstack', '-o', 'rc4opt_3'], { cwd: dir, env: poisonEnv, timeout: 15000 });
  assert.ok(fs.readFileSync(path.join(dir, 'rc4opt_2.o')).equals(fs.readFileSync(path.join(dir, 'rc4opt_3.o'))));

  return { rc4optExe: path.join(dir, 'rc4opt_3'), rt4Obj, rt4EvObj };
}

function concatLibs(libs, entryBuf) {
  const parts = libs.map(name => fs.readFileSync(path.join(STDLIB_S4_DIR, `${name}.runelle`)));
  parts.push(entryBuf);
  const out = [];
  for (const p of parts) {
    out.push(p, Buffer.from('\n'));
  }
  return Buffer.concat(out);
}

function compileNative(rc4optExe, libs, entryBuf, objs, outExe, tmp, poisonEnv) {
  const combined = concatLibs(libs, entryBuf);
  const objPath = `${outExe}.o`;
  const objBytes = mustBounded(rc4optExe, combined, tmp, poisonEnv);
  fs.writeFileSync(objPath, objBytes);
  execFileSync('cc', [...objs, objPath, '-Wl,-z,noexecstack', '-o', outExe], {
    cwd: tmp, env: poisonEnv, timeout: 15000,
  });
  return outExe;
}

function runCli(args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [REG_CLI_JS, ...args], { encoding: 'utf8', timeout: 20000, ...opts }, (err, stdout, stderr) => {
      if (err && typeof err.code !== 'number') return reject(err);
      resolve({ status: err ? err.code : 0, stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

function rawHttp(port, method, rawPath, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { ...headers };
    if (body !== null && reqHeaders['Content-Length'] === undefined) {
      reqHeaders['Content-Length'] = Buffer.byteLength(body);
    }
    const req = http.request({ host: '127.0.0.1', port, method, path: rawPath, headers: reqHeaders }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({
        statusCode: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks),
      }));
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

function createLspClient(exe, args, env) {
  const proc = spawn(exe, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', d => { stderr += d.toString('utf8'); });
  let buf = Buffer.alloc(0);
  const waiters = [];
  const queue = [];
  proc.stdout.on('data', chunk => {
    buf = Buffer.concat([buf, chunk]);
    while (true) {
      const hdrEnd = buf.indexOf('\r\n\r\n');
      if (hdrEnd < 0) break;
      const hdr = buf.subarray(0, hdrEnd).toString('utf8');
      const m = /content-length:\s*(\d+)/i.exec(hdr);
      if (!m) throw new Error(`Invalid LSP header: ${hdr}`);
      const len = Number(m[1]);
      if (buf.length < hdrEnd + 4 + len) break;
      const body = buf.subarray(hdrEnd + 4, hdrEnd + 4 + len).toString('utf8');
      buf = buf.subarray(hdrEnd + 4 + len);
      const parsed = JSON.parse(body);
      if (waiters.length > 0) waiters.shift()(parsed);
      else queue.push(parsed);
    }
  });
  const nextMsg = () => {
    if (queue.length > 0) return Promise.resolve(queue.shift());
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`LSP timeout; stderr=${stderr}`)), 5000);
      waiters.push(msg => { clearTimeout(t); resolve(msg); });
    });
  };
  const send = obj => {
    const body = Buffer.from(JSON.stringify(obj), 'utf8');
    proc.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    proc.stdin.write(body);
  };
  const request = async (id, method, params) => {
    const t0 = performance.now();
    send({ jsonrpc: '2.0', id, method, params });
    while (true) {
      const m = await nextMsg();
      if (m.id === id) return { msg: m, ms: performance.now() - t0 };
    }
  };
  const waitDiagnostics = async uri => {
    const t0 = performance.now();
    while (true) {
      const m = await nextMsg();
      if (m.method === 'textDocument/publishDiagnostics' && m.params?.uri === uri) {
        return { diagnostics: m.params.diagnostics, ms: performance.now() - t0 };
      }
    }
  };
  const waitExit = () => new Promise(resolve => proc.on('exit', code => resolve({ code, stderr })));
  return { proc, send, request, waitDiagnostics, waitExit };
}

function writeSamplePkg(dir, name, version, libBody) {
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'runelle.pkg'), `name = ${name}\nversion = ${version}\nlib src/lib.runelle\n`);
  fs.writeFileSync(path.join(dir, 'src', 'lib.runelle'), libBody);
}

async function startNativeRegistry(binPath, dataDir, extraArgs = []) {
  const proc = spawn(binPath, ['--data', dataDir, '--port', '0', ...extraArgs], {
    env: CLEAN_ENV,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  proc.stderr.on('data', d => { stderr += d.toString('utf8'); });
  const port = await new Promise((resolve, reject) => {
    let out = '';
    const t = setTimeout(() => {
      proc.kill('SIGKILL');
      reject(new Error(`Registry failed to listen; stdout=${out} stderr=${stderr}`));
    }, 5000);
    proc.stdout.on('data', d => {
      out += d.toString('utf8');
      const m = /LISTENING http:\/\/[^:]+:(\d+)/.exec(out);
      if (m) {
        clearTimeout(t);
        resolve(Number(m[1]));
      }
    });
    proc.on('exit', code => {
      clearTimeout(t);
      reject(new Error(`Registry exited early (${code}); stderr=${stderr}`));
    });
  });
  const stop = async () => {
    if (proc.exitCode === null) {
      proc.kill('SIGTERM');
      await new Promise(resolve => proc.on('exit', resolve));
    }
  };
  return { port, url: `http://127.0.0.1:${port}`, stop };
}

test('zero-Node toolchain guardrails and VS Code nativeBinaryPath manifest', () => {
  const badRe = [
    /\/home\/[A-Za-z0-9_.-]+\//,
    new RegExp(['runelle', 'worktrees/'].join('-')),
    new RegExp(['bl', 'ood'].join(''), 'i'),
    new RegExp(['anoma', 'lyco'].join(''), 'i'),
    new RegExp(['jkin', 'drix'].join(''), 'i'),
    new RegExp(['rat', 'tle'].join(''), 'i'),
  ];
  for (const f of [LSP_SRC_PATH, REG_SRC_PATH, VSCODE_PKG_PATH, VSCODE_EXT_PATH, DOC_PATH, __filename]) {
    assert.equal(fs.existsSync(f), true, `Missing deliverable: ${f}`);
    const content = fs.readFileSync(f, 'utf8');
    for (const re of badRe) {
      assert.equal(re.test(content), false, `${f} matched forbidden pattern ${re}`);
    }
  }
  const pkg = JSON.parse(fs.readFileSync(VSCODE_PKG_PATH, 'utf8'));
  const props = pkg.contributes.configuration.properties;
  assert.equal(props['runelle.lsp.nativeBinaryPath'].type, 'string');
  assert.equal(props['runelle.lsp.nativeBinaryPath'].default, '');
  assert.equal(props['runelle.lsp.serverPath'].default, 'tools/lsp/runelle-lsp.js');
  const ext = fs.readFileSync(VSCODE_EXT_PATH, 'utf8');
  assert.match(ext, /nativeBinaryPath/);
});

test.describe('Zero-Node native Stage-4 LSP 3.17 and Ed25519 package registry', { skip: SKIP }, () => {
  let tmp;
  let poisonEnv;
  let rc4optExe;
  let rt4Obj;
  let rt4EvObj;
  let lspBin;
  let regBin;

  test.before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-zero-node-'));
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
    poisonEnv = { PATH: `${poisonDir}:/usr/bin:/bin`, LC_ALL: 'C', TMPDIR: tmp };
    const boot = bootstrapRc4Opt(tmp, cleanEnv, poisonEnv);
    rc4optExe = boot.rc4optExe;
    rt4Obj = boot.rt4Obj;
    rt4EvObj = boot.rt4EvObj;

    lspBin = compileNative(rc4optExe, LSP_LIBS, fs.readFileSync(LSP_SRC_PATH), [rt4Obj], path.join(tmp, 'runelle-lsp'), tmp, poisonEnv);
    regBin = compileNative(rc4optExe, REG_LIBS, fs.readFileSync(REG_SRC_PATH), [rt4Obj, rt4EvObj], path.join(tmp, 'runelle-registry'), tmp, poisonEnv);
  });

  test.after(() => {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('1. Poisoned zero-Node native ELF binaries have NEEDED: [libc.so.6] only and GNU_STACK RW', () => {
    assertCleanElfExe(lspBin, CLEAN_ENV);
    assertCleanElfExe(regBin, CLEAN_ENV);
    assert.ok(fs.statSync(lspBin).size > 30000);
    assert.ok(fs.statSync(regBin).size > 30000);
  });

  test('2. Native runelle-lsp full LSP 3.17 lifecycle, dynamic stdlib, effect Quick Fix, Spell, and <25ms latency', async () => {
    const client = createLspClient(lspBin, ['--stdlib-dir', STDLIB_DIR], CLEAN_ENV);
    const init = await client.request(1, 'initialize', { rootUri: `file://${REPO_ROOT}`, capabilities: {} });
    assert.equal(init.msg.result.serverInfo.name, 'runelle-lsp-native');
    assert.equal(init.msg.result.capabilities.definitionProvider, true);
    assert.equal(init.msg.result.capabilities.documentFormattingProvider, true);
    client.send({ jsonrpc: '2.0', method: 'initialized', params: {} });

    const uri = 'file:///tmp/znt_app.runelle';
    const src = [
      'program',
      'extern fn r4_file_read(p: Int) -> Int',
      '//@pure',
      'fn bad_pure(p: Int) -> Int {',
      '  return r4_file_read(p)',
      '}',
      'fn helper(x: Int) -> Int {',
      '  return x + 1',
      '}',
      'fn caller() -> Int {',
      '  return missing_fn(1)',
      '}',
      '//@needs io',
      'fn needs_fs(p: Int) -> Int {',
      '  return bad_pure(p)',
      '}',
      'fn main() -> Int {',
      '  return helper(1)',
      '}',
    ].join('\n') + '\n';

    client.send({ jsonrpc: '2.0', method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'runelle', version: 1, text: src } } });
    const d1 = await client.waitDiagnostics(uri);
    assert.ok(d1.ms < 25, `didOpen latency ${d1.ms.toFixed(2)}ms exceeded 25ms`);
    assert.ok(d1.diagnostics.some(d => d.code === 'PureViolation' && d.data?.missingCapability === 'fs'));
    assert.ok(d1.diagnostics.some(d => d.code === 'UndefinedSymbol' && d.message.includes('missing_fn')));
    assert.ok(d1.diagnostics.some(d => d.code === 'UndeclaredCapability' && d.data?.functionName === 'needs_fs' && d.data?.missingCapability === 'fs'));

    // Quick Fix appending missing capability to //@needs
    const fsDiag = d1.diagnostics.find(d => d.code === 'UndeclaredCapability' && d.data?.functionName === 'needs_fs');
    const ca1 = await client.request(2, 'textDocument/codeAction', { textDocument: { uri }, range: fsDiag.range, context: { diagnostics: [fsDiag] } });
    assert.ok(ca1.ms < 25);
    assert.equal(ca1.msg.result[0].kind, 'quickfix');
    assert.equal(ca1.msg.result[0].edit.changes[uri][0].newText, ', fs');

    // Quick Fix replacing //@pure with //@needs fs
    const pureDiag = d1.diagnostics.find(d => d.code === 'PureViolation');
    const ca2 = await client.request(3, 'textDocument/codeAction', { textDocument: { uri }, range: pureDiag.range, context: { diagnostics: [pureDiag] } });
    assert.equal(ca2.msg.result[0].edit.changes[uri][0].newText, '//@needs fs');

    // Quick Fix inserting //@needs fs when no pragma exists
    const unUri = 'file:///tmp/znt_unannotated.runelle';
    const unSrc = 'program\nextern fn r4_mkdir(p: Int) -> Int\nfn mk(p: Int) -> Int {\n  return r4_mkdir(p)\n}\n';
    client.send({ jsonrpc: '2.0', method: 'textDocument/didOpen', params: { textDocument: { uri: unUri, languageId: 'runelle', version: 1, text: unSrc } } });
    await client.waitDiagnostics(unUri);
    const synthDiag = { range: { start: { line: 2, character: 3 }, end: { line: 2, character: 5 } }, code: 'UndeclaredCapability', message: "Function 'mk' requires undeclared capability 'fs'", data: { functionName: 'mk', missingCapability: 'fs', declLine: 2 } };
    const ca3 = await client.request(4, 'textDocument/codeAction', { textDocument: { uri: unUri }, range: synthDiag.range, context: { diagnostics: [synthDiag] } });
    assert.equal(ca3.msg.result[0].edit.changes[unUri][0].newText, '//@needs fs\n');

    // Incremental didChange + dynamic stdlib completion
    client.send({
      jsonrpc: '2.0',
      method: 'textDocument/didChange',
      params: { textDocument: { uri, version: 2 }, contentChanges: [{ range: { start: { line: 17, character: 9 }, end: { line: 17, character: 15 } }, text: 'sha256' }] },
    });
    const d2 = await client.waitDiagnostics(uri);
    assert.ok(d2.ms < 25, `didChange latency ${d2.ms.toFixed(2)}ms exceeded 25ms`);
    const comp = await client.request(5, 'textDocument/completion', { textDocument: { uri }, position: { line: 17, character: 15 } });
    assert.ok(comp.ms < 25);
    assert.ok(comp.msg.result.items.some(i => i.label === 'sha256_hex'));

    // Hover (signature + inferred effects)
    const hov = await client.request(6, 'textDocument/hover', { textDocument: { uri }, position: { line: 14, character: 11 } });
    assert.ok(hov.ms < 25);
    assert.match(hov.msg.result.contents.value, /fn bad_pure/);
    assert.match(hov.msg.result.contents.value, /fs/);

    // Definition
    const def = await client.request(7, 'textDocument/definition', { textDocument: { uri }, position: { line: 14, character: 11 } });
    assert.ok(def.ms < 25);
    assert.equal(def.msg.result.range.start.line, 3);

    // Document symbols
    const syms = await client.request(8, 'textDocument/documentSymbol', { textDocument: { uri } });
    assert.ok(syms.ms < 25);
    assert.ok(syms.msg.result.some(s => s.name === 'bad_pure'));

    // Formatting
    const fmtUri = 'file:///tmp/znt_fmt.runelle';
    client.send({ jsonrpc: '2.0', method: 'textDocument/didOpen', params: { textDocument: { uri: fmtUri, languageId: 'runelle', version: 1, text: 'program\nfn f() -> Int {\nreturn 1\n}\n' } } });
    await client.waitDiagnostics(fmtUri);
    const fmt = await client.request(9, 'textDocument/formatting', { textDocument: { uri: fmtUri }, options: { tabSize: 2, insertSpaces: true } });
    assert.ok(fmt.ms < 25);
    assert.equal(fmt.msg.result[0].newText, 'program\nfn f() -> Int {\n  return 1\n}\n');

    // Spell dialect + unmatched delimiter + pragma completion + //@fails Quick Fix
    const spellUri = 'file:///tmp/znt_spell.runelle';
    const spellSrc = 'system\n//@\nextern art r4_clock_ms() -> Int\n//@still\nart now() -> Int {\n  return (r4_clock_ms()\n}\n//@fails overflow\nart divide(a: Int, b: Int) -> Int {\n  return a / b\n}\n';
    client.send({ jsonrpc: '2.0', method: 'textDocument/didOpen', params: { textDocument: { uri: spellUri, languageId: 'runelle', version: 1, text: spellSrc } } });
    const sd = await client.waitDiagnostics(spellUri);
    assert.ok(sd.diagnostics.some(d => d.code === 'UnmatchedDelimiter'));
    assert.ok(sd.diagnostics.some(d => d.code === 'PureViolation' && d.data?.missingCapability === 'clock'));
    assert.ok(sd.diagnostics.some(d => d.code === 'UndeclaredFault' && d.data?.missingFault === 'div0'));
    const pComp = await client.request(10, 'textDocument/completion', { textDocument: { uri: spellUri }, position: { line: 1, character: 3 } });
    assert.ok(pComp.msg.result.items.some(i => i.label === 'needs'));
    const fltDiag = sd.diagnostics.find(d => d.code === 'UndeclaredFault');
    const caF = await client.request(11, 'textDocument/codeAction', { textDocument: { uri: spellUri }, range: fltDiag.range, context: { diagnostics: [fltDiag] } });
    assert.equal(caF.msg.result[0].edit.changes[spellUri][0].newText, ', div0');

    // didSave + didClose + shutdown + exit(0)
    client.send({ jsonrpc: '2.0', method: 'textDocument/didSave', params: { textDocument: { uri: spellUri } } });
    await client.waitDiagnostics(spellUri);
    client.send({ jsonrpc: '2.0', method: 'textDocument/didClose', params: { textDocument: { uri: spellUri } } });
    const closed = await client.waitDiagnostics(spellUri);
    assert.equal(closed.diagnostics.length, 0);

    const shut = await client.request(12, 'shutdown', null);
    assert.equal(shut.msg.result, null);
    client.send({ jsonrpc: '2.0', method: 'exit', params: {} });
    const exited = await client.waitExit();
    assert.equal(exited.code, 0);

    // Separate spawn: exit without shutdown must return code 1
    const c2 = createLspClient(lspBin, ['--stdlib-dir', STDLIB_DIR], CLEAN_ENV);
    await c2.request(1, 'initialize', { capabilities: {} });
    c2.send({ jsonrpc: '2.0', method: 'exit', params: {} });
    assert.equal((await c2.waitExit()).code, 1);
  });

  test('3. Pure-Runelle RFC 8032 Section 7.1 Ed25519 test vectors & malleability rejections', () => {
    const regSrc = fs.readFileSync(REG_SRC_PATH, 'utf8');
    const mainIdx = regSrc.indexOf('\nfn main() -> Int {');
    assert.ok(mainIdx > 0, 'Could not locate fn main() in runelle-registry.runelle');
    const libPart = regSrc.slice(0, mainIdx);

    const vectors = [
      // RFC 8032 Section 7.1 TEST 1 (empty message)
      {
        pub: 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
        msg: '',
        sig: 'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
        ok: 1,
      },
      // RFC 8032 Section 7.1 TEST 2 (0x72)
      {
        pub: '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c',
        msg: '72',
        sig: '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00',
        ok: 1,
      },
      // RFC 8032 Section 7.1 TEST 3 (0xaf82)
      {
        pub: 'fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025',
        msg: 'af82',
        sig: '6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a',
        ok: 1,
      },
      // Flipped 1 bit in signature
      {
        pub: 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
        msg: '',
        sig: 'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100a',
        ok: 0,
      },
      // Flipped message
      {
        pub: '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c',
        msg: '73',
        sig: '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00',
        ok: 0,
      },
      // Non-canonical S = L
      {
        pub: 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
        msg: '',
        sig: '00'.repeat(32) + 'edd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010',
        ok: 0,
      },
      // Non-canonical y = p (2^255 - 19)
      {
        pub: 'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
        msg: '',
        sig: '00'.repeat(64),
        ok: 0,
      },
      // Negative zero point (x = 0, sign bit = 1)
      {
        pub: '0100000000000000000000000000000000000000000000000000000000000080',
        msg: '',
        sig: '00'.repeat(64),
        ok: 0,
      },
    ];

    const harness = [
      libPart,
      'fn tv_hex_val(c: Int) -> Int {',
      '  if c >= 48 && c <= 57 { return c - 48 }',
      '  if c >= 97 && c <= 102 { return c - 87 }',
      '  return c - 55',
      '}',
      'fn tv_hex(s: Int) -> Int {',
      '  let n = r4_len(s) / 2',
      '  let out = r4_alloc(n)',
      '  let mut i = 0',
      '  while i < n {',
      '    r4_set8(out, i, (tv_hex_val(r4_get8(s, i * 2)) << 4) | tv_hex_val(r4_get8(s, i * 2 + 1)))',
      '    i = i + 1',
      '  }',
      '  return out',
      '}',
      'fn main() -> Int {',
      '  let ctx = reg_ed_ctx_new()',
      ...vectors.map((v, i) => `  if reg_ed25519_verify(ctx, tv_hex("${v.pub}"), tv_hex("${v.msg}"), tv_hex("${v.sig}")) != ${v.ok} { return abort(${i + 10}) }`),
      '  return 0',
      '}',
    ].join('\n') + '\n';

    const tvExe = compileNative(rc4optExe, REG_LIBS, Buffer.from(harness, 'utf8'), [rt4Obj, rt4EvObj], path.join(tmp, 'ed25519-tv'), tmp, poisonEnv);
    const r = runBounded(tvExe, [], { cwd: tmp, env: CLEAN_ENV });
    assert.equal(r.status, 0, `Ed25519 test vector failed (exit ${r.status}): ${r.stderr.toString()}`);
  });

  test('4. Native runelle-registry live loopback HTTP/1.1 + Node Ed25519 cross-interop & auth enforcement', async () => {
    const srv = await startNativeRegistry(regBin, path.join(tmp, 'reg-data'));
    const keysDir = path.join(tmp, 'keys');
    fs.mkdirSync(keysDir, { recursive: true });
    const author = crypto.generateKeyPairSync('ed25519');
    const rogue = crypto.generateKeyPairSync('ed25519');
    const authorPubPem = author.publicKey.export({ format: 'pem', type: 'spki' });
    const authorPrivPem = author.privateKey.export({ format: 'pem', type: 'pkcs8' });
    const authorPubDer = author.publicKey.export({ format: 'der', type: 'spki' });
    const authorPubDerB64 = authorPubDer.toString('base64');
    const authorKeyId = sha256Hex(authorPubDer).slice(0, 16);
    const roguePubPem = rogue.publicKey.export({ format: 'pem', type: 'spki' });
    const roguePrivPem = rogue.privateKey.export({ format: 'pem', type: 'pkcs8' });
    const authorPubPath = path.join(keysDir, 'author.pub.pem');
    const authorPrivPath = path.join(keysDir, 'author.priv.pem');
    const roguePubPath = path.join(keysDir, 'rogue.pub.pem');
    const roguePrivPath = path.join(keysDir, 'rogue.priv.pem');
    fs.writeFileSync(authorPubPath, authorPubPem);
    fs.writeFileSync(authorPrivPath, authorPrivPem, { mode: 0o600 });
    fs.writeFileSync(roguePubPath, roguePubPem);
    fs.writeFileSync(roguePrivPath, roguePrivPem, { mode: 0o600 });

    const strictSrv = await startNativeRegistry(regBin, path.join(tmp, 'reg-strict'), ['--require-signature', '--trusted-key', authorPubPath]);

    try {
      // Health & empty index (canonical + aliases)
      const h1 = await rawHttp(srv.port, 'GET', '/v1/health');
      assert.equal(h1.statusCode, 200);
      assert.equal(JSON.parse(h1.body.toString('utf8')).protocol, 'runelle-registry/v1');
      assert.equal((await rawHttp(srv.port, 'GET', '/health')).statusCode, 200);
      assert.deepEqual(JSON.parse((await rawHttp(srv.port, 'GET', '/v1/packages')).body.toString('utf8')).packages, []);

      // Signed publish v1.0.0 & v1.1.0 via Node registry-cli.js
      const pkg1 = path.join(tmp, 'vec_lib_1');
      const pkg2 = path.join(tmp, 'vec_lib_2');
      const pkg3 = path.join(tmp, 'vec_lib_3');
      writeSamplePkg(pkg1, 'vec_lib', '1.0.0', 'module vec_lib\nexport fn sq(x: Int) -> Int { return x * x }\n');
      writeSamplePkg(pkg2, 'vec_lib', '1.1.0', 'module vec_lib\nexport fn sq(x: Int) -> Int { return x * x }\n// v1.1\n');
      writeSamplePkg(pkg3, 'vec_lib', '1.2.0', 'module vec_lib\nexport fn sq(x: Int) -> Int { return 0 }\n');
      const b1 = createBundle(pkg1);

      const pub1 = await runCli(['publish', '--registry', srv.url, '--dir', pkg1, '--key', authorPrivPath, '--pub', authorPubPath, '--description', 'Vector helpers', '--keywords', 'math,vec']);
      assert.equal(pub1.status, 0, pub1.stderr);
      const p1j = JSON.parse(pub1.stdout);
      assert.equal(p1j.signed, true);
      assert.equal(p1j.keyId, authorKeyId);
      assert.equal(p1j.sha256, b1.sha256);

      const pub2 = await runCli(['publish', '--registry', srv.url, '--dir', pkg2, '--key', authorPrivPath]);
      assert.equal(pub2.status, 0, pub2.stderr);

      // Search & metadata
      const srch = await runCli(['search', '--registry', srv.url, '--query', 'VECTOR']);
      assert.equal(srch.status, 0, srch.stderr);
      assert.equal(JSON.parse(srch.stdout).results[0].latest, '1.1.0');

      // Fetch & verify SHA-256 + Ed25519
      const fetchOut = path.join(tmp, 'fetched_vec_1');
      const ft = await runCli(['fetch', '--registry', srv.url, '--name', 'vec_lib', '--version', '1.0.0', '--pub', authorPubPath, '--expected-sha256', b1.sha256, '--out', fetchOut]);
      assert.equal(ft.status, 0, ft.stderr);
      assert.equal(fs.readFileSync(path.join(fetchOut, 'src', 'lib.runelle'), 'utf8'), fs.readFileSync(path.join(pkg1, 'src', 'lib.runelle'), 'utf8'));

      // 409 immutable republish
      const dup = await runCli(['publish', '--registry', srv.url, '--dir', pkg1, '--key', authorPrivPath]);
      assert.notEqual(dup.status, 0);
      assert.match(dup.stderr, /409/);

      // 400 SHA-256 mismatch
      const badPkg = path.join(tmp, 'bad_pkg');
      writeSamplePkg(badPkg, 'bad_pkg', '0.1.0', 'module bad_pkg\n');
      const bb = createBundle(badPkg);
      const badSha = await rawHttp(srv.port, 'PUT', '/v1/packages/bad_pkg/0.1.0', {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archive: bb.canonicalJson, sha256: '0'.repeat(64) }),
      });
      assert.equal(badSha.statusCode, 400);

      // 403 tampered Ed25519 signature
      const badSig = crypto.sign(null, Buffer.from('wrong message', 'utf8'), author.privateKey).toString('base64');
      const badSigPut = await rawHttp(srv.port, 'PUT', '/v1/packages/bad_pkg/0.1.0', {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archive: bb.canonicalJson, sha256: bb.sha256, signature: badSig, publicKey: authorPubDerB64 }),
      });
      assert.equal(badSigPut.statusCode, 403);
      assert.match(badSigPut.body.toString('utf8'), /invalid_signature/);

      // 403 unauthorized rogue owner key publish on existing package
      const roguePub = await runCli(['publish', '--registry', srv.url, '--dir', pkg3, '--key', roguePrivPath]);
      assert.notEqual(roguePub.status, 0);
      assert.match(roguePub.stderr, /403/);

      // 403 unauthorized unsigned & rogue-key yank
      const unsignedYank = await rawHttp(srv.port, 'POST', '/v1/packages/vec_lib/1.1.0/yank', {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'unauthorized' }),
      });
      assert.equal(unsignedYank.statusCode, 403);
      const rogueYank = await runCli(['yank', '--registry', srv.url, '--name', 'vec_lib', '--version', '1.1.0', '--key', roguePrivPath]);
      assert.notEqual(rogueYank.status, 0);
      assert.match(rogueYank.stderr, /403/);

      // Authorized signed yank & unyank
      const okYank = await runCli(['yank', '--registry', srv.url, '--name', 'vec_lib', '--version', '1.1.0', '--key', authorPrivPath, '--reason', 'regression']);
      assert.equal(okYank.status, 0, okYank.stderr);
      assert.equal(JSON.parse(okYank.stdout).latest, '1.0.0');
      const refuseYanked = await runCli(['fetch', '--registry', srv.url, '--name', 'vec_lib', '--version', '1.1.0', '--out', path.join(tmp, 'f_refused')]);
      assert.notEqual(refuseYanked.status, 0);
      const okUnyank = await runCli(['yank', '--registry', srv.url, '--name', 'vec_lib', '--version', '1.1.0', '--key', authorPrivPath, '--unyank']);
      assert.equal(okUnyank.status, 0, okUnyank.stderr);
      assert.equal(JSON.parse(okUnyank.stdout).latest, '1.1.0');

      // Strict trusted-key server: 401 unsigned, 403 untrusted, 201 trusted
      const sUnsigned = await rawHttp(strictSrv.port, 'PUT', '/v1/packages/bad_pkg/0.1.0', {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archive: bb.canonicalJson, sha256: bb.sha256 }),
      });
      assert.equal(sUnsigned.statusCode, 401);
      const sRogue = await runCli(['publish', '--registry', strictSrv.url, '--dir', badPkg, '--key', roguePrivPath]);
      assert.notEqual(sRogue.status, 0);
      assert.match(sRogue.stderr, /403/);
      const sOk = await runCli(['publish', '--registry', strictSrv.url, '--dir', badPkg, '--key', authorPrivPath]);
      assert.equal(sOk.status, 0, sOk.stderr);

      // Path traversal rejection + prototype name safety
      assert.equal((await rawHttp(srv.port, 'GET', '/v1/packages/%2e%2e/secret')).statusCode, 400);
      assert.equal((await rawHttp(srv.port, 'GET', '/v1/packages/__proto__')).statusCode, 400);
    } finally {
      await srv.stop();
      await strictSrv.stop();
    }
  });
});
