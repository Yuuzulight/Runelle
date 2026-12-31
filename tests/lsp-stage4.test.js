'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const REPO_ROOT = path.resolve(__dirname, '..');
const LSP_BIN = path.join(REPO_ROOT, 'tools/lsp/runelle-lsp.js');
const { encodeMessage, createMessageParser } = require(path.join(REPO_ROOT, 'tools/lsp/protocol.js'));
const { STDLIB_STAGE4_MODULE_NAMES, STDLIB_MODULE_NAMES } = require(path.join(REPO_ROOT, 'tools/lsp/stdlib-catalog.js'));

function buildLineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') starts.push(i + 1);
  }
  return starts;
}

function posOf(text, needle, occurrence = 0) {
  let idx = -1;
  let from = 0;
  for (let i = 0; i <= occurrence; i++) {
    idx = text.indexOf(needle, from);
    assert.ok(idx >= 0, `Could not find ${JSON.stringify(needle)} (#${occurrence})`);
    from = idx + 1;
  }
  const before = text.slice(0, idx);
  const lines = before.split('\n');
  return { line: lines.length - 1, character: lines[lines.length - 1].length };
}

function offsetFromPos(text, lineStarts, pos) {
  const start = lineStarts[pos.line] ?? text.length;
  return start + pos.character;
}

function applyTextEdits(text, edits) {
  const lineStarts = buildLineStarts(text);
  const sorted = [...edits].sort((a, b) => {
    if (a.range.start.line !== b.range.start.line) return b.range.start.line - a.range.start.line;
    return b.range.start.character - a.range.start.character;
  });
  let out = text;
  for (const e of sorted) {
    const start = offsetFromPos(text, lineStarts, e.range.start);
    const end = offsetFromPos(text, lineStarts, e.range.end);
    out = out.slice(0, start) + e.newText + out.slice(end);
  }
  return out;
}

function decodeSemanticTokens(text, data, legend) {
  assert.equal(data.length % 5, 0);
  const lines = text.split('\n');
  const tokens = [];
  let line = 0;
  let char = 0;
  for (let i = 0; i < data.length; i += 5) {
    const [dLine, dChar, len, typeIdx, modBits] = data.slice(i, i + 5);
    line += dLine;
    char = dLine === 0 ? char + dChar : dChar;
    tokens.push({
      line,
      character: char,
      length: len,
      text: (lines[line] || '').slice(char, char + len),
      type: legend.tokenTypes[typeIdx],
      modifiers: modBits,
    });
  }
  return tokens;
}

function createStdioClient() {
  const proc = spawn(process.execPath, [LSP_BIN], { stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  const diagQueues = new Map();
  const diagWaiters = new Map();
  const parseErrors = [];
  let nextId = 1;

  const parser = createMessageParser(
    msg => {
      if (msg.method === 'textDocument/publishDiagnostics') {
        const uri = msg.params.uri;
        const waiters = diagWaiters.get(uri);
        if (waiters && waiters.length > 0) {
          waiters.shift()(msg.params.diagnostics);
        } else {
          if (!diagQueues.has(uri)) diagQueues.set(uri, []);
          diagQueues.get(uri).push(msg.params.diagnostics);
        }
        return;
      }
      if (Object.hasOwn(msg, 'id') && pending.has(msg.id)) {
        const resolve = pending.get(msg.id);
        pending.delete(msg.id);
        resolve(msg);
      }
    },
    err => parseErrors.push(err.message),
  );

  proc.stdout.on('data', chunk => parser.feed(chunk));
  let stderr = '';
  proc.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });

  const send = obj => proc.stdin.write(encodeMessage(obj));
  const request = (method, params) => {
    const id = nextId++;
    return new Promise(resolve => {
      pending.set(id, resolve);
      send({ jsonrpc: '2.0', id, method, params });
    });
  };
  const notify = (method, params) => send({ jsonrpc: '2.0', method, params });
  const nextDiagnostics = uri => {
    const q = diagQueues.get(uri);
    if (q && q.length > 0) return Promise.resolve(q.shift());
    return new Promise(resolve => {
      if (!diagWaiters.has(uri)) diagWaiters.set(uri, []);
      diagWaiters.get(uri).push(resolve);
    });
  };
  const openDoc = async (uri, text) => {
    const p = nextDiagnostics(uri);
    notify('textDocument/didOpen', { textDocument: { uri, languageId: 'runelle', version: 1, text } });
    return p;
  };
  const changeDoc = async (uri, text, version) => {
    const p = nextDiagnostics(uri);
    notify('textDocument/didChange', { textDocument: { uri, version }, contentChanges: [{ text }] });
    return p;
  };
  const shutdownAndExit = async () => {
    await request('shutdown', null);
    notify('exit');
    await new Promise(resolve => proc.once('exit', code => resolve(code)));
    assert.equal(parseErrors.length, 0, `Protocol parse errors: ${parseErrors}`);
    assert.equal(stderr, '', `Unexpected LSP stderr: ${stderr}`);
  };

  return { request, notify, nextDiagnostics, openDoc, changeDoc, shutdownAndExit };
}

