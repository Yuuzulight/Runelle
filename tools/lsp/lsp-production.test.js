'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { encodeMessage, createMessageParser } = require('./protocol');
const { parse } = require('../../runelle/pure');

const REPO_ROOT = path.resolve(__dirname, '../..');
const PROD_BIN = path.join(__dirname, 'runelle-lsp.js');
const LEGACY_BIN = path.join(__dirname, 'bin.js');

function applyTextEdits(text, edits) {
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') lineStarts.push(i + 1);
  }
  const offsetOf = pos => {
    const start = lineStarts[pos.line] ?? text.length;
    return start + pos.character;
  };
  const sorted = edits.slice().sort((a, b) => offsetOf(b.range.start) - offsetOf(a.range.start));
  let result = text;
  for (const edit of sorted) {
    result = result.slice(0, offsetOf(edit.range.start)) + edit.newText + result.slice(offsetOf(edit.range.end));
  }
  return result;
}

function decodeSemanticTokens(text, data, legend) {
  const lines = text.split(/\r?\n/);
  const decoded = [];
  let line = 0;
  let char = 0;
  assert.equal(data.length % 5, 0, 'semantic tokens array length must be a multiple of 5');
  for (let i = 0; i < data.length; i += 5) {
    const [dLine, dChar, len, typeIdx, modBits] = data.slice(i, i + 5);
    assert.ok(dLine >= 0, 'deltaLine must be non-negative');
    assert.ok(dChar >= 0, 'deltaChar must be non-negative');
    assert.ok(len > 0, 'token length must be positive');
    line += dLine;
    char = dLine === 0 ? char + dChar : dChar;
    const tokenText = (lines[line] || '').slice(char, char + len);
    decoded.push({
      line,
      character: char,
      length: len,
      text: tokenText,
      type: legend.tokenTypes[typeIdx],
      modifiers: legend.tokenModifiers.filter((_, bit) => (modBits & (1 << bit)) !== 0),
    });
  }
  return decoded;
}

function createStdioClient(scriptPath = PROD_BIN) {
  const child = spawn(process.execPath, [scriptPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });

  let nextId = 1;
  const pending = new Map();
  const diagQueues = new Map();
  const diagWaiters = new Map();
  const parseErrors = [];

  const parser = createMessageParser(
    msg => {
      if (Object.hasOwn(msg, 'id') && pending.has(msg.id)) {
        const { resolve } = pending.get(msg.id);
        pending.delete(msg.id);
        resolve(msg);
        return;
      }
      if (msg.method === 'textDocument/publishDiagnostics') {
        const uri = msg.params.uri;
        const waiters = diagWaiters.get(uri);
        if (waiters && waiters.length > 0) {
          waiters.shift()(msg.params.diagnostics);
        } else {
          if (!diagQueues.has(uri)) diagQueues.set(uri, []);
          diagQueues.get(uri).push(msg.params.diagnostics);
        }
      }
    },
    err => parseErrors.push(err),
  );
  child.stdout.on('data', chunk => parser.feed(chunk));

  function request(method, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timeout waiting for reply to ${method} (id=${id})`));
      }, 10000);
      pending.set(id, {
        resolve: msg => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
      child.stdin.write(encodeMessage({ jsonrpc: '2.0', id, method, params }));
    });
  }

  function notify(method, params) {
    child.stdin.write(encodeMessage({ jsonrpc: '2.0', method, params }));
  }

  function nextDiagnostics(uri) {
    const q = diagQueues.get(uri);
    if (q && q.length > 0) return Promise.resolve(q.shift());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timeout waiting for diagnostics for ${uri}`)), 10000);
      if (!diagWaiters.has(uri)) diagWaiters.set(uri, []);
      diagWaiters.get(uri).push(diags => {
        clearTimeout(timer);
        resolve(diags);
      });
    });
  }

  async function openDoc(uri, text, version = 1) {
    const p = nextDiagnostics(uri);
    notify('textDocument/didOpen', {
      textDocument: { uri, languageId: 'runelle', version, text },
    });
    return p;
  }

  async function changeDoc(uri, text, version) {
    const p = nextDiagnostics(uri);
    notify('textDocument/didChange', {
      textDocument: { uri, version },
      contentChanges: [{ text }],
    });
    return p;
  }

  async function closeDoc(uri) {
    const p = nextDiagnostics(uri);
    notify('textDocument/didClose', { textDocument: { uri } });
    return p;
  }

  async function shutdownAndExit() {
    const shut = await request('shutdown', null);
    assert.equal(shut.result, null);
    notify('exit', null);
    child.stdin.end();
    const exitCode = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', code => resolve(code));
    });
    assert.equal(parseErrors.length, 0, `Protocol parse errors: ${parseErrors}`);
    assert.equal(stderr, '', `Unexpected stderr: ${stderr}`);
    assert.equal(exitCode, 0);
  }

  return { request, notify, openDoc, changeDoc, closeDoc, nextDiagnostics, shutdownAndExit };
}

function posOf(text, needle, occurrence = 0) {
  let idx = -1;
  let from = 0;
  for (let n = 0; n <= occurrence; n++) {
    idx = text.indexOf(needle, from);
    assert.ok(idx >= 0, `Could not find "${needle}" (occurrence ${occurrence})`);
    from = idx + 1;
  }
  const before = text.slice(0, idx);
  const lines = before.split('\n');
  return { line: lines.length - 1, character: lines[lines.length - 1].length };
}

function assertRangeContained(outer, inner, label) {
  const le = (a, b) => a.line < b.line || (a.line === b.line && a.character <= b.character);
  assert.ok(le(outer.start, inner.start), `${label}: selectionRange.start before range.start`);
  assert.ok(le(inner.end, outer.end), `${label}: selectionRange.end after range.end`);
}

