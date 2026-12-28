'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {
  encodeMessage,
  createMessageParser,
  createLspServer,
} = require('./index');

test('Content-Length JSON-RPC framing handles chunked UTF-8 streams and multiple messages', () => {
  const received = [];
  const errors = [];
  const parser = createMessageParser(
    msg => received.push(msg),
    err => errors.push(err),
  );

  const m1 = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { note: '\u20ac' } };
  const m2 = { jsonrpc: '2.0', id: 2, method: 'shutdown' };
  const combined = Buffer.concat([encodeMessage(m1), encodeMessage(m2)]);

  // Feed 5 bytes at a time to exercise partial header & partial multi-byte body buffering.
  for (let i = 0; i < combined.length; i += 5) {
    parser.feed(combined.subarray(i, i + 5));
  }
  assert.equal(errors.length, 0);
  assert.deepEqual(received, [m1, m2]);
});

test('offline LSP handler enforces initialize/shutdown lifecycle and publishes Runelle diagnostics', () => {
  const out = [];
  let exitCode = null;
  const server = createLspServer({
    send: msg => out.push(msg),
    onExit: code => { exitCode = code; },
  });

  // Request before initialize returns -32002 ServerNotInitialized
  server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'shutdown' });
  assert.equal(out[0].error.code, -32002);

  // Initialize
  server.handleMessage({ jsonrpc: '2.0', id: 2, method: 'initialize', params: {} });
  assert.equal(out[1].id, 2);
  assert.equal(out[1].result.serverInfo.name, 'runelle-lsp');
  assert.equal(out[1].result.capabilities.textDocumentSync, 1);

  server.handleMessage({ jsonrpc: '2.0', method: 'initialized', params: {} });

  // Open broken pure program -> publishDiagnostics with Type error + fix_hint
  server.handleMessage({
    jsonrpc: '2.0',
    method: 'textDocument/didOpen',
    params: {
      textDocument: {
        uri: 'file:///workspace/bad.runelle',
        languageId: 'runelle',
        version: 1,
        text: 'program\nreturn add(1, true)',
      },
    },
  });
  const pubBad = out[2];
  assert.equal(pubBad.method, 'textDocument/publishDiagnostics');
  assert.equal(pubBad.params.uri, 'file:///workspace/bad.runelle');
  assert.equal(pubBad.params.diagnostics.length, 1);
  assert.equal(pubBad.params.diagnostics[0].code, 'Type');
  assert.equal(pubBad.params.diagnostics[0].range.start.line, 1);
  assert.ok(pubBad.params.diagnostics[0].data.fix_hint.summary);

  // Edit document to fix error -> publishDiagnostics clears to []
  server.handleMessage({
    jsonrpc: '2.0',
    method: 'textDocument/didChange',
    params: {
      textDocument: { uri: 'file:///workspace/bad.runelle', version: 2 },
      contentChanges: [{ text: 'program\nreturn add(1, 2)\n' }],
    },
  });
  assert.deepEqual(out[3].params.diagnostics, []);

  // Shutdown & exit
  server.handleMessage({ jsonrpc: '2.0', id: 3, method: 'shutdown' });
  assert.equal(out[4].id, 3);
  assert.equal(out[4].result, null);
  server.handleMessage({ jsonrpc: '2.0', method: 'exit' });
  assert.equal(exitCode, 0);
});