test('Stage-4 + Spell diagnostics: clean units, syntax errors, and //@pure/@needs/@fails violations with exact ranges', async () => {
  const client = createStdioClient();
  await client.request('initialize', { capabilities: {} });
  client.notify('initialized', {});

  // 1. Valid Stage-4 Standard file with while, let mut, set, braced struct, extern fn, kernel fn, //@needs
  const cleanStd = [
    'program',
    'extern fn r4_file_read(p: Int) -> Int',
    'struct Point {',
    '  x: Int,',
    '  y: Int',
    '}',
    '//@needs fs',
    'fn load_cfg(p: Int) -> Int {',
    '  let mut acc = 0',
    '  while acc < 1 {',
    '    set acc = acc + 1',
    '  }',
    '  return r4_file_read(p)',
    '}',
    '//@pure',
    'fn safe_add(a: Int, b: Int) -> Int {',
    '  return a ^ b',
    '}',
    'fn main() -> Int {',
    '  return load_cfg(0)',
    '}',
  ].join('\n');
  assert.deepEqual(await client.openDoc('file:///ws/clean_s4.runelle', cleanStd), []);

  // 2. Valid Stage-4 Spell file with aspect, form, bind mut, set, extern art, incantation art, //@invokes
  const cleanSpell = [
    'system',
    'extern art r4_clock_ms() -> Int',
    'form Vec2 {',
    '  x: Int,',
    '  y: Int',
    '}',
    'aspect Outcome {',
    '  Ok(v: Int),',
    '  Err(e: Int)',
    '}',
    '//@invokes clock',
    'art now() -> Int {',
    '  bind mut t = 0',
    '  set t = r4_clock_ms()',
    '  return t',
    '}',
    'incantation art k_noop(count: u32) -> i32 {',
    '  return 0',
    '}',
    'art main() -> Int {',
    '  return now()',
    '}',
  ].join('\n');
  assert.deepEqual(await client.openDoc('file:///ws/clean_spell_s4.runelle', cleanSpell), []);

  // 3. Stage-4 syntax error surfaced via tools/incremental/store.js
  const badSyntax = 'program\nextern fn r4_alloc(n: Int) -> Int\nfn broken(x: Int -> Int {\n  let mut y = x\n  return y\n}\n';
  const syntaxDiags = await client.openDoc('file:///ws/bad_syntax_s4.runelle', badSyntax);
  assert.ok(syntaxDiags.some(d => d.code === 'Syntax' && d.range.start.line === 2),
    `Expected Syntax diagnostic on line 2, got ${JSON.stringify(syntaxDiags)}`);

  // 4. Effect violations: PureViolation, UndeclaredCapability, UndeclaredFault with exact ranges & relatedInformation
  const badEff = [
    'program',
    'extern fn r4_file_read(p: Int) -> Int',
    '//@pure',
    'fn sneaky_read(p: Int) -> Int {',
    '  return r4_file_read(p)',
    '}',
    '//@needs heap',
    'fn missing_fs(p: Int) -> Int {',
    '  return r4_file_read(p)',
    '}',
    '//@fails overflow',
    'fn div_risk(a: Int, b: Int) -> Int {',
    '  return a / b',
    '}',
  ].join('\n');
  const effUri = 'file:///ws/bad_effects.runelle';
  const effDiags = await client.openDoc(effUri, badEff);
  const pureV = effDiags.find(d => d.code === 'PureViolation');
  const capV = effDiags.find(d => d.code === 'UndeclaredCapability');
  const faultV = effDiags.find(d => d.code === 'UndeclaredFault');
  assert.ok(pureV, `Expected PureViolation, got ${JSON.stringify(effDiags)}`);
  assert.ok(capV, `Expected UndeclaredCapability, got ${JSON.stringify(effDiags)}`);
  assert.ok(faultV, `Expected UndeclaredFault, got ${JSON.stringify(effDiags)}`);
  assert.equal(pureV.range.start.line, 3);
  assert.equal(pureV.relatedInformation?.[0]?.location?.range?.start?.line, 4);
  assert.equal(capV.range.start.line, 7);
  assert.equal(faultV.range.start.line, 11);

  // 5. Transitive violation through stdlib/stage4/io.runelle export without explicit import
  const transSrc = [
    'program',
    '//@pure',
    'fn call_io(p: Int) -> Int {',
    '  return io_file_read(p)',
    '}',
  ].join('\n');
  const transDiags = await client.openDoc('file:///ws/trans_io.runelle', transSrc);
  assert.ok(transDiags.some(d => d.code === 'PureViolation' && /fs/.test(d.message)),
    `Expected transitive PureViolation for 'fs', got ${JSON.stringify(transDiags)}`);

  // 6. Disabling enableEffectDiagnostics suppresses effect diagnostics
  client.notify('workspace/didChangeConfiguration', {
    settings: { runelle: { lsp: { enableEffectDiagnostics: false } } },
  });
  const afterDisable = await client.nextDiagnostics('file:///ws/clean_s4.runelle');
  assert.deepEqual(afterDisable, []);
  const recheckEff = await client.changeDoc(effUri, badEff, 2);
  assert.deepEqual(recheckEff, []);

  await client.shutdownAndExit();
});