test('LSP 3.17 initialize advertises full capabilities and enforces pre-init guard over stdio', async () => {
  const client = createStdioClient();

  const preInit = await client.request('textDocument/hover', {
    textDocument: { uri: 'file:///x.runelle' },
    position: { line: 0, character: 0 },
  });
  assert.equal(preInit.error.code, -32002);

  const init = await client.request('initialize', {
    processId: process.pid,
    rootUri: pathToFileURL(REPO_ROOT).href,
    capabilities: {},
  });
  assert.equal(init.error, undefined);
  const caps = init.result.capabilities;
  assert.equal(init.result.serverInfo.name, 'runelle-lsp');
  assert.equal(caps.textDocumentSync.change, 1);
  assert.equal(caps.hoverProvider, true);
  assert.deepEqual(caps.completionProvider.triggerCharacters, ['.', ':']);
  assert.equal(caps.definitionProvider, true);
  assert.equal(caps.referencesProvider, true);
  assert.equal(caps.documentSymbolProvider, true);
  assert.equal(caps.workspaceSymbolProvider, true);
  assert.equal(caps.renameProvider.prepareProvider, true);
  assert.equal(caps.documentFormattingProvider, true);
  assert.equal(caps.semanticTokensProvider.full, true);
  assert.ok(caps.semanticTokensProvider.legend.tokenTypes.includes('macro'));
  assert.ok(caps.semanticTokensProvider.legend.tokenTypes.includes('comment'));
  assert.ok(caps.codeActionProvider.codeActionKinds.includes('quickfix'));

  client.notify('initialized', {});
  await client.shutdownAndExit();
});

test('LSP 3.17 diagnostics: standard, spell+geis, automatic stdlib resolution, and real errors', async () => {
  const client = createStdioClient();
  await client.request('initialize', { capabilities: {} });
  client.notify('initialized', {});

  const geisSrc = fs.readFileSync(path.join(REPO_ROOT, 'examples/system/geis-invoke.runelle'), 'utf8');
  const dGeis = await client.openDoc('file:///ws/geis.runelle', geisSrc);
  assert.deepEqual(dGeis, []);

  // Imports from stdlib/json.runelle and stdlib/math.runelle resolve automatically with 0 diagnostics
  const stdConsumer = [
    'program',
    'import json.init_state',
    'import json.step_byte',
    'import math.gcd',
    'return add(step_byte(init_state(), 32), gcd(12, 18))',
  ].join('\n');
  const dStd = await client.openDoc('file:///ws/consumer.runelle', stdConsumer);
  assert.deepEqual(dStd, []);

  // Unknown module still reports MissingModule
  const dMissing = await client.openDoc(
    'file:///ws/missing.runelle',
    'program\nimport nonexistent_mod.foo\nreturn foo()\n',
  );
  assert.equal(dMissing.length, 1);
  assert.equal(dMissing[0].code, 'MissingModule');

  // Spell dialect with `requires` reports Reserved
  const dBadSpell = await client.openDoc(
    'file:///ws/bad_spell.runelle',
    'system\nart f(x: Int) -> Int requires lt(0, x) { return x }\nreturn f(1)\n',
  );
  assert.equal(dBadSpell[0].code, 'Reserved');

  await client.shutdownAndExit();
});

