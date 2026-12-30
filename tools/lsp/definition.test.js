'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { encodeMessage, createMessageParser } = require('./index');
const { localDefinition } = require('./definition');
const { parse } = require('../../runelle/pure');

const uri = 'untitled:spells';
const example = name => readFileSync(__dirname + '/../../examples/system/' + name + '.runelle', 'utf8');
function location(line, character, width) {
  return { uri, range: { start: { line, character }, end: { line, character: character + width } } };
}

test('cli.js lsp resolves art and form calls in the current buffer only', () => {
  const query = (id, line, character) => ({
    id, method: 'textDocument/definition', params: { textDocument: { uri }, position: { line, character } },
  });
  const change = (version, text) => ({
    method: 'textDocument/didChange', params: { textDocument: { uri, version }, contentChanges: [{ text }] },
  });
  const requests = [
    { id: 1, method: 'initialize', params: { capabilities: {} } },
    { method: 'initialized', params: {} },
    query(2, 7, 7),
    { method: 'textDocument/didOpen', params: {
      textDocument: { uri, languageId: 'runelle', version: 1, text: example('hero') },
    } },
    query(3, 7, 9), query(4, 7, 22), query(5, 4, 9),
    change(2, 'system\r\nart geis(x:Int)->Int { return x }\r\nreturn geis(42)'),
    query(6, 2, 10), query(7, 7, 9),
    change(3, 'system\r\nart geis(x:Int)->Int { return x }\r\nreturn geis(true)'),
    query(8, 2, 10),
    change(4, example('hero')),
    { method: 'textDocument/didClose', params: { textDocument: { uri } } },
    query(9, 7, 9),
    { id: 10, method: 'shutdown' }, { method: 'exit' },
  ];
  const input = Buffer.concat(requests.map(req => encodeMessage({ jsonrpc: '2.0', ...req })));
  const result = spawnSync(process.execPath, [require.resolve('../../cli.js'), 'lsp'], { input, timeout: 10000 });
  assert.equal(result.status, 0, result.stderr.toString());
  const messages = [];
  createMessageParser(msg => messages.push(msg), assert.fail).feed(result.stdout);
  const replies = messages.filter(m => m.id).map(m => m.result);
  assert.equal(replies[0].capabilities.definitionProvider, true);
  assert.deepEqual(replies.slice(1), [
    null, location(3, 4, 5), location(1, 5, 4), null, location(1, 4, 4), null, null, null, null,
  ]);
  assert.deepEqual(messages.filter(m => m.method).map(m => m.params.diagnostics.map(d => d.code)),
    [[], [], ['Type'], [], []]);
});

test('checked generic and classic calls resolve to exact declaration identifiers', () => {
  const choose = example('choose');
  const line = choose.split('\n').findIndex(s => s.startsWith('return choose'));
  assert.deepEqual(localDefinition(uri, choose, { line, character: 7 }), location(3, 4, 6));
  const classic = 'program\nstruct Hero(level:Int)\nfn geis(h:Hero)->Int { return h.level }\nreturn geis(Hero(1))';
  assert.deepEqual(localDefinition(uri, classic, { line: 3, character: 7 }), location(2, 3, 4));
  assert.deepEqual(localDefinition(uri, classic, { line: 3, character: 12 }), location(1, 7, 4));
  assert.equal(localDefinition(uri, classic, { line: 3, character: 11 }), null);
});

test('UTF-16 offsets skip escaped strings and distinguish contextual art identifiers', () => {
  const source = 'system strings art chant()->String { return "🪄 \\" art(2)" } art art(x:Int)->Int { return x } return art(1)';
  const lookup = character => localDefinition(uri, source, { line: 0, character });
  assert.equal(lookup(source.indexOf('art(2)')), null);
  assert.deepEqual(lookup(source.lastIndexOf('art(1)')), location(0, source.indexOf('art(x'), 3));
});

test('enum variants, match arms, imports, jobs and invalid buffers have no guessed target', () => {
  const source = 'system element Mark(geis:Int) art geis(x:Int)->Int { return x } return match(generate Mark.geis(2)){ geis(x)->geis(x) }';
  parse(source);
  const lookup = character => localDefinition(uri, source, { line: 0, character });
  assert.equal(lookup(source.indexOf('geis(2)')), null);
  assert.equal(lookup(source.indexOf('geis(x)->')), null);
  assert.deepEqual(lookup(source.lastIndexOf('geis(x)')), location(0, source.indexOf('geis(x:Int)'), 4));
  const entry = 'system access math.twice art geis(x:Int)->Int { return twice(x) } return geis(1)';
  const deps = [example('math')];
  assert.equal(localDefinition(uri, entry, { line: 0, character: entry.indexOf('twice(x)') }, deps), null);
  assert.deepEqual(localDefinition(uri, entry, { line: 0, character: entry.indexOf('geis(1)') }, deps),
    location(0, entry.indexOf('geis(x'), 4));
  for (const text of [example('greet'), source.slice(0, -1), source + ' '.repeat(8192)]) {
    assert.equal(localDefinition(uri, text, { line: 0, character: source.lastIndexOf('geis(x)') }), null);
  }
  for (const pos of [null, {}, { line: -1, character: 0 }, { line: 0, character: 1.1 }]) {
    assert.equal(localDefinition(uri, source, pos), null);
  }
});

test('editor token links stay outside checked trees and job instructions', () => {
  const { parseForEditor } = require('../../runelle/pure');
  const { check, checkForEditor } = require('../../runelle/check');
  const source = 'program fn f(x:Int)->Int requires lt(0,x) ensures eq(result,x) { return x } return f(2)';
  const uses = new Map();
  const tree = parseForEditor(source, [], null, uses);
  assert.deepEqual(tree, parse(source));
  assert.equal(JSON.stringify(tree), JSON.stringify(parse(source)));
  assert.equal(uses.size, 3);
  for (const use of ['x) ensures', 'x) {', 'x }']) {
    assert.deepEqual(localDefinition(uri, source, { line: 0, character: source.indexOf(use) }),
      location(0, source.indexOf('x:Int'), 1));
  }
  assert.equal(localDefinition(uri, source, { line: 0, character: source.indexOf('result') }), null);

  const job = example('greet');
  const bindings = new Map();
  assert.deepEqual(checkForEditor(job, bindings), check(job));
  assert.equal(bindings.size, 2);
  const entry = 'system access math.twice return twice(2)';
  const isolated = new Map();
  assert.deepEqual(parseForEditor(entry, [example('math')], null, isolated), parse(entry, [example('math')]));
  assert.equal(isolated.size, 0);
});

test('editor links geis parameters without selecting the restricted module compiler', () => {
  const { parseForEditor, parseScalarModules } = require('../../runelle/pure');
  const spell = example('geis-invoke');
  const uses = new Map();
  assert.deepEqual(parseForEditor(spell, [], null, uses), parse(spell));
  assert.deepEqual(localDefinition(uri, spell, { line:2, character:17 }),location(1,11,1));
  assert.throws(() => parseScalarModules(spell, []), e => e.detail?.code === 'UnsupportedContracts');
});