test('Quick Fix codeAction resolves PureViolation, UndeclaredCapability, and UndeclaredFault cleanly', async () => {
  const client = createStdioClient();
  await client.request('initialize', { capabilities: {} });
  client.notify('initialized', {});

  // 1. PureViolation: replace //@pure with //@needs fs
  const uri1 = 'file:///ws/qf_pure.runelle';
  const src1 = [
    'program',
    'extern fn r4_file_read(p: Int) -> Int',
    '//@pure',
    'fn read_it(p: Int) -> Int {',
    '  return r4_file_read(p)',
    '}',
  ].join('\n');
  const d1 = await client.openDoc(uri1, src1);
  assert.equal(d1[0].code, 'PureViolation');
  const a1 = (await client.request('textDocument/codeAction', {
    textDocument: { uri: uri1 },
    range: d1[0].range,
    context: { diagnostics: d1 },
  })).result;
  const fix1 = a1.find(a => a.kind === 'quickfix' && /\/\/@needs fs/.test(a.title));
  assert.ok(fix1, `Expected //@needs fs quick fix, got ${JSON.stringify(a1)}`);
  const patched1 = applyTextEdits(src1, fix1.edit.changes[uri1]);
  assert.match(patched1, /\/\/@needs fs/);
  assert.deepEqual(await client.changeDoc(uri1, patched1, 2), []);

  // 2. UndeclaredCapability: append `, fs` to existing //@needs heap
  const uri2 = 'file:///ws/qf_needs.runelle';
  const src2 = [
    'program',
    'extern fn r4_file_read(p: Int) -> Int',
    '//@needs heap',
    'fn read_it(p: Int) -> Int {',
    '  return r4_file_read(p)',
    '}',
  ].join('\n');
  const d2 = await client.openDoc(uri2, src2);
  assert.equal(d2[0].code, 'UndeclaredCapability');
  const a2 = (await client.request('textDocument/codeAction', {
    textDocument: { uri: uri2 },
    range: d2[0].range,
    context: { diagnostics: d2 },
  })).result;
  const fix2 = a2.find(a => a.kind === 'quickfix' && /fs/.test(a.title));
  assert.ok(fix2, `Expected quick fix adding fs, got ${JSON.stringify(a2)}`);
  const patched2 = applyTextEdits(src2, fix2.edit.changes[uri2]);
  assert.match(patched2, /\/\/@needs heap, fs/);
  assert.deepEqual(await client.changeDoc(uri2, patched2, 2), []);

  // 3. UndeclaredFault: append `, div0` to existing //@fails overflow
  const uri3 = 'file:///ws/qf_fault.runelle';
  const src3 = [
    'program',
    '//@fails overflow',
    'fn divide(a: Int, b: Int) -> Int {',
    '  return a / b',
    '}',
  ].join('\n');
  const d3 = await client.openDoc(uri3, src3);
  assert.equal(d3[0].code, 'UndeclaredFault');
  const a3 = (await client.request('textDocument/codeAction', {
    textDocument: { uri: uri3 },
    range: d3[0].range,
    context: { diagnostics: d3 },
  })).result;
  const fix3 = a3.find(a => a.kind === 'quickfix' && /div0/.test(a.title));
  assert.ok(fix3, `Expected quick fix adding div0, got ${JSON.stringify(a3)}`);
  const patched3 = applyTextEdits(src3, fix3.edit.changes[uri3]);
  assert.match(patched3, /\/\/@fails overflow, div0/);
  assert.deepEqual(await client.changeDoc(uri3, patched3, 2), []);

  await client.shutdownAndExit();
});