test('LSP 3.17 hover: signatures, geis contracts, struct/form fields, const/rune, stdlib docs, and dialect cross-refs', async () => {
  const client = createStdioClient();
  await client.request('initialize', { capabilities: {} });
  client.notify('initialized', {});

  // 1. Spell + geis + rune + form + field + stdlib access
  const spellSrc = [
    'system',
    'access math.gcd',
    'rune SCALE: Int = 10;',
    'form Hero(level: Int, hp: Int)',
    'art power(hero: Hero) -> Int',
    '  geis lt(0, hero.level)',
    '  ensures lt(0, result)',
    '{',
    '  return add(mul(hero.level, SCALE), gcd(hero.hp, 20))',
    '}',
    'return invoke power(generate Hero(5, 100))',
  ].join('\n');
  const spellUri = 'file:///ws/spell_hover.runelle';
  assert.deepEqual(await client.openDoc(spellUri, spellSrc), []);

  // Hover `art` keyword -> spell <-> standard fn cross-reference
  const hArt = (await client.request('textDocument/hover', {
    textDocument: { uri: spellUri },
    position: posOf(spellSrc, 'art power'),
  })).result;
  assert.ok(hArt?.contents?.kind === 'markdown');
  assert.match(hArt.contents.value, /Spell dialect.*`art`.*`fn`/i);

  // Hover `geis` contract keyword -> explains runtime guard / precondition contract <-> requires
  const hGeis = (await client.request('textDocument/hover', {
    textDocument: { uri: spellUri },
    position: posOf(spellSrc, 'geis lt'),
  })).result;
  assert.match(hGeis.contents.value, /geis/i);
  assert.match(hGeis.contents.value, /requires/i);
  assert.match(hGeis.contents.value, /precondition|guard|contract/i);

  // Hover call to `power` -> shows exact signature + geis + ensures clauses!
  const hPower = (await client.request('textDocument/hover', {
    textDocument: { uri: spellUri },
    position: posOf(spellSrc, 'power(generate'),
  })).result;
  assert.match(hPower.contents.value, /art power\(hero: Hero\) -> Int/);
  assert.match(hPower.contents.value, /geis lt\(0, hero\.level\)/);
  assert.match(hPower.contents.value, /ensures lt\(0, result\)/);

  // Hover field projection `hero.level` -> shows Hero.level: Int
  const hField = (await client.request('textDocument/hover', {
    textDocument: { uri: spellUri },
    position: { line: 8, character: spellSrc.split('\n')[8].indexOf('level') },
  })).result;
  assert.match(hField.contents.value, /Hero\.level: Int/);

  // Hover `SCALE` rune usage -> shows constant value = 10
  const hRune = (await client.request('textDocument/hover', {
    textDocument: { uri: spellUri },
    position: posOf(spellSrc, 'SCALE)'),
  })).result;
  assert.match(hRune.contents.value, /rune SCALE: Int = 10/);

  // Hover `math` & `gcd` in `access math.gcd` -> stdlib/math.runelle docs!
  const hMathMod = (await client.request('textDocument/hover', {
    textDocument: { uri: spellUri },
    position: posOf(spellSrc, 'math.gcd'),
  })).result;
  assert.match(hMathMod.contents.value, /stdlib\/math\.runelle/);

  const hGcd = (await client.request('textDocument/hover', {
    textDocument: { uri: spellUri },
    position: posOf(spellSrc, 'gcd(hero'),
  })).result;
  assert.match(hGcd.contents.value, /export fn gcd\(a: Int, b: Int\) -> Int/);
  assert.match(hGcd.contents.value, /Greatest common divisor/i);

  // 2. Real stdlib/json.runelle and stdlib/math.runelle open directly
  const jsonSrc = fs.readFileSync(path.join(REPO_ROOT, 'stdlib/json.runelle'), 'utf8');
  const jsonUri = pathToFileURL(path.join(REPO_ROOT, 'stdlib/json.runelle')).href;
  assert.deepEqual(await client.openDoc(jsonUri, jsonSrc), []);

  const hStepByte = (await client.request('textDocument/hover', {
    textDocument: { uri: jsonUri },
    position: posOf(jsonSrc, 'step_byte(state'),
  })).result;
  assert.match(hStepByte.contents.value, /export fn step_byte\(state: Int, b: Int\) -> Int/);
  assert.match(hStepByte.contents.value, /RFC 8259|streaming validator/i);

  const hModeStride = (await client.request('textDocument/hover', {
    textDocument: { uri: jsonUri },
    position: posOf(jsonSrc, 'MODE_STRIDE)', 0),
  })).result;
  assert.match(hModeStride.contents.value, /const MODE_STRIDE: Int = 262144/);

  const mathSrc = fs.readFileSync(path.join(REPO_ROOT, 'stdlib/math.runelle'), 'utf8');
  const mathUri = pathToFileURL(path.join(REPO_ROOT, 'stdlib/math.runelle')).href;
  assert.deepEqual(await client.openDoc(mathUri, mathSrc), []);

  const hPowState = (await client.request('textDocument/hover', {
    textDocument: { uri: mathUri },
    position: posOf(mathSrc, 'PowState(acc'),
  })).result;
  assert.match(hPowState.contents.value, /struct PowState\(acc: Int, base: Int, exp: Int\)/);

  await client.shutdownAndExit();
});

test('LSP 3.17 completion: dialect keywords, in-scope symbols, all 9 stdlib modules/exports, and dot fields', async () => {
  const client = createStdioClient();
  await client.request('initialize', { capabilities: {} });
  client.notify('initialized', {});

  // 1. Spell dialect keyword priority + in-scope symbols + chained dot field completion
  const spellDoc = [
    'system',
    'rune BASE: Int = 5;',
    'form Core(heat: Int, stability: Int)',
    'form Wand(core: Core, charge: Int)',
    'art boost(w: Wand, bonus: Int) -> Int {',
    '  return w.core.',
    '}',
    '',
  ].join('\n');
  const spellUri = 'file:///ws/comp_spell.runelle';
  await client.openDoc(spellUri, spellDoc);

  // Chained dot completion on `w.core.` -> ONLY Core fields (heat, stability)
  const dotItems = (await client.request('textDocument/completion', {
    textDocument: { uri: spellUri },
    position: { line: 5, character: spellDoc.split('\n')[5].length },
  })).result.items;
  assert.deepEqual(dotItems.map(i => i.label).sort(), ['heat', 'stability']);
  assert.ok(dotItems.every(i => i.kind === 5)); // Field

  // General completion inside spell file: spell keywords prioritized + params + rune + forms
  const spellGeneral = (await client.request('textDocument/completion', {
    textDocument: { uri: spellUri },
    position: { line: 7, character: 0 },
  })).result.items;
  const spellLabels = new Set(spellGeneral.map(i => i.label));
  for (const kw of ['art', 'form', 'rune', 'bind', 'grant', 'access', 'geis']) {
    assert.ok(spellLabels.has(kw), `Spell completion missing keyword ${kw}`);
  }
  assert.ok(spellLabels.has('BASE'));
  assert.ok(spellLabels.has('Wand'));
  assert.ok(spellLabels.has('boost'));
  assert.equal(spellGeneral.find(i => i.label === 'BASE').kind, 21); // Constant
  assert.equal(spellGeneral.find(i => i.label === 'Wand').kind, 22); // Struct
  assert.equal(spellGeneral.find(i => i.label === 'boost').kind, 3); // Function

  // 2. Standard dialect keyword priority
  const stdDoc = 'program\nconst LIMIT: Int = 10;\n\nreturn LIMIT\n';
  const stdUri = 'file:///ws/comp_std.runelle';
  await client.openDoc(stdUri, stdDoc);
  const stdGeneral = (await client.request('textDocument/completion', {
    textDocument: { uri: stdUri },
    position: { line: 2, character: 0 },
  })).result.items;
  const stdLabels = new Set(stdGeneral.map(i => i.label));
  for (const kw of ['fn', 'struct', 'const', 'let', 'export', 'import', 'geis']) {
    assert.ok(stdLabels.has(kw), `Standard completion missing keyword ${kw}`);
  }

  // 3. Stdlib module path completion (`import ` -> all 9 stdlib/*.runelle modules!)
  const impModDoc = 'program\nimport \nreturn 0\n';
  const impUri = 'file:///ws/comp_imp.runelle';
  await client.openDoc(impUri, impModDoc);
  const modItems = (await client.request('textDocument/completion', {
    textDocument: { uri: impUri },
    position: { line: 1, character: 7 },
  })).result.items;
  const expectedStdlib = [
    ['json', 'stdlib/json.runelle'],
    ['csv', 'stdlib/csv.runelle'],
    ['utf8', 'stdlib/utf8.runelle'],
    ['math', 'stdlib/math.runelle'],
    ['signed', 'stdlib/signed.runelle'],
    ['bounds', 'stdlib/bounds.runelle'],
    ['scalar', 'stdlib/scalar.runelle'],
    ['ascii', 'stdlib/ascii.runelle'],
    ['decimal', 'stdlib/decimal.runelle'],
  ];
  for (const [name, file] of expectedStdlib) {
    const found = modItems.find(i => i.label === name);
    assert.ok(found, `Missing stdlib module completion: ${name}`);
    assert.equal(found.kind, 9); // Module
    assert.equal(found.detail, file);
  }

  // 4. Stdlib export completion (`access json.` and `import math.`)
  const impJsonDoc = 'system\naccess json.\nreturn 0\n';
  await client.changeDoc(impUri, impJsonDoc, 2);
  const jsonExports = (await client.request('textDocument/completion', {
    textDocument: { uri: impUri },
    position: { line: 1, character: 12 },
  })).result.items;
  const jsonExportNames = new Set(jsonExports.map(i => i.label));
  for (const fn of ['init_state', 'step_byte', 'finish_state', 'is_error', 'max_depth']) {
    assert.ok(jsonExportNames.has(fn), `Missing json export completion: ${fn}`);
  }
  assert.equal(jsonExports.find(i => i.label === 'step_byte').kind, 3);

  await client.shutdownAndExit();
});

