'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { encodeMessage, createMessageParser } = require('./index');

const entry = 'untitled:/book/main';
const math = 'untitled:/book/not-a-filename';
const other = 'untitled:/other/math';
const fixture = name => readFileSync(__dirname + '/../../examples/system/' + name + '.runelle', 'utf8');

function open(uri, text) {
  return { method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'runelle', version: 1, text } } };
}
function change(uri, version, text) {
  return { method: 'textDocument/didChange', params: { textDocument: { uri, version }, contentChanges: [{ text }] } };
}
function close(uri) {
  return { method: 'textDocument/didClose', params: { textDocument: { uri } } };
}
function query(id, line = 5, character = 36) {
  return { id, method: 'textDocument/definition', params: { textDocument: { uri: entry }, position: { line, character } } };
}
function target(uri, line = 1, character = 11) {
  return { uri, range: { start: { line, character }, end: { line, character: character + 5 } } };
}

function session(...steps) {
  const requests = [
    { id: 'start', method: 'initialize', params: { capabilities: {} } },
    { method: 'initialized', params: {} }, ...steps,
    { id: 'stop', method: 'shutdown' }, { method: 'exit' },
  ];
  const input = Buffer.concat(requests.map(req => encodeMessage({ jsonrpc: '2.0', ...req })));
  const result = spawnSync(process.execPath, [require.resolve('../../cli.js'), 'lsp'], { input, timeout: 10000 });
  assert.equal(result.status, 0, result.stderr.toString());
  const messages = [];
  createMessageParser(msg => messages.push(msg), assert.fail).feed(result.stdout);
  assert.deepEqual(messages.filter(m => m.error), []);
  const replies = messages.filter(m => typeof m.id === 'number');
  assert.deepEqual(replies.map(m => m.id), steps.filter(s => s.id).map(s => s.id));
  const diagnostics = messages.filter(m => m.method === 'textDocument/publishDiagnostics' && m.params.uri === entry);
  return { locations: replies.map(m => m.result), codes: diagnostics.map(m => m.params.diagnostics.map(d => d.code)) };
}

test('cli.js lsp follows checked access and call targets through edits, invalidation and close', () => {
  const source = fixture('math');
  const { locations, codes } = session(
    open(entry, fixture('main')), query(1),
    open(math, source), query(2, 1, 12), query(3),
    change(math, 2, '\r\n' + source), query(4),
    change(math, 3, source.replace('export ', '')), query(5),
    change(math, 4, source.replace('add(x,x)', 'true')), query(6),
    change(math, 5, source.replace('twice', 'other')), query(7),
    change(math, 6, source), query(8),
    close(math), query(9),
  );
  assert.deepEqual(locations, [null, target(math), target(math), target(math, 2), null, null, null, target(math), null]);
  assert.deepEqual(codes, [['MissingModule'], [], [], ['PrivateExport'], ['Type'], ['MissingExport'], [], ['MissingModule']]);
});

test('same-text sibling wins and invalid sibling never falls back to another module', () => {
  const source = fixture('math');
  const { locations } = session(
    open(other, source), open(entry, fixture('main')), query(1),
    open(math, source), query(2),
    change(math, 2, source.replace('export ', '')), query(3),
    close(math), query(4), close(other), query(5),
  );
  assert.deepEqual(locations, [target(other), target(math), null, target(other), null]);
});

test('classic imports select the named export, skipping quoted spellings and unrelated exports', () => {
  const prefix = 'module math strings fn chant()->String { return "🪄 export fn twice(" } export fn ';
  const source = prefix + 'twice(x:Int)->Int { return x }';
  const main = 'program input Bytes strings import other.plus import math.twice return plus(twice(2))';
  const { locations, codes } = session(
    open(other, 'domain other export art twice(x:Int)->Int { return x } export art plus(x:Int)->Int { return x }'),
    open(math, source), open(entry, main),
    query(1, 0, main.indexOf('twice')), query(2, 0, main.lastIndexOf('twice')),
    query(3, 0, main.indexOf('math')),
    change(entry, 2, main.replace('twice(2)', 'twice(true)')), query(4, 0, main.indexOf('twice')),
  );
  assert.deepEqual(codes, [[], ['Type']]);
  assert.deepEqual(locations, [target(math, 0, prefix.length), target(math, 0, prefix.length), null, null]);
});