test('stdio LSP fixture test spawns offline server process and exchanges framed JSON-RPC messages', async () => {
  const binPath = path.join(__dirname, 'bin.js');
  const child = spawn(process.execPath, [binPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const messages = [];
  const parser = createMessageParser(msg => messages.push(msg));
  child.stdout.on('data', chunk => parser.feed(chunk));

  const fixtureRequests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { processId: null, rootUri: null, capabilities: {} } },
    { jsonrpc: '2.0', method: 'initialized', params: {} },
    {
      jsonrpc: '2.0',
      method: 'textDocument/didOpen',
      params: {
        textDocument: {
          uri: 'file:///fixture/invalid.runelle',
          languageId: 'runelle',
          version: 1,
          text: 'program\nreturn unknown_fn(1)\n',
        },
      },
    },
    {
      jsonrpc: '2.0',
      method: 'textDocument/didOpen',
      params: {
        textDocument: {
          uri: 'file:///fixture/valid.runelle',
          languageId: 'runelle',
          version: 1,
          text: 'program\nreturn add(20, 22)\n',
        },
      },
    },
    { jsonrpc: '2.0', id: 2, method: 'shutdown' },
    { jsonrpc: '2.0', method: 'exit' },
  ];

  for (const req of fixtureRequests) {
    child.stdin.write(encodeMessage(req));
  }
  child.stdin.end();

  const exitCode = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => resolve(code));
  });

  assert.equal(exitCode, 0);
  assert.equal(messages.length, 4);

  // 1. initialize response
  assert.equal(messages[0].id, 1);
  assert.equal(messages[0].result.serverInfo.name, 'runelle-lsp');

  // 2. publishDiagnostics for invalid.runelle
  assert.equal(messages[1].method, 'textDocument/publishDiagnostics');
  assert.equal(messages[1].params.uri, 'file:///fixture/invalid.runelle');
  assert.equal(messages[1].params.diagnostics.length, 1);
  assert.equal(messages[1].params.diagnostics[0].code, 'Unknown');

  // 3. publishDiagnostics for valid.runelle
  assert.equal(messages[2].method, 'textDocument/publishDiagnostics');
  assert.equal(messages[2].params.uri, 'file:///fixture/valid.runelle');
  assert.deepEqual(messages[2].params.diagnostics, []);

  // 4. shutdown response
  assert.equal(messages[3].id, 2);
  assert.equal(messages[3].result, null);
});

test('regression P1-6: stdio LSP handles >260-char URI with errors cleanly and exits 0', async () => {
  const binPath = path.join(__dirname, 'bin.js');
  const child = spawn(process.execPath, [binPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const messages = [];
  const parser = createMessageParser(msg => messages.push(msg));
  child.stdout.on('data', chunk => parser.feed(chunk));

  const longUri = 'file:///' + 'nested_dir/'.repeat(30) + 'broken.runelle';
  assert.equal(longUri.length > 300, true);

  for (const req of [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    { jsonrpc: '2.0', method: 'initialized', params: {} },
    {
      jsonrpc: '2.0',
      method: 'textDocument/didOpen',
      params: {
        textDocument: {
          uri: longUri,
          languageId: 'runelle',
          version: 1,
          text: 'program\nreturn add(1, true)',
        },
      },
    },
    { jsonrpc: '2.0', id: 2, method: 'shutdown' },
    { jsonrpc: '2.0', method: 'exit' },
  ]) {
    child.stdin.write(encodeMessage(req));
  }
  child.stdin.end();

  const exitCode = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => resolve(code));
  });
  assert.equal(exitCode, 0);
  const pub = messages.find(m => m.method === 'textDocument/publishDiagnostics');
  assert.ok(pub);
  assert.equal(pub.params.uri, longUri);
  assert.equal(pub.params.diagnostics.length, 1);
  assert.equal(pub.params.diagnostics[0].code, 'Type');
});