test('LSP 3.17 documentSymbol & workspace/symbol: hierarchical trees on spell+geis, standard, and stdlib', async () => {
  const client = createStdioClient();
  await client.request('initialize', { capabilities: {} });
  client.notify('initialized', {});

  const spellSrc = [
    'system',
    'rune BASE: Int = 7;',
    'form Hero(level: Int, hp: Int)',
    'art kindle(h: Hero) -> Int',
    '  geis lt(0, h.level)',
    '  ensures lt(0, result)',
    '{',
    '  return add(h.level, BASE)',
    '}',
    'return kindle(generate Hero(3, 50))',
  ].join('\n');
  const spellUri = 'file:///ws/syms.runelle';
  assert.deepEqual(await client.openDoc(spellUri, spellSrc), []);

  const docSyms = (await client.request('textDocument/documentSymbol', {
    textDocument: { uri: spellUri },
  })).result;
  assert.equal(docSyms.length, 1);
  const root = docSyms[0];
  assert.equal(root.detail, 'system');
  assertRangeContained(root.range, root.selectionRange, 'root');

  const baseSym = root.children.find(c => c.name === 'BASE');
  assert.equal(baseSym.kind, 14); // Constant
  const heroSym = root.children.find(c => c.name === 'Hero');
  assert.equal(heroSym.kind, 23); // Struct
  assert.deepEqual(heroSym.children.map(c => c.name), ['level', 'hp']);
  const kindleSym = root.children.find(c => c.name === 'kindle');
  assert.equal(kindleSym.kind, 12); // Function
  assert.ok(kindleSym.children.some(c => c.name.startsWith('geis ')));
  assert.ok(kindleSym.children.some(c => c.name.startsWith('ensures ')));

  for (const child of root.children) {
    assertRangeContained(child.range, child.selectionRange, child.name);
    for (const sub of child.children || []) {
      assertRangeContained(sub.range, sub.selectionRange, sub.name);
    }
  }

  // Real stdlib/json.runelle & stdlib/math.runelle document symbols
  const jsonSrc = fs.readFileSync(path.join(REPO_ROOT, 'stdlib/json.runelle'), 'utf8');
  const jsonUri = pathToFileURL(path.join(REPO_ROOT, 'stdlib/json.runelle')).href;
  await client.openDoc(jsonUri, jsonSrc);
  const jsonSyms = (await client.request('textDocument/documentSymbol', {
    textDocument: { uri: jsonUri },
  })).result;
  assert.equal(jsonSyms[0].name, 'json');
  assert.ok(jsonSyms[0].children.some(c => c.name === 'MODE_STRIDE' && c.kind === 14));
  assert.ok(jsonSyms[0].children.some(c => c.name === 'step_byte' && c.kind === 12));

  // workspace/symbol finds both open workspace symbols AND stdlib exports
  const wsHero = (await client.request('workspace/symbol', { query: 'kindle' })).result;
  assert.ok(wsHero.some(s => s.name === 'kindle' && s.location.uri === spellUri));

  const wsIsqrt = (await client.request('workspace/symbol', { query: 'isqrt' })).result;
  assert.ok(wsIsqrt.some(s => s.name === 'isqrt' && s.location.uri.endsWith('stdlib/math.runelle')));

  await client.shutdownAndExit();
});