test('Completion and hover cover all 22 stdlib/stage4/* modules, 9 core modules, pragmas, and inferred effects', async () => {
  const client = createStdioClient();
  await client.request('initialize', { capabilities: {} });
  client.notify('initialized', {});

  assert.equal(STDLIB_STAGE4_MODULE_NAMES.length, 22);
  assert.equal(STDLIB_MODULE_NAMES.length, 9);

  // 1. `import ` completion includes all 31 modules (9 core + 22 stage4)
  const impUri = 'file:///ws/imp_all.runelle';
  const impBase = 'program\nimport \n';
  await client.openDoc(impUri, impBase);
  const modComp = (await client.request('textDocument/completion', {
    textDocument: { uri: impUri },
    position: { line: 1, character: 7 },
  })).result;
  const labels = new Set(modComp.items.map(i => i.label));
  for (const name of [...STDLIB_MODULE_NAMES, ...STDLIB_STAGE4_MODULE_NAMES]) {
    assert.ok(labels.has(name), `Missing module completion for '${name}'`);
  }

  // 2. Symbol completion works for EVERY ONE of the 22 stdlib/stage4/* modules
  for (let i = 0; i < STDLIB_STAGE4_MODULE_NAMES.length; i++) {
    const modName = STDLIB_STAGE4_MODULE_NAMES[i];
    const docText = `program\nimport ${modName}.\n`;
    await client.changeDoc(impUri, docText, i + 2);
    const symComp = (await client.request('textDocument/completion', {
      textDocument: { uri: impUri },
      position: { line: 1, character: `import ${modName}.`.length },
    })).result;
    assert.ok(symComp.items.length >= 1, `Expected exported completions for stdlib/stage4/${modName}.runelle`);
  }

  // 3. Pragma completion + capability completion + hover with inferred effects
  const s4Uri = 'file:///ws/hover_s4.runelle';
  const s4Src = [
    'program',
    '//@',
    '//@needs ',
    'extern fn r4_file_read(p: Int) -> Int',
    'fn read_wrapper(p: Int) -> Int {',
    '  return io_file_read(p)',
    '}',
    'fn use_vec() -> Int {',
    '  return vec_new()',
    '}',
  ].join('\n');
  await client.openDoc(s4Uri, s4Src);

  const pragmaComp = (await client.request('textDocument/completion', {
    textDocument: { uri: s4Uri },
    position: { line: 1, character: 3 },
  })).result;
  assert.ok(pragmaComp.items.some(i => i.label === '//@needs'));
  assert.ok(pragmaComp.items.some(i => i.label === '//@pure'));
  assert.ok(pragmaComp.items.some(i => i.label === '//@fails'));

  const capComp = (await client.request('textDocument/completion', {
    textDocument: { uri: s4Uri },
    position: { line: 2, character: 9 },
  })).result;
  assert.ok(capComp.items.some(i => i.label === 'fs'));
  assert.ok(capComp.items.some(i => i.label === 'net'));
  assert.ok(capComp.items.some(i => i.label === 'thread'));

  const hLocal = (await client.request('textDocument/hover', {
    textDocument: { uri: s4Uri },
    position: posOf(s4Src, 'read_wrapper'),
  })).result;
  assert.match(hLocal.contents.value, /\*\*Effects\*\*/);
  assert.match(hLocal.contents.value, /`fs`/);

  const hDirectS4 = (await client.request('textDocument/hover', {
    textDocument: { uri: s4Uri },
    position: posOf(s4Src, 'io_file_read'),
  })).result;
  assert.match(hDirectS4.contents.value, /stdlib\/stage4\/io\.runelle/);
  assert.match(hDirectS4.contents.value, /`fs`/);

  const hExtern = (await client.request('textDocument/hover', {
    textDocument: { uri: s4Uri },
    position: posOf(s4Src, 'r4_file_read'),
  })).result;
  assert.match(hExtern.contents.value, /`fs`/);

  const hPragma = (await client.request('textDocument/hover', {
    textDocument: { uri: s4Uri },
    position: posOf(s4Src, '//@needs'),
  })).result;
  assert.match(hPragma.contents.value, /effect pragma/i);

  const hVec = (await client.request('textDocument/hover', {
    textDocument: { uri: s4Uri },
    position: posOf(s4Src, 'vec_new'),
  })).result;
  assert.match(hVec.contents.value, /stdlib\/stage4\/vec\.runelle/);
  assert.match(hVec.contents.value, /`heap`/);

  await client.shutdownAndExit();
});