test('regression P2-8 & P2-9: module return-type checking emits diagnostic and didChange enforces 64-doc cap', () => {
  const out = [];
  const server = createLspServer({ send: msg => out.push(msg) });
  server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });

  // P2-8: Module exporting an Int function returning false MUST emit a Type diagnostic.
  server.handleMessage({
    jsonrpc: '2.0',
    method: 'textDocument/didOpen',
    params: {
      textDocument: {
        uri: 'file:///mod/bad_module.runelle',
        languageId: 'runelle',
        version: 1,
        text: 'module badmod\nexport fn f() -> Int { return false }',
      },
    },
  });
  const badPub = out[out.length - 1];
  assert.equal(badPub.method, 'textDocument/publishDiagnostics');
  assert.equal(badPub.params.diagnostics.length, 1);
  assert.equal(badPub.params.diagnostics[0].code, 'Type');

  // Valid module emits zero diagnostics.
  server.handleMessage({
    jsonrpc: '2.0',
    method: 'textDocument/didOpen',
    params: {
      textDocument: {
        uri: 'file:///mod/good_module.runelle',
        languageId: 'runelle',
        version: 1,
        text: 'module goodmod\nexport fn f(x: Int) -> Int { return add(x, 1) }',
      },
    },
  });
  assert.deepEqual(out[out.length - 1].params.diagnostics, []);

  // P2-9: didChange must enforce MAX_DOCUMENTS (64) cap even for previously unopened URIs.
  for (let i = 0; i < 80; i++) {
    server.handleMessage({
      jsonrpc: '2.0',
      method: 'textDocument/didChange',
      params: {
        textDocument: { uri: 'file:///cap/doc_' + i + '.runelle', version: 1 },
        contentChanges: [{ text: 'program return ' + i }],
      },
    });
  }
  assert.equal(server.getState().openDocuments, 64);
});

test('regression R2-P1-3: stdio LSP handles 1024-char module names and max-size didOpen without crashing', async () => {
  const binPath = path.join(__dirname, 'bin.js');
  const child = spawn(process.execPath, [binPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const messages = [];
  const parser = createMessageParser(msg => messages.push(msg));
  child.stdout.on('data', chunk => parser.feed(chunk));

  const longModName = 'm'.repeat(1024);
  const longModSrc = 'module ' + longModName + '\nexport fn f() -> Int { return false }';
  // Construct a didOpen notification near MAX_MESSAGE_BYTES (1 MiB) using a huge URI.
  const hugeUri = 'file:///' + 'u'.repeat(1048000) + '.runelle';
  const hugeDidOpen = {
    jsonrpc: '2.0',
    method: 'textDocument/didOpen',
    params: {
      textDocument: {
        uri: hugeUri,
        languageId: 'runelle',
        version: 1,
        text: 'program\nreturn add(1, true)',
      },
    },
  };
  assert.equal(Buffer.byteLength(JSON.stringify(hugeDidOpen), 'utf8') <= 1048576, true);

  for (const req of [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    { jsonrpc: '2.0', method: 'initialized', params: {} },
    {
      jsonrpc: '2.0',
      method: 'textDocument/didOpen',
      params: {
        textDocument: {
          uri: 'file:///mod/long_name.runelle',
          languageId: 'runelle',
          version: 1,
          text: longModSrc,
        },
      },
    },
    hugeDidOpen,
    { jsonrpc: '2.0', id: 2, method: 'shutdown' },
    { jsonrpc: '2.0', method: 'exit' },
  ]) {
    child.stdin.write(encodeMessage(req));
  }
  child.stdin.end();

  const exitCode = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => resolve(code));
  });
  assert.equal(exitCode, 0);

  const pubs = messages.filter(m => m.method === 'textDocument/publishDiagnostics');
  assert.equal(pubs.length, 2);
  assert.equal(pubs[0].params.diagnostics.length, 1);
  assert.equal(pubs[0].params.diagnostics[0].code, 'Type');
  assert.equal(pubs[0].params.diagnostics[0].message.length <= 1024, true);
  assert.equal(pubs[1].params.diagnostics.length, 1);
  assert.equal(pubs[1].params.diagnostics[0].code, 'Type');
});