test('LSP 3.17 definition, references, prepareRename & rename (cross-file + error rejections)', async () => {
  const client = createStdioClient();
  await client.request('initialize', { capabilities: {} });
  client.notify('initialized', {});

  const libUri = 'file:///ws/alchemy.runelle';
  const libSrc = [
    'domain alchemy',
    'export art double(x: Int) -> Int { return add(x, x) }',
  ].join('\n');
  const appUri = 'file:///ws/app.runelle';
  const appSrc = [
    'system',
    'access alchemy.double',
    'access json.step_byte',
    'form Vial(dose: Int)',
    'art brew(v: Vial) -> Int { return add(double(v.dose), step_byte(1, 32)) }',
    'art other(v: Int) -> Int { return add(v, 1) }',
    'return add(brew(generate Vial(4)), other(double(2)))',
  ].join('\n');

  assert.deepEqual(await client.openDoc(libUri, libSrc), []);
  assert.deepEqual(await client.openDoc(appUri, appSrc), []);

  // Definition into workspace domain
  const defDouble = (await client.request('textDocument/definition', {
    textDocument: { uri: appUri },
    position: posOf(appSrc, 'double(v.dose)'),
  })).result;
  assert.equal(defDouble.uri, libUri);
  assert.equal(defDouble.range.start.line, 1);

  // Definition directly into stdlib/json.runelle!
  const defStepByte = (await client.request('textDocument/definition', {
    textDocument: { uri: appUri },
    position: posOf(appSrc, 'step_byte(1'),
  })).result;
  assert.ok(defStepByte.uri.endsWith('stdlib/json.runelle'));
  assert.equal(defStepByte.range.start.line, 137);

  // References across open files (includeDeclaration true vs false)
  const refsWithDecl = (await client.request('textDocument/references', {
    textDocument: { uri: appUri },
    position: posOf(appSrc, 'double(v.dose)'),
    context: { includeDeclaration: true },
  })).result;
  assert.equal(refsWithDecl.length, 4); // decl in alchemy + import + 2 calls in app
  assert.equal(refsWithDecl.filter(r => r.uri === libUri).length, 1);
  assert.equal(refsWithDecl.filter(r => r.uri === appUri).length, 3);

  const refsNoDecl = (await client.request('textDocument/references', {
    textDocument: { uri: appUri },
    position: posOf(appSrc, 'double(v.dose)'),
    context: { includeDeclaration: false },
  })).result;
  assert.equal(refsNoDecl.length, 3);
  assert.ok(refsNoDecl.every(r => r.uri === appUri));

  // Parameter references stay strictly scoped (v in brew != v in other)
  const paramRefs = (await client.request('textDocument/references', {
    textDocument: { uri: appUri },
    position: posOf(appSrc, 'v: Vial'),
    context: { includeDeclaration: true },
  })).result;
  assert.equal(paramRefs.length, 2);
  assert.ok(paramRefs.every(r => r.range.start.line === 4));

  // prepareRename & rename cross-file exported art `double` -> `twiceVal`
  const prep = (await client.request('textDocument/prepareRename', {
    textDocument: { uri: appUri },
    position: posOf(appSrc, 'double(v.dose)'),
  })).result;
  assert.equal(prep.placeholder, 'double');

  const edit = (await client.request('textDocument/rename', {
    textDocument: { uri: appUri },
    position: posOf(appSrc, 'double(v.dose)'),
    newName: 'twiceVal',
  })).result;
  assert.ok(edit.changes[libUri]);
  assert.ok(edit.changes[appUri]);
  const renamedLib = applyTextEdits(libSrc, edit.changes[libUri]);
  const renamedApp = applyTextEdits(appSrc, edit.changes[appUri]);
  assert.match(renamedLib, /export art twiceVal\(x: Int\)/);
  assert.match(renamedApp, /access alchemy\.twiceVal/);
  // Verify renamed program still type-checks cleanly with real Runelle parser!
  const jsonText = fs.readFileSync(path.join(REPO_ROOT, 'stdlib/json.runelle'), 'utf8');
  parse(renamedApp, [renamedLib, jsonText]);

  // Reject keyword rename in prepareRename with LSP ResponseError
  const kwPrep = await client.request('textDocument/prepareRename', {
    textDocument: { uri: appUri },
    position: posOf(appSrc, 'return add(brew'),
  });
  assert.ok(kwPrep.error);
  assert.equal(kwPrep.error.code, -32602);

  // Reject invalid identifier newName & reserved keyword newName & collision with ResponseError
  for (const badName of ['123invalid', '', 'geis', 'fn', 'return', 'add', 'other']) {
    const res = await client.request('textDocument/rename', {
      textDocument: { uri: appUri },
      position: posOf(appSrc, 'brew(v:'),
      newName: badName,
    });
    assert.ok(res.error, `Expected ResponseError for rename to "${badName}"`);
    assert.equal(res.error.code, -32602);
  }

  await client.shutdownAndExit();
});

