'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { encodeMessage, createMessageParser, diagnoseDocument } = require('./index');

const uri = 'file:///spells/hero.runelle';
const broken = 'system\r\nart geis(x:Int)->Int { return add(x,mul(2,3}\r\nreturn geis(1]';
const fixed = 'system\nform Hero(level:Int)\nart geis(h:Hero)->Int { return h.level }\nreturn geis(generate Hero(42))';

function session(initializationOptions) {
  const requests = [
    { id: 1, method: 'initialize', params: { capabilities: {}, initializationOptions } },
    { method: 'initialized', params: {} },
    { method: 'textDocument/didOpen', params: {
      textDocument: { uri, languageId: 'runelle', version: 1, text: broken },
    } },
    { method: 'textDocument/didChange', params: {
      textDocument: { uri, version: 2 }, contentChanges: [{ text: fixed }],
    } },
    { id: 2, method: 'shutdown' },
    { method: 'exit' },
  ];
  const input = Buffer.concat(requests.map(req => encodeMessage({ jsonrpc: '2.0', ...req })));
  const result = spawnSync(process.execPath, [require.resolve('../../cli.js'), 'lsp'], { input, timeout: 10000 });
  assert.equal(result.status, 0, result.stderr.toString());
  const messages = [];
  createMessageParser(msg => messages.push(msg), assert.fail).feed(result.stdout);
  assert.equal(messages.length, 4);
  for (const msg of messages.slice(1, 3)) {
    assert.equal(msg.method, 'textDocument/publishDiagnostics');
    assert.equal(msg.params.uri, uri);
  }
  assert.deepEqual(messages[2].params.diagnostics, []);
  return messages[1].params.diagnostics;
}

test('cli.js lsp requires an explicit boolean and clears hints after a valid edit', () => {
  const baseline = session();
  assert.equal(baseline.length, 1);
  assert.equal(baseline[0].code, 'Syntax');
  assert.deepEqual(session({ delimiterHints: 'true' }), baseline);
  const [error, ...hints] = session({ delimiterHints: true });
  assert.deepEqual(error, baseline[0]);
  assert.deepEqual(hints.map(d => d.range), [
    { start: { line: 1, character: 43 }, end: { line: 1, character: 44 } },
    { start: { line: 2, character: 13 }, end: { line: 2, character: 14 } },
  ]);
  assert.match(hints[0].message, /inserting '\)\)'/);
  for (const hint of hints) {
    assert.equal(hint.code, 'MismatchedCloser');
    assert.equal(hint.severity, 4);
    assert.equal(hint.data, undefined);
  }
});

test('UTF-16 positions skip templates and preserve lexer, type and host job results', () => {
  const source = 'system strings\nreturn "🪄 // ( \\" }"';
  const enabled = text => diagnoseDocument(uri, text, null, true);
  const [error, hint] = enabled(source + ']');
  assert.equal(error.code, 'Syntax');
  assert.equal(hint.code, 'UnexpectedCloser');
  assert.deepEqual(hint.range.start, { line: 1, character: source.split('\n')[1].length });
  for (const text of [source, source.slice(0, -1), 'system return add(true,1)]',
    'program return add(1,true)', 'system return 1 // text',
    readFileSync(__dirname + '/../../examples/system/greet.runelle', 'utf8')]) {
    assert.deepEqual(enabled(text), diagnoseDocument(uri, text));
  }
  const eof = enabled('system\nreturn add(1,2\n');
  assert.equal(eof[1].code, 'UnclosedDelimiter');
  assert.deepEqual(eof[1].range.start, { line: 1, character: 10 });
});

test('dependency syntax errors produce hints only in their defining domain', () => {
  const moduleUri = 'file:///spells/math.runelle';
  const domain = 'domain math\nexport art twice(x:Int)->Int { return add(x,x] }';
  const docs = new Map([[moduleUri, domain]]);
  const entry = 'system access math.twice return twice(1]';
  const result = diagnoseDocument(uri, entry, docs, true);
  assert.equal(result[0].code, 'Syntax');
  assert.match(result[0].message, /module: math/);
  assert.deepEqual(result, diagnoseDocument(uri, entry, docs));
  const local = diagnoseDocument(moduleUri, domain, docs, true);
  assert.equal(local[1].code, 'MismatchedCloser');
  assert.deepEqual(local[1].range.start, { line: 1, character: 45 });
});
