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
function target(uri, line = 1, character = 11, width = 5) {
  return { uri, range: { start: { line, character }, end: { line, character: character + width } } };
}

function session(...steps) {
  return withOptions({}, ...steps);
}
function withOptions(initializationOptions, ...steps) {
  const requests = [
    { id: 'start', method: 'initialize', params: { capabilities: {}, initializationOptions } },
    { method: 'initialized', params: {} }, ...steps,
    { id: 'stop', method: 'shutdown' }, { method: 'exit' },
  ];
  const input = Buffer.concat(requests.map(req => encodeMessage({ jsonrpc: '2.0', ...req })));
  const result = spawnSync(process.execPath, ['--permission', '--allow-fs-read=' + require('node:path').resolve(__dirname, '../..'),
    require.resolve('../../cli.js'), 'lsp'], { input, timeout: 10000 });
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

test('module origins use the checked dependency graph through edits and closures', () => {
  const domain = [
    'domain spells strings',
    'access math.twice',
    'form Sigil(level:Int)',
    'art chant(s:Sigil)->Int { return twice(s.level) }',
    'export art score(x:Int)->Int { return chant(generate Sigil(x)) }',
  ].join('\r\n');
  const source = fixture('math');
  const call = id => query(id, 3, domain.split('\n')[3].indexOf('twice'));
  const chant = id => query(id, 4, domain.split('\n')[4].indexOf('chant(generate'));
  const { locations, codes } = session(
    open(entry, domain), call(1), chant(2),
    open(math, source), query(3, 1, 12), call(4), chant(5),
    query(6, 4, domain.split('\n')[4].indexOf('Sigil')), query(7, 3, 39),
    change(entry, 2, domain + '\nart unused()->Int { return true }'), call(8), chant(9),
    change(entry, 3, domain), change(math, 2, '\n' + source), call(10),
    change(math, 3, source.replace('export ', '')), call(11), chant(12),
    close(math), call(13), open(math, source), call(14), close(entry), call(15),
  );
  assert.deepEqual(locations, [null, null, target(math), target(math), target(entry, 3, 4),
    target(entry, 2, 5), target(entry, 3, 10, 1), null, null, target(math, 2), null, null, null, target(math), null]);
  assert.deepEqual(codes, [['MissingModule'], [], ['Type'], [], [], ['PrivateExport'], ['MissingModule'], [], []]);
});

test('classic scoring and arithmetic modules navigate imported and private calls', () => {
  const read = name => readFileSync(__dirname + '/../../examples/modules/' + name + '.runelle', 'utf8');
  const scoring = read('scoring');
  const arithmetic = read('arithmetic');
  const { locations, codes } = session(
    open(math, arithmetic), open(entry, scoring),
    query(1, 1, 18), query(2, 3, scoring.split('\n')[3].lastIndexOf('scale')),
    close(math), change(entry, 2, arithmetic),
    query(3, 2, arithmetic.split('\n')[2].indexOf('twice')),
  );
  assert.deepEqual(locations, [target(math, 2, 10), target(math, 2, 10), target(entry, 1, 3)]);
  assert.deepEqual(codes, [[], ['MissingModule'], []]);
});

test('module resolution honors sibling preference, cycles and actual missing exports', () => {
  const domain = 'domain book access math.twice export art score(x:Int)->Int { return twice(x) }';
  const call = id => query(id, 0, domain.lastIndexOf('twice'));
  const { locations, codes } = session(
    open(other, fixture('math')), open(entry, domain), call(1),
    open(math, 'domain math access book.score export art twice(x:Int)->Int { return score(x) }'), call(2),
    change(math, 2, 'domain math export art other(x:Int)->Int { return x }'), call(3),
    close(math), call(4),
  );
  assert.deepEqual(locations, [target(other), null, null, target(other)]);
  assert.deepEqual(codes, [[], ['ModuleCycle'], ['MissingExport'], []]);
});

test('checked domain distinguishes parameter uses from calls, quotes and enum arms', () => {
  const lines = [
    'domain voices strings',
    'element Mark(chant:Int)',
    'art words()->String { return "art chant(x:Int)" }',
    'art chant(x:Int)->Int { return x }',
    'export art speak(chant:Int)->Int { return match(generate Mark.chant(chant)){ chant(y)->chant(y) } }',
  ];
  const line = lines[4];
  const { locations, codes } = session(
    open(entry, lines.join('\n')),
    query(1, 2, lines[2].indexOf('chant')), query(2, 4, line.indexOf('chant(chant)')),
    query(3, 4, line.indexOf('chant)')), query(4, 4, line.indexOf('chant(y)')),
    query(5, 4, line.lastIndexOf('chant(y)')),
  );
  assert.deepEqual(codes, [[]]);
  assert.deepEqual(locations, [null, null, target(entry, 4, 17), null, target(entry, 3, 4)]);
});

test('parameter navigation respects UTF-16, edits, invalidation and closed buffers', () => {
  const first = 'system strings\r\nart geis(level:Int)->String { return if true { "🪄 level" } else { chant(level) } }';
  const helper = 'art chant(level:Int)->String { return "${level}" }';
  const source = first.replace('art geis', helper + '\r\nart geis') + '\r\nreturn geis(42)';
  const body = source.split('\n')[2];
  const use = body.lastIndexOf('level');
  const { locations, codes } = session(
    open(entry, source), query(1, 2, use + 1), query(2, 2, body.indexOf('level"')),
    query(3, 1, helper.lastIndexOf('level')),
    change(entry, 2, '\n' + source), query(4, 3, use), query(5, 2, use),
    change(entry, 3, source.replace('geis(42)', 'geis(false)')), query(6, 2, use),
    change(entry, 4, source), query(7, 2, use + 5), close(entry), query(8, 2, use),
  );
  assert.deepEqual(codes, [[], [], ['Type'], [], []]);
  assert.deepEqual(locations, [target(entry, 2, 9), null, null, target(entry, 3, 9), null, null, null, null]);
});

test('match arm bindings have independent identities and reject illegal shadowing', () => {
  const lines = [
    'system element Pair(A:Int,B:Int)',
    'art pick(v:Pair)->Int { return match(v){ A(x)->x,B(x)->x } }',
    'return pick(generate Pair.A(7))',
  ];
  const body = lines[1];
  const source = lines.join('\n');
  const { locations, codes } = session(
    open(entry, source), query(1, 1, body.indexOf('->x') + 2), query(2, 1, body.lastIndexOf('x')),
    query(3, 1, body.indexOf('v)')),
    change(entry, 2, source.replace('B(x)->x', 'B(v)->v')), query(4, 1, body.indexOf('->x') + 2),
    change(entry, 3, fixture('choose')), query(5, 4, 12), query(6, 4, 21),
  );
  assert.deepEqual(codes, [[], ['Duplicate'], []]);
  assert.deepEqual(locations, [
    target(entry, 1, body.indexOf('(x)') + 1, 1), target(entry, 1, body.lastIndexOf('(x)') + 1, 1),
    target(entry, 1, body.indexOf('v:'), 1), null,
    target(entry, 3, 14, 6), target(entry, 3, fixture('choose').split('\n')[3].indexOf('b:T'), 1),
  ]);
});

test('checked job uses resolve source names across moves and reject ownership faults', () => {
  const helper = 'art send(greeting:Owned<PrivateText>)->Owned<PrivateText> { return move greeting }';
  const job = helper + '\n' + fixture('greet').replace('return Ok(move greeting)',
    'bind sent = send(move greeting)\n  return Ok(move sent)');
  const lines = job.split('\n');
  const { locations, codes } = session(
    open(entry, job), query(1, 0, helper.lastIndexOf('greeting')), query(2, 3, lines[3].indexOf('input')),
    query(3, 4, lines[4].indexOf('greeting')), query(4, 5, lines[5].indexOf('sent')),
    change(entry, 2, job.replace('Ok(move sent)', 'Ok(move greeting)')), query(5, 4, lines[4].indexOf('greeting')),
    change(entry, 3, fixture('greet').replace('bind ', 'let ')), query(6, 3, 17),
  );
  assert.deepEqual(codes, [[], ['OWN02'], []]);
  assert.deepEqual(locations, [
    target(entry, 0, 9, 8), target(entry, 1, 10), target(entry, 3, 7, 8),
    target(entry, 4, 7, 4), null, target(entry, 2, 6, 8),
  ]);
});

test('checked field jumps follow the receiver across type changes, faults and close', () => {
  const lines = [
    'domain spells',
    'form Flame(level:Int)',
    'form Frost(level:Int)',
    'form Wand(core:Flame)',
    'art power(w:Wand)->Int { return w.core.level }',
  ];
  const source = lines.join('\r\n');
  const level = id => query(id, 4, lines[4].indexOf('level'));
  const core = id => query(id, 4, lines[4].indexOf('core'));
  const annotation = id => query(id, 3, lines[3].indexOf('Flame'));
  const { locations, codes } = session(
    open(entry, source), annotation(1), core(2), level(3),
    change(entry, 2, source.replace('core:Flame', 'core:Frost')), annotation(4), level(5),
    change(entry, 3, source.replace('Flame(level', 'Flame(other')), core(6), level(7),
    change(entry, 4, source), level(8), close(entry), level(9),
  );
  assert.deepEqual(codes, [[], [], ['UnknownField'], [], []]);
  assert.deepEqual(locations, [
    target(entry, 1, 5), target(entry, 3, 10, 4), target(entry, 1, 11),
    target(entry, 2, 5), target(entry, 2, 11), null, null, target(entry, 1, 11), null,
  ]);
});

test('hero and choose resolve nominal annotations, generic arguments and projected fields', () => {
  const hero = fixture('hero');
  const choose = fixture('choose');
  const call = choose.split('\n').findIndex(line => line.startsWith('return choose'));
  const line = choose.split('\n')[call];
  const { locations, codes } = session(
    open(entry, hero), query(1, 3, 15), query(2, 4, 20), query(3, 1, 16),
    change(entry, 2, choose), query(4, call, line.indexOf('Weapon')),
    query(5, call, line.indexOf('attack')), query(6, 3, 11),
  );
  assert.deepEqual(codes, [[], []]);
  assert.deepEqual(locations, [
    target(entry, 1, 5, 4), target(entry, 1, 10), null,
    target(entry, 1, 5, 6), target(entry, 1, 12, 6), null,
  ]);
});

test('classic nominal types and field spans are separate from parameters and strings', () => {
  const lines = [
    'program strings',
    'struct Box(size:Int)',
    'enum Item(Full:Box,Empty)',
    'collection Items(Item,4)',
    'fn keep(items:Items)->Items { return items }',
    'fn text(size:Box)->String { return if eq(size.size,1) { "🪄 size.size" } else { "no" } }',
    'return text(Box(1))',
  ];
  const body = lines[5];
  const { locations, codes } = session(
    open(entry, lines.join('\n')),
    query(1, 2, lines[2].indexOf('Box')), query(2, 3, lines[3].indexOf('(Item') + 1),
    query(3, 4, lines[4].indexOf('Items')), query(4, 4, lines[4].lastIndexOf('Items')),
    query(5, 5, body.indexOf('size.size')), query(6, 5, body.indexOf('.size') + 1),
    query(7, 5, body.lastIndexOf('.size') + 1),
  );
  assert.deepEqual(codes, [[]]);
  assert.deepEqual(locations, [
    target(entry, 1, 7, 3), target(entry, 2, 5, 4), target(entry, 3, 11), target(entry, 3, 11),
    target(entry, 5, 8, 4), target(entry, 1, 11, 4), null,
  ]);
});

test('repeat navigation is opt-in and distinguishes a callback from a parameter and a contract', () => {
  const lines = [
    'system',
    'form Spark(level:Int)',
    'art geis(s:Spark,i:Int)->Spark geis lt(i,9) { return generate Spark(add(s.level,i)) }',
    'art count(geis:Int)->Int { return add(1,geis) }',
    'return repeat(count(2),repeat(1,generate Spark(0),geis),geis).level',
  ];
  const source = lines.join('\r\n');
  const steps = [open(entry, source), query(1,4,lines[4].indexOf('geis')),
    query(2,4,lines[4].lastIndexOf('geis')), query(3,2,lines[2].lastIndexOf('geis')),
    query(4,3,lines[3].lastIndexOf('geis')), query(5,4,lines[4].indexOf('level'))];
  const baseline = session(...steps);
  assert.deepEqual(baseline.codes,[[]]);
  assert.deepEqual(baseline.locations,[null,null,null,target(entry,3,10,4),target(entry,1,11,5)]);
  assert.deepEqual(withOptions({repeatDefinitions:'true'},...steps),baseline);
  const enabled = withOptions({repeatDefinitions:true},...steps);
  assert.deepEqual(enabled.codes,baseline.codes);
  const callback = target(entry,2,4,4);
  assert.deepEqual(enabled.locations,[callback,callback,...baseline.locations.slice(2)]);
});

test('repeat callbacks follow checked exports, edits and closure without changing diagnostics', () => {
  const spell = 'system\naccess math.step\nreturn repeat(3,0,\n  step)';
  const domain = 'domain math\nexport art step(x:Int,i:Int)->Int { return add(x,i) }';
  const steps = [
    open(entry,spell), query(1,3,2), open(math,domain), query(2,3,2),
    change(math,2,'\n'+domain), query(3,3,3),
    change(math,3,domain.replace('export ','')), query(4,3,2),
    change(math,4,domain.replace('add(x,i)','false')), query(5,3,2),
    change(math,5,domain), query(6,3,6), close(math), query(7,3,2),
    change(entry,2,fixture('greet')), query(8,3,17),
  ];
  const enabled = withOptions({repeatDefinitions:true},...steps);
  assert.deepEqual(enabled.codes,session(...steps).codes);
  assert.deepEqual(enabled.codes,[['MissingModule'],[],[],['PrivateExport'],['Type'],[],['MissingModule'],[]]);
  assert.deepEqual(enabled.locations,[null,target(math,1,11,4),target(math,2,11,4),
    null,null,null,null,target(entry,2,7,8)]);
});

test('repeat navigation accepts a checked module callback but rejects invalid or quoted uses', () => {
  const module = 'module book\nfn step(x:Int,i:Int)->Int { return x }\nexport fn solve()->Int { return repeat(2,1,step) }';
  const quoted = 'program strings fn step(x:Int,i:Int)->Int { return x } return "repeat(2,1,step)"';
  const pos = module.split('\n')[2].indexOf('step');
  const result = withOptions({repeatDefinitions:true},open(entry,module),query(1,2,pos),
    change(entry,2,module.replace('2,1','2,true')),query(2,2,pos+3),
    change(entry,3,quoted),query(3,0,quoted.lastIndexOf('step')));
  assert.deepEqual(result.codes,[[],['Type'],[]]);
  assert.deepEqual(result.locations,[target(entry,1,3,4),null,null]);
});