test('LSP 3.17 formatting: canonical & idempotent on standard, spell+geis, stdlib/math.runelle, and comments', async () => {
  const client = createStdioClient();
  await client.request('initialize', { capabilities: {} });
  client.notify('initialized', {});

  const cases = [
    {
      uri: 'file:///ws/fmt_std.runelle',
      src: 'program\nstruct Point(x:Int,y:Int)\nfn sum(p:Point)->Int{return add(p.x,p.y)}\nreturn sum(Point(1,2))\n',
    },
    {
      uri: 'file:///ws/fmt_spell.runelle',
      src: 'system\nart step(x:Int,i:Int)->Int\ngeis lt(i,9)\n{return add(x,i)}\nreturn repeat(3,0,step)\n',
    },
    {
      uri: 'file:///ws/fmt_comments.runelle',
      src: '// Spell header comment\nsystem\nart addOne(x:Int)->Int { return add(x,1) } // trailing note\nreturn invoke addOne(41)\n',
    },
    {
      uri: 'file:///ws/fmt_math.runelle',
      src: fs.readFileSync(path.join(REPO_ROOT, 'stdlib/math.runelle'), 'utf8'),
    },
  ];

  for (const c of cases) {
    await client.openDoc(c.uri, c.src, 1);
    const edits1 = (await client.request('textDocument/formatting', {
      textDocument: { uri: c.uri },
      options: { tabSize: 2, insertSpaces: true },
    })).result;
    assert.ok(Array.isArray(edits1));
    assert.equal(edits1.length, 1, `Expected formatting edits for ${c.uri}`);
    const formatted = applyTextEdits(c.src, edits1);
    assert.notEqual(formatted, c.src);

    if (c.uri.includes('comments')) {
      assert.ok(formatted.includes('// Spell header comment'));
      assert.ok(formatted.includes('// trailing note'));
    }
    if (c.uri.includes('spell')) {
      assert.ok(formatted.includes('geis lt(i, 9)'));
      assert.ok(formatted.includes('art step(x: Int, i: Int) -> Int'));
    }

    // Idempotency check: formatting the formatted output yields []
    await client.changeDoc(c.uri, formatted, 2);
    const edits2 = (await client.request('textDocument/formatting', {
      textDocument: { uri: c.uri },
      options: { tabSize: 2, insertSpaces: true },
    })).result;
    assert.deepEqual(edits2, [], `Formatter not idempotent for ${c.uri}`);
  }

  await client.shutdownAndExit();
});

test('LSP 3.17 semanticTokens/full: delta decoding across standard, spell+geis, comments, and stdlib', async () => {
  const client = createStdioClient();
  const init = await client.request('initialize', { capabilities: {} });
  const legend = init.result.capabilities.semanticTokensProvider.legend;
  client.notify('initialized', {});

  // 1. Spell + geis + comments + string + numbers + contextual geis identifier
  const spellSrc = [
    '// Spell module test',
    'system strings',
    'rune MAX: Int = 99;',
    'form Hero(level: Int)',
    'art geis(h: Hero) -> String',
    '  geis lt(h.level, MAX)',
    '{',
    '  return "lvl=${MAX}"',
    '}',
    'return invoke geis(generate Hero(42))',
  ].join('\n');
  const spellUri = 'file:///ws/sem_spell.runelle';
  await client.openDoc(spellUri, spellSrc);

  const semSpell = (await client.request('textDocument/semanticTokens/full', {
    textDocument: { uri: spellUri },
  })).result;
  const decoded = decodeSemanticTokens(spellSrc, semSpell.data, legend);

  const findTok = (line, text) => decoded.find(t => t.line === line && t.text === text);
  assert.equal(findTok(0, '// Spell module test')?.type, 'comment');
  assert.equal(findTok(1, 'system')?.type, 'keyword');
  assert.equal(findTok(2, 'rune')?.type, 'keyword');
  assert.equal(findTok(2, 'MAX')?.type, 'variable');
  assert.equal(findTok(2, 'Int')?.type, 'type');
  assert.equal(findTok(2, '99')?.type, 'number');
  assert.equal(findTok(3, 'form')?.type, 'keyword');
  assert.equal(findTok(3, 'Hero')?.type, 'struct');
  // Function literally named `geis` is tagged as `function`, NOT `macro`!
  assert.equal(findTok(4, 'geis')?.type, 'function');
  assert.equal(findTok(4, 'h')?.type, 'parameter');
  assert.equal(findTok(4, '->')?.type, 'operator');
  // Contract clause `geis` is tagged as `macro`!
  assert.equal(findTok(5, 'geis')?.type, 'macro');
  assert.equal(findTok(7, '"lvl=${MAX}"')?.type, 'string');
  assert.equal(findTok(9, '42')?.type, 'number');

  // 2. Real stdlib/json.runelle & stdlib/math.runelle semantic tokens
  for (const rel of ['stdlib/json.runelle', 'stdlib/math.runelle']) {
    const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    const uri = pathToFileURL(path.join(REPO_ROOT, rel)).href;
    await client.openDoc(uri, src);
    const res = (await client.request('textDocument/semanticTokens/full', {
      textDocument: { uri },
    })).result;
    const toks = decodeSemanticTokens(src, res.data, legend);
    assert.ok(toks.length > 50, `Expected rich semantic tokens for ${rel}`);
    assert.equal(toks[0].type, 'keyword');
    assert.equal(toks[0].text, 'module');
    assert.equal(toks[1].type, 'namespace');
  }

  await client.shutdownAndExit();
});