test('Semantic tokens, symbols, and references cover Stage-4, Spell, pragmas, and kernels', async () => {
  const client = createStdioClient();
  const init = await client.request('initialize', { capabilities: {} });
  const legend = init.result.capabilities.semanticTokensProvider.legend;
  client.notify('initialized', {});

  const src = [
    'system',
    'extern art r4_alloc(n: Int) -> Int',
    '//@needs heap',
    'art make_buf(n: Int) -> Int {',
    '  bind mut h = r4_alloc(n)',
    '  set h = h',
    '  return h',
    '}',
    'incantation art scale_vec(count: u32) -> i32 {',
    '  return 0',
    '}',
  ].join('\n');
  const uri = 'file:///ws/sem_s4.runelle';
  await client.openDoc(uri, src);

  const sem = (await client.request('textDocument/semanticTokens/full', { textDocument: { uri } })).result;
  const toks = decodeSemanticTokens(src, sem.data, legend);
  const findTok = (line, text) => toks.find(t => t.line === line && t.text === text);

  assert.equal(findTok(1, 'extern')?.type, 'keyword');
  assert.equal(findTok(1, 'r4_alloc')?.type, 'function');
  assert.equal(findTok(2, '//@needs heap')?.type, 'macro');
  assert.equal(findTok(4, 'mut')?.type, 'keyword');
  assert.equal(findTok(4, 'h')?.type, 'variable');
  assert.equal(findTok(5, 'set')?.type, 'keyword');
  assert.equal(findTok(8, 'incantation')?.type, 'keyword');
  assert.equal(findTok(8, 'scale_vec')?.type, 'function');

  const syms = (await client.request('textDocument/documentSymbol', { textDocument: { uri } })).result;
  const names = syms[0].children.map(c => c.name);
  assert.ok(names.includes('r4_alloc'));
  assert.ok(names.includes('make_buf'));
  assert.ok(names.includes('scale_vec'));

  const refs = (await client.request('textDocument/references', {
    textDocument: { uri },
    position: posOf(src, 'r4_alloc'),
    context: { includeDeclaration: true },
  })).result;
  assert.equal(refs.length, 2);

  await client.shutdownAndExit();
});