test('regression R3-P2-3: publishDiagnostics preserves exact full URI whenever it fits in frame limit', () => {
  const out = [];
  const server = createLspServer({ send: msg => out.push(msg) });
  server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });

  // URI > 65536 bytes that fits in MAX_MESSAGE_BYTES once optional fix_hint data is compacted.
  const largeValidUri = 'file:///' + 'a'.repeat(1048250) + '.runelle';
  server.handleMessage({
    jsonrpc: '2.0',
    method: 'textDocument/didOpen',
    params: {
      textDocument: {
        uri: largeValidUri,
        languageId: 'runelle',
        version: 1,
        text: 'program\nreturn add(1, true)',
      },
    },
  });

  const pub = out.find(m => m.method === 'textDocument/publishDiagnostics');
  assert.ok(pub);
  assert.equal(pub.params.uri, largeValidUri);
  assert.equal(pub.params.diagnostics.length, 1);
  assert.equal(pub.params.diagnostics[0].code, 'Type');
  assert.equal(Buffer.byteLength(JSON.stringify(pub), 'utf8') <= 1048576, true);
});

test('regression R4-2: near-max URI omits optional diagnostic fields before falling back to empty array', async () => {
  const binPath = path.join(__dirname, 'bin.js');
  const child = spawn(process.execPath, [binPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const messages = [];
  const parser = createMessageParser(msg => messages.push(msg));
  child.stdout.on('data', chunk => parser.feed(chunk));

  const uri = 'file:///' + 'a'.repeat(1048358);
  const didOpen = {
    jsonrpc: '2.0',
    method: 'textDocument/didOpen',
    params: {
      textDocument: {
        uri,
        languageId: 'runelle',
        version: 1,
        text: 'program\nreturn add(1, true)',
      },
    },
  };
  assert.equal(Buffer.byteLength(JSON.stringify(didOpen), 'utf8') <= 1048576, true);

  for (const req of [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    { jsonrpc: '2.0', method: 'initialized', params: {} },
    didOpen,
    { jsonrpc: '2.0', id: 2, method: 'shutdown' },
    { jsonrpc: '2.0', method: 'exit' },
  ]) {
    child.stdin.write(encodeMessage(req));
  }
  child.stdin.end();

  const exitCode = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => resolve(code));
  });
  assert.equal(exitCode, 0);

  const pub = messages.find(m => m.method === 'textDocument/publishDiagnostics');
  assert.ok(pub);
  assert.equal(pub.params.uri, uri);
  assert.equal(pub.params.diagnostics.length, 1);
  assert.equal(pub.params.diagnostics[0].code, 'Type');
  assert.equal(Buffer.byteLength(JSON.stringify(pub), 'utf8') <= 1048576, true);
});