test('LSP 3.17 codeAction: quick fixes for PrivateExport, spell requires->geis, and missing strings', async () => {
  const client = createStdioClient();
  await client.request('initialize', { capabilities: {} });
  client.notify('initialized', {});

  // 1. PrivateExport quick fix inserts `export ` into target module
  const modUri = 'file:///ws/privmod.runelle';
  const modSrc = 'domain privmod\nart secret(x: Int) -> Int { return add(x, 1) }\n';
  const appUri = 'file:///ws/privapp.runelle';
  const appSrc = 'system\naccess privmod.secret\nreturn secret(1)\n';
  await client.openDoc(modUri, modSrc);
  const appDiags = await client.openDoc(appUri, appSrc);
  assert.equal(appDiags[0].code, 'PrivateExport');

  const actions1 = (await client.request('textDocument/codeAction', {
    textDocument: { uri: appUri },
    range: appDiags[0].range,
    context: { diagnostics: appDiags },
  })).result;
  const exportFix = actions1.find(a => a.kind === 'quickfix' && /export/i.test(a.title));
  assert.ok(exportFix, 'Expected PrivateExport quickfix adding export');
  const fixedMod = applyTextEdits(modSrc, exportFix.edit.changes[modUri]);
  assert.match(fixedMod, /export art secret/);
  const recheckApp = client.nextDiagnostics(appUri);
  await client.changeDoc(modUri, fixedMod, 2);
  assert.deepEqual(await recheckApp, []);

  // 2. Spell dialect `requires` -> `geis` quick fix
  const badSpellUri = 'file:///ws/fix_geis.runelle';
  const badSpellSrc = 'system\nart f(x: Int) -> Int requires lt(0, x) { return x }\nreturn f(1)\n';
  const badDiags = await client.openDoc(badSpellUri, badSpellSrc);
  assert.equal(badDiags[0].code, 'Reserved');
  const actions2 = (await client.request('textDocument/codeAction', {
    textDocument: { uri: badSpellUri },
    range: { start: posOf(badSpellSrc, 'requires'), end: posOf(badSpellSrc, 'requires') },
    context: { diagnostics: badDiags },
  })).result;
  const geisFix = actions2.find(a => a.kind === 'quickfix' && /geis/.test(a.title));
  assert.ok(geisFix, 'Expected quickfix replacing requires with geis');
  const fixedSpell = applyTextEdits(badSpellSrc, geisFix.edit.changes[badSpellUri]);
  assert.deepEqual(await client.changeDoc(badSpellUri, fixedSpell, 2), []);

  // 3. Missing `strings` capability quick fix
  const noStrUri = 'file:///ws/fix_str.runelle';
  const noStrSrc = 'program\nreturn "hello"\n';
  const noStrDiags = await client.openDoc(noStrUri, noStrSrc);
  assert.equal(noStrDiags[0].code, 'Syntax');
  const actions3 = (await client.request('textDocument/codeAction', {
    textDocument: { uri: noStrUri },
    range: noStrDiags[0].range,
    context: { diagnostics: noStrDiags },
  })).result;
  const strFix = actions3.find(a => a.kind === 'quickfix' && /strings/.test(a.title));
  assert.ok(strFix, 'Expected quickfix adding strings header flag');
  const fixedStr = applyTextEdits(noStrSrc, strFix.edit.changes[noStrUri]);
  assert.deepEqual(await client.changeDoc(noStrUri, fixedStr, 2), []);

  await client.shutdownAndExit();
});

test('VS Code extension scaffold: valid JSON manifests and compilable TextMate grammar patterns', () => {
  const vscodeDir = path.join(REPO_ROOT, 'editors/vscode');
  const pkg = JSON.parse(fs.readFileSync(path.join(vscodeDir, 'package.json'), 'utf8'));
  const langCfg = JSON.parse(fs.readFileSync(path.join(vscodeDir, 'language-configuration.json'), 'utf8'));
  const grammar = JSON.parse(fs.readFileSync(path.join(vscodeDir, 'syntaxes/runelle.tmLanguage.json'), 'utf8'));

  assert.equal(pkg.contributes.languages[0].id, 'runelle');
  assert.ok(pkg.contributes.languages[0].extensions.includes('.runelle'));
  assert.equal(pkg.contributes.grammars[0].scopeName, 'source.runelle');
  assert.equal(pkg.contributes.configuration.properties['runelle.lsp.serverPath'].default, 'tools/lsp/runelle-lsp.js');
  assert.ok(fs.existsSync(path.join(vscodeDir, pkg.main)));
  assert.ok(fs.existsSync(path.join(vscodeDir, 'README.md')));

  assert.equal(langCfg.comments.lineComment, '//');
  assert.ok(Array.isArray(langCfg.brackets) && langCfg.brackets.length >= 3);
  assert.ok(Array.isArray(langCfg.autoClosingPairs) && langCfg.autoClosingPairs.length >= 4);
  new RegExp(langCfg.wordPattern);
  new RegExp(langCfg.indentationRules.increaseIndentPattern);
  new RegExp(langCfg.indentationRules.decreaseIndentPattern);

  assert.equal(grammar.scopeName, 'source.runelle');

  // Collect & compile every single regex pattern in the TextMate grammar
  const compiledPatterns = [];
  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    for (const key of ['match', 'begin', 'end', 'while']) {
      if (typeof node[key] === 'string') {
        compiledPatterns.push({ key, name: node.name || '', regex: new RegExp(node[key]) });
      }
    }
    if (node.patterns) walk(node.patterns);
    if (node.repository) {
      for (const entry of Object.values(node.repository)) walk(entry);
    }
  }
  walk(grammar);
  assert.ok(compiledPatterns.length >= 20, 'Expected comprehensive TextMate rules');

  // Verify every required standard & spell keyword, type, number, string, and comment matches
  const mustMatch = [
    // Spell dialect
    'system', 'domain', 'art', 'form', 'element', 'rune', 'bind', 'grant', 'access', 'geis', 'generate', 'invoke',
    // Standard dialect
    'program', 'module', 'fn', 'struct', 'enum', 'const', 'let', 'export', 'import', 'impl', 'trait', 'requires', 'ensures',
    // Types, literals, comments
    'Int', 'Bool', 'Bytes', 'String', '42', '-7', '64B', '// comment text', '"hello ${x}"', '->',
  ];
  for (const sample of mustMatch) {
    assert.ok(
      compiledPatterns.some(p => p.regex.test(sample)),
      `TextMate grammar failed to match required token: ${sample}`,
    );
  }
});