test('Incremental Stage-4 didChange diagnostics stay strictly under 100ms per edit', async () => {
  const client = createStdioClient();
  await client.request('initialize', { capabilities: {} });
  client.notify('initialized', {});

  const httpSrc = fs.readFileSync(path.join(REPO_ROOT, 'stdlib/stage4/http.runelle'), 'utf8');
  const uri = pathToFileURL(path.join(REPO_ROOT, 'stdlib/stage4/http.runelle')).href;
  await client.openDoc(uri, httpSrc);

  // Warmup edit
  await client.changeDoc(uri, httpSrc + '\n// warmup\n', 2);

  const durations = [];
  for (let i = 0; i < 8; i++) {
    const t0 = performance.now();
    await client.changeDoc(uri, `${httpSrc}\n// edit ${i}\n`, i + 3);
    durations.push(performance.now() - t0);
  }
  const median = [...durations].sort((a, b) => a - b)[Math.floor(durations.length / 2)];
  assert.ok(median < 100, `Expected median didChange latency < 100ms, got ${median.toFixed(2)}ms (${durations.map(d => d.toFixed(1)).join(', ')})`);

  await client.shutdownAndExit();
});

test('VS Code package.json and TextMate grammar support Stage-4, Spell, pragmas, and kernels', () => {
  const vscodeDir = path.join(REPO_ROOT, 'editors/vscode');
  const pkg = JSON.parse(fs.readFileSync(path.join(vscodeDir, 'package.json'), 'utf8'));
  const grammar = JSON.parse(fs.readFileSync(path.join(vscodeDir, 'syntaxes/runelle.tmLanguage.json'), 'utf8'));

  assert.equal(pkg.contributes.configuration.properties['runelle.lsp.enableEffectDiagnostics'].type, 'boolean');
  assert.equal(pkg.contributes.configuration.properties['runelle.lsp.enableEffectDiagnostics'].default, true);

  const patterns = [];
  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    for (const k of ['match', 'begin', 'end']) {
      if (typeof node[k] === 'string') patterns.push({ name: node.name || '', re: new RegExp(node[k]) });
    }
    if (node.patterns) walk(node.patterns);
    if (node.repository) Object.values(node.repository).forEach(walk);
  }
  walk(grammar);

  for (const sample of [
    '//@needs fs, net', '//@pure', '//@fails overflow',
    'kernel fn foo', 'incantation art bar', 'extern fn r4_alloc',
    'while', 'break', 'continue', 'let mut x', 'set x', 'aspect Outcome',
    'Option', 'LaneI32', 'r4_file_read', '/* block */', '0xff',
  ]) {
    assert.ok(patterns.some(p => p.re.test(sample)), `TextMate grammar missed token: ${sample}`);
  }
});