test('regression RC-P1: multi-module workspace resolution yields 0 false MissingModule errors', () => {
  const repoRoot = path.resolve(__dirname, '..', '..');
  const arithmeticSrc = fs.readFileSync(path.join(repoRoot, 'examples/modules/arithmetic.runelle'), 'utf8');
  const scoringSrc = fs.readFileSync(path.join(repoRoot, 'examples/modules/scoring.runelle'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(repoRoot, 'examples/modules/main.runelle'), 'utf8');

  // 1. Open arithmetic -> scoring -> main in sequence (plus an unrelated module).
  const out = [];
  const server = createLspServer({ send: msg => out.push(msg) });
  server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });

  const open = (uri, text) => server.handleMessage({
    jsonrpc: '2.0',
    method: 'textDocument/didOpen',
    params: { textDocument: { uri, languageId: 'runelle', version: 1, text } },
  });

  open('file:///workspace/examples/modules/unrelated.runelle', 'module unrelated\nexport fn u()->Int { return 1 }\n');
  open('file:///workspace/examples/modules/arithmetic.runelle', arithmeticSrc);
  open('file:///workspace/examples/modules/scoring.runelle', scoringSrc);
  open('file:///workspace/examples/modules/main.runelle', mainSrc);

  const latestByUri = new Map();
  for (const m of out) {
    if (m.method === 'textDocument/publishDiagnostics') {
      latestByUri.set(m.params.uri, m.params.diagnostics);
    }
  }
  assert.deepEqual(latestByUri.get('file:///workspace/examples/modules/arithmetic.runelle'), []);
  assert.deepEqual(latestByUri.get('file:///workspace/examples/modules/scoring.runelle'), []);
  assert.deepEqual(latestByUri.get('file:///workspace/examples/modules/main.runelle'), []);
  assert.deepEqual(latestByUri.get('file:///workspace/examples/modules/unrelated.runelle'), []);

  // 2. Closing arithmetic.runelle re-checks dependent scoring and main -> reports MissingModule.
  server.handleMessage({
    jsonrpc: '2.0',
    method: 'textDocument/didClose',
    params: { textDocument: { uri: 'file:///workspace/examples/modules/arithmetic.runelle' } },
  });
  const afterClose = new Map();
  for (const m of out) {
    if (m.method === 'textDocument/publishDiagnostics') {
      afterClose.set(m.params.uri, m.params.diagnostics);
    }
  }
  assert.equal(afterClose.get('file:///workspace/examples/modules/scoring.runelle')[0].code, 'MissingModule');
  assert.equal(afterClose.get('file:///workspace/examples/modules/main.runelle')[0].code, 'MissingModule');

  // 3. Reverse open order (main -> scoring -> arithmetic) clears diagnostics automatically.
  const revOut = [];
  const revServer = createLspServer({ send: msg => revOut.push(msg) });
  revServer.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  const revOpen = (uri, text) => revServer.handleMessage({
    jsonrpc: '2.0',
    method: 'textDocument/didOpen',
    params: { textDocument: { uri, languageId: 'runelle', version: 1, text } },
  });
  revOpen('file:///workspace/examples/modules/main.runelle', mainSrc);
  revOpen('file:///workspace/examples/modules/scoring.runelle', scoringSrc);
  revOpen('file:///workspace/examples/modules/arithmetic.runelle', arithmeticSrc);

  const revLatest = new Map();
  for (const m of revOut) {
    if (m.method === 'textDocument/publishDiagnostics') {
      revLatest.set(m.params.uri, m.params.diagnostics);
    }
  }
  assert.deepEqual(revLatest.get('file:///workspace/examples/modules/main.runelle'), []);
  assert.deepEqual(revLatest.get('file:///workspace/examples/modules/scoring.runelle'), []);
  assert.deepEqual(revLatest.get('file:///workspace/examples/modules/arithmetic.runelle'), []);
});

test('regression RC-R2-P1: quoted import strings never trigger false UnusedModule diagnostics', () => {
  const out = [];
  const server = createLspServer({ send: msg => out.push(msg) });
  server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });

  const open = (uri, text) => server.handleMessage({
    jsonrpc: '2.0',
    method: 'textDocument/didOpen',
    params: { textDocument: { uri, languageId: 'runelle', version: 1, text } },
  });

  open('file:///workspace/foo.runelle', 'module foo\nexport fn bar(x: Int) -> Int { return add(x, 1) }\n');
  open('file:///workspace/real.runelle', 'module real\nexport fn ok() -> Int { return 7 }\n');

  // Program with quoted "import foo.bar" in a string literal must emit 0 diagnostics (no UnusedModule).
  open(
    'file:///workspace/quoted_only.runelle',
    'program strings\nreturn "import foo.bar and access foo.bar"\n',
  );
  assert.deepEqual(out[out.length - 1].params.diagnostics, []);

  // Program with real header import AND quoted "import foo.bar" must only resolve real, never foo.
  open(
    'file:///workspace/real_plus_quoted.runelle',
    'program strings\nimport real.ok\nfn msg(x: Int) -> String { return "import foo.bar ${x}" }\nreturn msg(ok())\n',
  );
  assert.deepEqual(out[out.length - 1].params.diagnostics, []);

  // Module with quoted "import foo.bar" in its body must also emit 0 diagnostics.
  open(
    'file:///workspace/mod_quoted.runelle',
    'module mod_quoted strings\nimport real.ok\nfn msg() -> String { return "import foo.bar" }\nexport fn run() -> Int { return ok() }\n',
  );
  assert.deepEqual(out[out.length - 1].params.diagnostics, []);
});