test('Adversarial shadowing: references and rename isolate identically-named functions, params, and dual-struct fields', async () => {
  const client = createStdioClient();
  await client.request('initialize', { capabilities: {} });
  client.notify('initialized', {});

  const src = [
    'system',
    'form Flame(level: Int)',
    'form Frost(level: Int)',
    'art chant(x: Int) -> Int { return add(x, 1) }',
    'art speak(chant: Int, a: Flame, b: Frost) -> Int { return add(chant(chant), add(a.level, b.level)) }',
    'return speak(5, generate Flame(2), generate Frost(9))',
  ].join('\n');
  const uri = 'file:///ws/shadow.runelle';
  assert.deepEqual(await client.openDoc(uri, src), []);

  // Renaming function `chant` -> `inc` MUST touch decl + call `chant(...)`, NEVER parameter `chant: Int` or arg `(chant)`!
  const fnEdit = (await client.request('textDocument/rename', {
    textDocument: { uri },
    position: posOf(src, 'chant(x:'),
    newName: 'inc',
  })).result;
  assert.equal(fnEdit.changes[uri].length, 2);
  const renamedFn = applyTextEdits(src, fnEdit.changes[uri]);
  assert.match(renamedFn, /art inc\(x: Int\)/);
  assert.match(renamedFn, /art speak\(chant: Int, a: Flame, b: Frost\) -> Int \{ return add\(inc\(chant\),/);
  parse(renamedFn);

  // Renaming `Flame.level` -> `heat` MUST NOT touch `Frost.level` or `b.level`!
  const fieldEdit = (await client.request('textDocument/rename', {
    textDocument: { uri },
    position: posOf(src, 'level: Int)', 0),
    newName: 'heat',
  })).result;
  assert.equal(fieldEdit.changes[uri].length, 2);
  const renamedField = applyTextEdits(src, fieldEdit.changes[uri]);
  assert.match(renamedField, /form Flame\(heat: Int\)/);
  assert.match(renamedField, /form Frost\(level: Int\)/);
  assert.match(renamedField, /add\(a\.heat, b\.level\)/);
  parse(renamedField);

  await client.shutdownAndExit();
});

test('All 9 stdlib/*.runelle modules + host job: diagnostics, symbols, semanticTokens, hover, and formatting', async () => {
  const client = createStdioClient();
  const init = await client.request('initialize', { capabilities: {} });
  const legend = init.result.capabilities.semanticTokensProvider.legend;
  client.notify('initialized', {});

  const stdlibFiles = [
    'ascii', 'bounds', 'csv', 'decimal', 'json', 'math', 'scalar', 'signed', 'utf8',
  ];
  for (const name of stdlibFiles) {
    const absPath = path.join(REPO_ROOT, 'stdlib', name + '.runelle');
    const src = fs.readFileSync(absPath, 'utf8');
    const uri = pathToFileURL(absPath).href;
    const diags = await client.openDoc(uri, src);
    assert.deepEqual(diags, [], `Expected 0 diagnostics for stdlib/${name}.runelle`);

    const syms = (await client.request('textDocument/documentSymbol', { textDocument: { uri } })).result;
    assert.equal(syms.length, 1);
    assert.equal(syms[0].name, name);
    assert.ok(syms[0].children.length >= 2, `Expected symbols in stdlib/${name}.runelle`);

    const sem = (await client.request('textDocument/semanticTokens/full', { textDocument: { uri } })).result;
    const toks = decodeSemanticTokens(src, sem.data, legend);
    assert.ok(toks.length >= 10);

    // Formatting must never throw; if edits are returned, result must be idempotent
    const edits = (await client.request('textDocument/formatting', {
      textDocument: { uri },
      options: { tabSize: 2, insertSpaces: true },
    })).result;
    assert.ok(Array.isArray(edits));
    if (edits.length > 0) {
      const formatted = applyTextEdits(src, edits);
      await client.changeDoc(uri, formatted, 2);
      const secondEdits = (await client.request('textDocument/formatting', {
        textDocument: { uri },
        options: { tabSize: 2, insertSpaces: true },
      })).result;
      assert.deepEqual(secondEdits, [], `Expected idempotent formatting for stdlib/${name}.runelle`);
    }
  }

  // Host job support (`examples/system/greet.runelle`)
  const greetSrc = fs.readFileSync(path.join(REPO_ROOT, 'examples/system/greet.runelle'), 'utf8');
  const greetUri = 'file:///ws/greet.runelle';
  assert.deepEqual(await client.openDoc(greetUri, greetSrc), []);
  const hBind = (await client.request('textDocument/hover', {
    textDocument: { uri: greetUri },
    position: posOf(greetSrc, 'bind '),
  })).result;
  assert.match(hBind.contents.value, /bind.*let/i);
  const jobSyms = (await client.request('textDocument/documentSymbol', { textDocument: { uri: greetUri } })).result;
  assert.equal(jobSyms[0].name, 'greet');
  assert.ok(jobSyms[0].children.some(c => c.name === 'greeting'));
  const greetRefs = (await client.request('textDocument/references', {
    textDocument: { uri: greetUri },
    position: posOf(greetSrc, 'greeting ='),
    context: { includeDeclaration: true },
  })).result;
  assert.equal(greetRefs.length, 2);

  await client.shutdownAndExit();
});

test('Legacy tools/lsp/bin.js remains 100% functional over stdio alongside production server', async () => {
  const client = createStdioClient(LEGACY_BIN);
  const init = await client.request('initialize', { capabilities: {} });
  assert.equal(init.result.capabilities.definitionProvider, true);
  assert.equal(init.result.capabilities.documentFormattingProvider, undefined);
  client.notify('initialized', {});
  const diags = await client.openDoc('file:///legacy/ok.runelle', 'system\nreturn add(20, 22)\n');
  assert.deepEqual(diags, []);
  await client.shutdownAndExit();
});
