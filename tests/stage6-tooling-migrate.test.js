'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const LSP_BIN = path.join(REPO_ROOT, 'tools/lsp/runelle-lsp.js');
const MIGRATE_V2_BIN = path.join(REPO_ROOT, 'tools/stage6/migrate-v2.js');
const FORMAT_BIN = path.join(REPO_ROOT, 'tools/format/index.js');
const { encodeMessage, createMessageParser } = require(path.join(REPO_ROOT, 'tools/lsp/protocol.js'));
const { format, formatStage6, isStage6Source } = require(FORMAT_BIN);
const { migrateSourceV2 } = require(MIGRATE_V2_BIN);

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

function applyTextEdits(text, edits) {
  const lineStarts = buildLineStarts(text);
  const sorted = [...edits].sort((a, b) => {
    if (a.range.start.line !== b.range.start.line) return b.range.start.line - a.range.start.line;
    return b.range.start.character - a.range.start.character;
  });
  let out = text;
  for (const e of sorted) {
    const start = (lineStarts[e.range.start.line] ?? text.length) + e.range.start.character;
    const end = (lineStarts[e.range.end.line] ?? text.length) + e.range.end.character;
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

function createStdioClient(t) {
  const native = process.env.RUNELLE2_LSP_BIN;
  const proc = spawn(native || process.execPath, native ? ['--stdio'] : [LSP_BIN], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  if (t && typeof t.after === 'function') {
    t.after(() => {
      if (proc.exitCode === null) proc.kill();
    });
  }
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

  return { request, notify, openDoc, changeDoc, shutdownAndExit };
}

const STAGE6_STANDARD_SAMPLE = [
  'program',
  'const SCALE: i64 = 10i64',
  'struct Box<T> {',
  '  val: T,',
  '}',
  'struct Alpha {',
  '  v: i64,',
  '  weight: f64,',
  '}',
  'enum Res {',
  '  Ok(i64),',
  '  Err(i64),',
  '}',
  'service Bias {',
  '  fn delta() -> i64',
  '}',
  'trait Metric {',
  '  fn score(self) -> i64',
  '}',
  'impl Alpha {',
  '  fn make(v: i64) -> Alpha {',
  '    return Alpha { v: v, weight: 1.5 }',
  '  }',
  '  fn scale(self, k: i64) -> Alpha {',
  '    return Alpha { v: self.v * k, weight: self.weight }',
  '  }',
  '}',
  'impl Metric for Alpha {',
  '  fn score(self) -> i64 {',
  '    return self.v + SCALE',
  '  }',
  '}',
  'extern fn r6_alloc(bytes: u64) -> Handle',
  'extern fn r6_free(h: Handle) -> i64',
  'extern fn r6_file_read(path: str) -> Handle',
  'extern fn r6_print_str(s: str) -> i64',
  'extern fn r6_print_i64(v: i64) -> i64',
  'extern fn r6_thread_spawn(fn_ptr: u64, arg: i64) -> Handle',
  'fn bias_ten() -> i64 {',
  '  return 10i64',
  '}',
  'fn simd_demo(a: f64, b: f64, c: f32) -> f64 {',
  '  let va: v2f64 = v2f64_make(a, b)',
  '  let vb: v2f64 = v2f64_splat(2.0)',
  '  let vc: v2f64 = v2f64_sqrt(va * vb)',
  '  let s2: f64 = v2f64_hsum(vc) + v2f64_lo(vc) + v2f64_hi(vc)',
  '  let vf: v4f32 = v4f32_make(c, c, c, c)',
  '  let vs: v4f32 = v4f32_sqrt(vf + v4f32_splat(1.0f32))',
  '  let s4: f32 = v4f32_hsum(vs)',
  '  return s2 + f64_from_f32(s4)',
  '}',
  'fn apply_fn(f: fn(i64) -> i64, x: i64) -> i64 {',
  '  return f(x)',
  '}',
  'fn apply_cl(f: Fn(i64) -> i64, x: i64) -> i64 {',
  '  return f(x)',
  '}',
  'fn main() -> i64 {',
  '  let flag: Bool = true',
  '  let small: i32 = i32(3i64)',
  '  let tag: str = "stage6"',
  '  let owned: String = "ready"',
  '  let h: Handle = r6_alloc(32u64)',
  '  geis(flag)',
  '  tether h as p, n {',
  '    ptr_set8(p, 0u64, n, 65i64)',
  '    let b0: i64 = ptr_get8(p, 0u64, n)',
  '    ptr_set64(p, 1u64, n / 8u64, b0 + i64(small))',
  '    let w1: i64 = ptr_get64(p, 1u64, n / 8u64)',
  '    ptr_setf64(p, 2u64, n / 8u64, simd_demo(4.0, 9.0, 3.0f32))',
  '    let f2: f64 = ptr_getf64(p, 2u64, n / 8u64)',
  '    r6_print_i64(w1 + i64_from_f64(f2))',
  '  }',
  '  provide Bias { delta: bias_ten } {',
  '    let r: Res = Res::Ok(Bias::delta())',
  '    let v: i64 = match r {',
  '      Res::Ok(x) => x,',
  '      Res::Err(e) => -e,',
  '    }',
  '    let cl: Fn(i64) -> i64 = |x: i64| -> i64 { x + v }',
  '    let a: Alpha = Alpha::make(5i64).scale(2i64)',
  '    r6_print_i64(apply_cl(cl, a.score()) + apply_fn(bias_ten, 0i64))',
  '  }',
  '  r6_print_str(tag)',
  '  r6_print_str(owned)',
  '  r6_free(h)',
  '  return 0i64',
  '}',
].join('\n');

const STAGE6_SPELL_SAMPLE = [
  'spell',
  'rune base_bonus: i64 = 7i64',
  'form Beta {',
  '  w: i64,',
  '}',
  'element Mana {',
  '  Fire(i64),',
  '  Ice(i64),',
  '  Void,',
  '}',
  'foundation Oracle {',
  '  art pulse() -> i64',
  '}',
  'trait Metric {',
  '  art score(self) -> i64',
  '}',
  'grant Metric for Beta {',
  '  art score(self) -> i64 {',
  '    return self.w + base_bonus',
  '  }',
  '}',
  'extern art r6_alloc(bytes: u64) -> Handle',
  'extern art r6_free(h: Handle) -> i64',
  'art oracle_nine() -> i64 {',
  '  return 9i64',
  '}',
  'art eval_mana(m: Mana) -> i64 {',
  '  return match m {',
  '    Mana::Fire(v) => v * 3i64,',
  '    Ice(v) => v * 2i64,',
  '    Void => 1i64,',
  '  }',
  '}',
  'art main() -> i64 {',
  '  bind h: Handle = r6_alloc(16u64)',
  '  ward(true)',
  '  anchor h as p, n {',
  '    ptr_set64(p, 0u64, n / 8u64, eval_mana(Mana::Fire(4i64)))',
  '    bind got: i64 = ptr_get64(p, 0u64, n / 8u64)',
  '    ward(got > 0i64)',
  '  }',
  '  channel Oracle { pulse: oracle_nine } {',
  '    bind b: Beta = Beta { w: Oracle::pulse() }',
  '    ward(b.score() > 0i64)',
  '  }',
  '  r6_free(h)',
  '  return 0i64',
  '}',
].join('\n');

test('1. Stage-6 LSP diagnostics: clean Standard+Spell, syntax/tether/match/service errors, and r6_* effect Quick Fixes', async t => {
  const client = createStdioClient(t);
  const init = await client.request('initialize', { capabilities: {} });
  assert.equal(init.result.serverInfo.name, 'runelle-lsp');
  client.notify('initialized', {});

  // Clean Stage-6c Standard & Spell programs -> 0 diagnostics
  assert.deepEqual(await client.openDoc('file:///ws/s6_std.runelle', STAGE6_STANDARD_SAMPLE), []);
  assert.deepEqual(await client.openDoc('file:///ws/s6_spell.runelle', STAGE6_SPELL_SAMPLE), []);

  // Syntax error: missing `)` in fn parameter list + unbalanced `{`
  const badSyntax = [
    'program',
    'fn broken(x: i64 -> i64 {',
    '  return x + 1i64',
    '}',
  ].join('\n');
  const synDiags = await client.openDoc('file:///ws/s6_bad_syn.runelle', badSyntax);
  assert.ok(synDiags.some(d => d.code === 'Syntax' && d.range.start.line === 1),
    `Expected Syntax error on line 1, got ${JSON.stringify(synDiags)}`);

  // Broken tether missing `as`
  const badTether = [
    'program',
    'extern fn r6_alloc(bytes: u64) -> Handle',
    'fn f(h: Handle) -> i64 {',
    '  tether h {',
    '    return 1i64',
    '  }',
    '  return 0i64',
    '}',
  ].join('\n');
  const tetherDiags = await client.openDoc('file:///ws/s6_bad_tether.runelle', badTether);
  assert.ok(tetherDiags.some(d => d.code === 'Syntax' && /as/.test(d.message) && d.range.start.line === 3),
    `Expected tether 'as' diagnostic, got ${JSON.stringify(tetherDiags)}`);

  // Non-exhaustive match on local enum
  const badMatch = [
    'program',
    'enum Color { Red, Green, Blue }',
    'fn classify(c: Color) -> i64 {',
    '  return match c {',
    '    Color::Red => 1i64,',
    '    Color::Green => 2i64,',
    '  }',
    '}',
  ].join('\n');
  const matchDiags = await client.openDoc('file:///ws/s6_bad_match.runelle', badMatch);
  assert.ok(matchDiags.some(d => d.code === 'NonExhaustiveMatch' && /Blue/.test(d.message)),
    `Expected NonExhaustiveMatch mentioning Blue, got ${JSON.stringify(matchDiags)}`);

  // Unknown service operation in provide
  const badSvc = [
    'program',
    'service Clock { fn now() -> u64 }',
    'fn tick() -> u64 { return 1u64 }',
    'fn main() -> i64 {',
    '  provide Clock { bogus: tick } {',
    '    return 0i64',
    '  }',
    '  return 0i64',
    '}',
  ].join('\n');
  const svcDiags = await client.openDoc('file:///ws/s6_bad_svc.runelle', badSvc);
  assert.ok(svcDiags.some(d => d.code === 'UnknownServiceOp' && /bogus/.test(d.message)),
    `Expected UnknownServiceOp for bogus, got ${JSON.stringify(svcDiags)}`);

  // Effect diagnostics & Quick Fix on r6_* runtime calls
  const effUri = 'file:///ws/s6_eff.runelle';
  const effSrc = [
    'program',
    'extern fn r6_file_read(path: str) -> Handle',
    'extern fn r6_thread_spawn(fn_ptr: u64, arg: i64) -> Handle',
    '//@pure',
    'fn load_s6(path: str) -> Handle {',
    '  return r6_file_read(path)',
    '}',
    '//@needs heap',
    'fn spawn_s6(fp: u64) -> Handle {',
    '  return r6_thread_spawn(fp, 0i64)',
    '}',
  ].join('\n');
  const effDiags = await client.openDoc(effUri, effSrc);
  const pureV = effDiags.find(d => d.code === 'PureViolation');
  const capV = effDiags.find(d => d.code === 'UndeclaredCapability');
  assert.ok(pureV && /fs/.test(pureV.message), `Expected PureViolation for fs, got ${JSON.stringify(effDiags)}`);
  assert.ok(capV && /thread/.test(capV.message), `Expected UndeclaredCapability for thread, got ${JSON.stringify(effDiags)}`);

  const actions = (await client.request('textDocument/codeAction', {
    textDocument: { uri: effUri },
    range: pureV.range,
    context: { diagnostics: [pureV] },
  })).result;
  const fix = actions.find(a => a.kind === 'quickfix' && /\/\/@needs fs/.test(a.title));
  assert.ok(fix, `Expected //@needs fs quickfix, got ${JSON.stringify(actions)}`);
  const patched = applyTextEdits(effSrc, fix.edit.changes[effUri]);
  const afterFix = await client.changeDoc(effUri, patched, 2);
  assert.ok(!afterFix.some(d => d.code === 'PureViolation'), `PureViolation should be resolved, got ${JSON.stringify(afterFix)}`);

  await client.shutdownAndExit();
});

test('2. Stage-6 LSP completions cover all Stage-6 types, Standard<->Spell keywords, ::/dot members, tether bindings, and intrinsics', async t => {
  const client = createStdioClient(t);
  await client.request('initialize', { capabilities: {} });
  client.notify('initialized', {});

  const stdUri = 'file:///ws/s6_comp_std.runelle';
  const stdDoc = [
    'program',
    'service Bias {',
    '  fn delta() -> i64',
    '}',
    'enum Mana {',
    '  Fire(i64),',
    '  Void,',
    '}',
    'struct Alpha { v: i64 }',
    'impl Alpha {',
    '  fn make(v: i64) -> Alpha { return Alpha { v: v } }',
    '  fn scale(self, k: i64) -> Alpha { return Alpha { v: self.v * k } }',
    '}',
    'fn probe(x: , h: Handle) -> i64 {',
    '  let a: Alpha = Alpha::',
    '  let m: i64 = Bias::',
    '  let e: Mana = Mana::',
    '  let s: Alpha = a.',
    '  tether h as ptr_addr, byte_len {',
    '    let b: i64 = ptr_',
    '    let v2: v2f64 = v2f64_',
    '    let v4: v4f32 = v4f32_',
    '    let r: Handle = r6_',
    '    return ',
    '  }',
    '  return 0i64',
    '}',
  ].join('\n');
  await client.openDoc(stdUri, stdDoc);

  // Type completions after `:`
  const typePos = posOf(stdDoc, 'x: ');
  const typeComp = (await client.request('textDocument/completion', {
    textDocument: { uri: stdUri },
    position: { line: typePos.line, character: typePos.character + 3 },
  })).result;
  const typeLabels = new Set(typeComp.items.map(i => i.label));
  for (const ty of ['i32', 'i64', 'u64', 'f32', 'f64', 'v2f64', 'v4f32', 'Bool', 'Handle', 'str', 'String', 'Fn', 'fn', 'Alpha', 'Mana']) {
    assert.ok(typeLabels.has(ty), `Missing Stage-6 type completion '${ty}'`);
  }

  // `Alpha::` associated method completion
  const alphaPath = posOf(stdDoc, 'Alpha::');
  const alphaComp = (await client.request('textDocument/completion', {
    textDocument: { uri: stdUri },
    position: { line: alphaPath.line, character: alphaPath.character + 'Alpha::'.length },
  })).result;
  assert.ok(alphaComp.items.some(i => i.label === 'make'), 'Expected Alpha::make completion');

  // `Bias::` service operation completion
  const biasPath = posOf(stdDoc, 'Bias::');
  const biasComp = (await client.request('textDocument/completion', {
    textDocument: { uri: stdUri },
    position: { line: biasPath.line, character: biasPath.character + 'Bias::'.length },
  })).result;
  assert.ok(biasComp.items.some(i => i.label === 'delta'), 'Expected Bias::delta completion');

  // `Mana::` enum variant completion
  const manaPath = posOf(stdDoc, 'Mana::');
  const manaComp = (await client.request('textDocument/completion', {
    textDocument: { uri: stdUri },
    position: { line: manaPath.line, character: manaPath.character + 'Mana::'.length },
  })).result;
  assert.ok(manaComp.items.some(i => i.label === 'Fire'));
  assert.ok(manaComp.items.some(i => i.label === 'Void'));

  // `a.` struct field + impl self method completion
  const dotPos = posOf(stdDoc, 'a.');
  const dotComp = (await client.request('textDocument/completion', {
    textDocument: { uri: stdUri },
    position: { line: dotPos.line, character: dotPos.character + 2 },
  })).result;
  assert.ok(dotComp.items.some(i => i.label === 'v'), 'Expected struct field v');
  assert.ok(dotComp.items.some(i => i.label === 'scale'), 'Expected impl method scale');

  // `ptr_` intrinsic completions
  const ptrPos = posOf(stdDoc, 'ptr_');
  const ptrComp = (await client.request('textDocument/completion', {
    textDocument: { uri: stdUri },
    position: { line: ptrPos.line, character: ptrPos.character + 4 },
  })).result;
  const ptrLabels = new Set(ptrComp.items.map(i => i.label));
  for (const name of ['ptr_get8', 'ptr_set8', 'ptr_get64', 'ptr_set64', 'ptr_getf64', 'ptr_setf64', 'ptr_addr']) {
    assert.ok(ptrLabels.has(name), `Missing ptr completion '${name}'`);
  }

  // `v2f64_` SIMD completions
  const v2Pos = posOf(stdDoc, 'v2f64_');
  const v2Comp = (await client.request('textDocument/completion', {
    textDocument: { uri: stdUri },
    position: { line: v2Pos.line, character: v2Pos.character + 6 },
  })).result;
  const v2Labels = new Set(v2Comp.items.map(i => i.label));
  for (const name of ['v2f64_splat', 'v2f64_make', 'v2f64_lo', 'v2f64_hi', 'v2f64_sqrt', 'v2f64_hsum']) {
    assert.ok(v2Labels.has(name), `Missing v2f64 completion '${name}'`);
  }

  // `v4f32_` SIMD completions
  const v4Pos = posOf(stdDoc, 'v4f32_');
  const v4Comp = (await client.request('textDocument/completion', {
    textDocument: { uri: stdUri },
    position: { line: v4Pos.line, character: v4Pos.character + 6 },
  })).result;
  const v4Labels = new Set(v4Comp.items.map(i => i.label));
  for (const name of ['v4f32_splat', 'v4f32_make', 'v4f32_sqrt', 'v4f32_hsum']) {
    assert.ok(v4Labels.has(name), `Missing v4f32 completion '${name}'`);
  }

  // `r6_` runtime completions
  const r6Pos = posOf(stdDoc, 'r6_');
  const r6Comp = (await client.request('textDocument/completion', {
    textDocument: { uri: stdUri },
    position: { line: r6Pos.line, character: r6Pos.character + 3 },
  })).result;
  const r6Labels = new Set(r6Comp.items.map(i => i.label));
  for (const name of ['r6_alloc', 'r6_free', 'r6_get64', 'r6_set64', 'r6_file_read', 'r6_print_str', 'r6_thread_spawn', 'r6_atomic_add', 'r6_mutex_lock', 'r6_chan_recv_ok']) {
    assert.ok(r6Labels.has(name), `Missing r6_* completion '${name}'`);
  }

  // General completion inside tether includes tether bindings & Standard keywords
  const retPos = posOf(stdDoc, '    return ');
  const genComp = (await client.request('textDocument/completion', {
    textDocument: { uri: stdUri },
    position: { line: retPos.line, character: retPos.character + '    return '.length },
  })).result;
  const genLabels = new Set(genComp.items.map(i => i.label));
  for (const sym of ['ptr_addr', 'byte_len', 'service', 'provide', 'enum', 'match', 'tether', 'as', 'trait', 'impl', 'const', 'struct', 'fn', 'let', 'geis']) {
    assert.ok(genLabels.has(sym), `Missing general Standard Stage-6 completion '${sym}'`);
  }

  // Spell Stage-6 keyword completions
  const spellUri = 'file:///ws/s6_comp_spell.runelle';
  const spellDoc = 'spell\nart main() -> i64 {\n  \n  return 0i64\n}\n';
  await client.openDoc(spellUri, spellDoc);
  const spellComp = (await client.request('textDocument/completion', {
    textDocument: { uri: spellUri },
    position: { line: 2, character: 2 },
  })).result;
  const spellLabels = new Set(spellComp.items.map(i => i.label));
  for (const kw of ['spell', 'foundation', 'channel', 'element', 'anchor', 'as', 'trait', 'grant', 'rune', 'form', 'art', 'bind', 'ward', 'geis', 'match', 'manifest']) {
    assert.ok(spellLabels.has(kw), `Missing Spell Stage-6 keyword completion '${kw}'`);
  }

  await client.shutdownAndExit();
});

test('3. Stage-6 LSP hover, semantic tokens, symbols, references, definition, and TextMate grammar', async t => {
  const client = createStdioClient(t);
  const init = await client.request('initialize', { capabilities: {} });
  const legend = init.result.capabilities.semanticTokensProvider.legend;
  client.notify('initialized', {});

  const stdUri = 'file:///ws/s6_hover_std.runelle';
  const spellUri = 'file:///ws/s6_hover_spell.runelle';
  await client.openDoc(stdUri, STAGE6_STANDARD_SAMPLE);
  await client.openDoc(spellUri, STAGE6_SPELL_SAMPLE);

  const hoverAt = async (uri, src, needle, occ = 0, colOffset = 0) => {
    const pos = posOf(src, needle, occ);
    pos.character += colOffset;
    const res = (await client.request('textDocument/hover', {
      textDocument: { uri },
      position: pos,
    })).result;
    assert.ok(res && res.contents?.value, `Expected non-null hover for ${JSON.stringify(needle)}`);
    return res.contents.value;
  };

  // All Stage-6 types
  for (const [needle, offset, expected] of [
    [': i32', 2, /32-bit/i],
    [': i64', 2, /64-bit/i],
    [': u64', 2, /unsigned 64-bit/i],
    [': f32', 2, /binary32/i],
    [': f64', 2, /binary64/i],
    [': v2f64', 2, /128-bit.*2-lane/i],
    [': v4f32', 2, /128-bit.*4-lane/i],
    [': Bool', 2, /Boolean/i],
    [': Handle', 2, /generational/i],
    [': str', 2, /UTF-8/i],
    [': String', 2, /UTF-8/i],
  ]) {
    const md = await hoverAt(stdUri, STAGE6_STANDARD_SAMPLE, needle, 0, offset);
    assert.match(md, expected, `Unexpected hover for type '${needle.slice(offset)}': ${md}`);
  }

  // Standard <-> Spell keyword cross-references
  for (const [uri, src, kw, pattern] of [
    [stdUri, STAGE6_STANDARD_SAMPLE, 'program', /spell/i],
    [stdUri, STAGE6_STANDARD_SAMPLE, 'service', /foundation/i],
    [stdUri, STAGE6_STANDARD_SAMPLE, 'provide', /channel/i],
    [stdUri, STAGE6_STANDARD_SAMPLE, 'enum', /element/i],
    [stdUri, STAGE6_STANDARD_SAMPLE, 'match', /pattern match/i],
    [stdUri, STAGE6_STANDARD_SAMPLE, 'tether', /anchor/i],
    [stdUri, STAGE6_STANDARD_SAMPLE, ' as ', /tether/i],
    [stdUri, STAGE6_STANDARD_SAMPLE, 'trait', /trait/i],
    [stdUri, STAGE6_STANDARD_SAMPLE, 'impl', /grant/i],
    [stdUri, STAGE6_STANDARD_SAMPLE, 'const', /rune/i],
    [stdUri, STAGE6_STANDARD_SAMPLE, 'struct', /form/i],
    [stdUri, STAGE6_STANDARD_SAMPLE, 'fn', /art/i],
    [stdUri, STAGE6_STANDARD_SAMPLE, 'let', /bind/i],
    [stdUri, STAGE6_STANDARD_SAMPLE, 'geis', /ward|requires/i],
    [spellUri, STAGE6_SPELL_SAMPLE, 'spell', /program/i],
    [spellUri, STAGE6_SPELL_SAMPLE, 'foundation', /service/i],
    [spellUri, STAGE6_SPELL_SAMPLE, 'channel', /provide/i],
    [spellUri, STAGE6_SPELL_SAMPLE, 'element', /enum/i],
    [spellUri, STAGE6_SPELL_SAMPLE, 'anchor', /tether/i],
    [spellUri, STAGE6_SPELL_SAMPLE, 'grant', /impl/i],
    [spellUri, STAGE6_SPELL_SAMPLE, 'rune', /const/i],
    [spellUri, STAGE6_SPELL_SAMPLE, 'form', /struct/i],
    [spellUri, STAGE6_SPELL_SAMPLE, 'art', /fn/i],
    [spellUri, STAGE6_SPELL_SAMPLE, 'bind', /let/i],
    [spellUri, STAGE6_SPELL_SAMPLE, 'ward', /geis/i],
  ]) {
    const pos = posOf(src, kw);
    if (kw === ' as ') pos.character += 1;
    const res = (await client.request('textDocument/hover', {
      textDocument: { uri },
      position: pos,
    })).result;
    assert.ok(res?.contents?.value, `Missing hover for keyword '${kw.trim()}'`);
    assert.match(res.contents.value, pattern, `Unexpected hover for '${kw.trim()}': ${res.contents.value}`);
  }

  // All 6 ptr_* intrinsics, v2f64_*, v4f32_*, and r6_* runtime functions (with effects!)
  for (const [needle, pattern] of [
    ['ptr_get8', /tether|bounds/i],
    ['ptr_set8', /tether|bounds/i],
    ['ptr_get64', /8-byte/i],
    ['ptr_set64', /8-byte/i],
    ['ptr_getf64', /f64/i],
    ['ptr_setf64', /f64/i],
    ['v2f64_make', /v2f64/i],
    ['v2f64_splat', /v2f64/i],
    ['v2f64_sqrt', /sqrtpd|square root/i],
    ['v2f64_hsum', /horizontal sum/i],
    ['v2f64_lo', /lane 0/i],
    ['v2f64_hi', /lane 1/i],
    ['v4f32_make', /v4f32/i],
    ['v4f32_splat', /v4f32/i],
    ['v4f32_sqrt', /sqrtps|square root/i],
    ['v4f32_hsum', /horizontal sum/i],
    ['r6_alloc', /heap/i],
    ['r6_file_read', /`fs`/],
    ['r6_thread_spawn', /`thread`/],
  ]) {
    const md = await hoverAt(stdUri, STAGE6_STANDARD_SAMPLE, needle);
    assert.match(md, pattern, `Unexpected hover for '${needle}': ${md}`);
  }

  // Hover on provide handler key `delta:`, `Bias::delta()`, tether bindings p/n, and Alpha.scale
  assert.match(await hoverAt(stdUri, STAGE6_STANDARD_SAMPLE, 'delta:', 0), /Bias::delta/);
  assert.match(await hoverAt(stdUri, STAGE6_STANDARD_SAMPLE, 'Bias::delta()', 0, 'Bias::'.length), /Bias::delta/);
  assert.match(await hoverAt(stdUri, STAGE6_STANDARD_SAMPLE, 'p, n'), /tether ptr.*u64/i);
  const nPos = posOf(STAGE6_STANDARD_SAMPLE, 'p, n');
  nPos.character += 3;
  const nHover = (await client.request('textDocument/hover', {
    textDocument: { uri: stdUri },
    position: nPos,
  })).result;
  assert.match(nHover.contents.value, /tether len.*u64/i);

  // Semantic tokens cover Stage-6 intrinsics, types, services, and spell keywords
  const semStd = (await client.request('textDocument/semanticTokens/full', { textDocument: { uri: stdUri } })).result;
  const decodedStd = decodeSemanticTokens(STAGE6_STANDARD_SAMPLE, semStd.data, legend);
  assert.ok(decodedStd.some(t => t.text === 'v2f64' && t.type === 'type'));
  assert.ok(decodedStd.some(t => t.text === 'ptr_get64' && t.type === 'function'));
  assert.ok(decodedStd.some(t => t.text === 'r6_alloc' && t.type === 'function'));
  assert.ok(decodedStd.some(t => t.text === 'Bias' && t.type === 'type'));
  assert.ok(decodedStd.some(t => t.text === 'tether' && t.type === 'keyword'));

  const semSpell = (await client.request('textDocument/semanticTokens/full', { textDocument: { uri: spellUri } })).result;
  const decodedSpell = decodeSemanticTokens(STAGE6_SPELL_SAMPLE, semSpell.data, legend);
  assert.ok(decodedSpell.some(t => t.text === 'spell' && t.type === 'keyword'));
  assert.ok(decodedSpell.some(t => t.text === 'foundation' && t.type === 'keyword'));
  assert.ok(decodedSpell.some(t => t.text === 'anchor' && t.type === 'keyword'));
  assert.ok(decodedSpell.some(t => t.text === 'ward' && t.type === 'macro'));

  // Document symbols & workspace symbols cover services/foundations, impl/grant methods, and spell container
  const docSymsStd = (await client.request('textDocument/documentSymbol', { textDocument: { uri: stdUri } })).result;
  assert.equal(docSymsStd.length, 1);
  const stdChildNames = new Set(docSymsStd[0].children.map(c => c.name));
  assert.ok(stdChildNames.has('Bias'), 'Expected service Bias in documentSymbol');
  assert.ok(stdChildNames.has('Alpha'), 'Expected struct Alpha in documentSymbol');
  assert.ok(stdChildNames.has('Res'), 'Expected enum Res in documentSymbol');

  const docSymsSpell = (await client.request('textDocument/documentSymbol', { textDocument: { uri: spellUri } })).result;
  assert.equal(docSymsSpell[0].detail, 'spell');
  assert.ok(docSymsSpell[0].children.some(c => c.name === 'Oracle'), 'Expected foundation Oracle in spell documentSymbol');

  // References & definition on Bias::delta
  const deltaCallPos = posOf(STAGE6_STANDARD_SAMPLE, 'Bias::delta()');
  deltaCallPos.character += 'Bias::'.length;
  const deltaDef = (await client.request('textDocument/definition', {
    textDocument: { uri: stdUri },
    position: deltaCallPos,
  })).result;
  assert.ok(deltaDef && deltaDef.range.start.line === posOf(STAGE6_STANDARD_SAMPLE, 'fn delta()').line);

  const deltaRefs = (await client.request('textDocument/references', {
    textDocument: { uri: stdUri },
    position: deltaCallPos,
    context: { includeDeclaration: true },
  })).result;
  assert.ok(deltaRefs.length >= 2, `Expected >=2 references for Bias::delta, got ${deltaRefs.length}`);

  // TextMate grammar includes Stage-6 keywords, types, intrinsics, and r6_*
  const tmText = fs.readFileSync(path.join(REPO_ROOT, 'editors/vscode/syntaxes/runelle.tmLanguage.json'), 'utf8');
  const tm = JSON.parse(tmText);
  assert.ok(tm.scopeName === 'source.runelle');
  for (const token of ['spell', 'foundation', 'channel', 'anchor', 'service', 'provide', 'tether', 'v2f64', 'v4f32', 'Handle', 'ptr_get64', 'v2f64_hsum', 'r6']) {
    assert.ok(tmText.includes(token), `TextMate grammar missing Stage-6 token '${token}'`);
  }

  await client.shutdownAndExit();
});

test('4. Formatter canonicalization & strict idempotence on Stage-6c Standard + Spell code (CLI + LSP + rc6_3 compile)', async t => {
  const messyStd = [
    '\tprogram   ',
    '  // leading comment stays verbatim: Int r4_alloc',
    'const   SCALE:i64=10i64  ',
    'struct   Box<T>{val:T}',
    'enum  Res{Ok(i64),Err(i64)}',
    'service  Bias{',
    'fn   delta()->i64',
    '}',
    'trait  Metric{fn score(self)->i64}',
    'struct Alpha{v:i64}',
    'impl   Alpha{',
    'fn  make(v:i64)->Alpha{return Alpha{v:v}}',
    'fn scale(self,k:i64)->Alpha{return Alpha{v:self.v*k}}',
    '}',
    'impl  Metric  for  Alpha{fn score(self)->i64{return self.v+SCALE}}',
    'extern fn r6_alloc(bytes:u64)->Handle',
    'extern fn r6_free(h:Handle)->i64',
    'fn bias_ten()->i64{return 10i64}',
    'fn id<T>(x:T)->T{return x}',
    'fn apply_cl(f:Fn(i64)->i64,x:i64)->i64{return f(x)}',
    'fn main()->i64{',
    '  /* block comment preserved */',
    'let   h:Handle=r6_alloc(32u64)  // inline comment',
    'let msg:str="keep // spacing   inside \\"quotes\\""',
    'let mut i:u64=0u64',
    'tether   h  as  p,n{',
    'while   i<n{',
    'ptr_set8(p,i,n,65i64)',
    'i=i+1u64',
    '}',
    'ptr_setf64(p,1u64,n/8u64,v2f64_hsum(v2f64_make(1.5,2.5)*v2f64_splat(2.0)))',
    '}',
    'provide   Bias{delta:bias_ten}{',
    'let r:Res=Res::Ok(Bias::delta())',
    'let got:i64=match r{',
    'Res::Ok(v)=>v,',
    'Res::Err(e)=>-e,',
    '}',
    'let cl:Fn(i64)->i64=|x:i64|->i64{x+got}',
    'let z:Fn()->i64=||->i64{7i64}',
    'let a:Alpha=Alpha::make(id<i64>(5i64)).scale(2i64)',
    'let _unused:i64=apply_cl(cl,a.score())+z()',
    '}',
    'r6_free(msg)',
    'r6_free(h)',
    'return 0i64',
    '}',
    '',
  ].join('\n');

  const messySpell = [
    '  spell  ',
    '// Spell comment preserved verbatim',
    'rune  bonus:i64=3i64',
    'form  Beta{w:i64}',
    'element  Mana{',
    'Fire(i64),',
    'Void,',
    '}',
    'foundation   Oracle{',
    'art  pulse()->i64',
    '}',
    'trait  Metric{art score(self)->i64}',
    'grant  Metric  for  Beta{',
    'art score(self)->i64{return self.w+bonus}',
    '}',
    'extern art r6_alloc(bytes:u64)->Handle',
    'extern art r6_free(h:Handle)->i64',
    'art nine()->i64{return 9i64}',
    'art main()->i64{',
    'bind  h:Handle=r6_alloc(16u64)',
    'anchor   h  as  p,n{',
    'ptr_set64(p,0u64,n/8u64,42i64)',
    'ward(ptr_get64(p,0u64,n/8u64)==42i64)',
    '}',
    'channel  Oracle{pulse:nine}{',
    'bind  m:Mana=Mana::Fire(Oracle::pulse())',
    'bind  v:i64=match m{',
    'Mana::Fire(x)=>x,',
    'Void=>0i64,',
    '}',
    'bind  b:Beta=Beta{w:v}',
    'ward(b.score()>0i64)',
    '}',
    'r6_free(h)',
    'return 0i64',
    '}',
    '',
  ].join('\n');

  assert.equal(isStage6Source(messyStd), true);
  assert.equal(isStage6Source(messySpell), true);

  const fmtStd = format(messyStd);
  const fmtSpell = format(messySpell);

  // Strict idempotence via both format() and formatStage6()
  assert.equal(format(fmtStd), fmtStd);
  assert.equal(formatStage6(fmtStd), fmtStd);
  assert.equal(format(fmtSpell), fmtSpell);
  assert.equal(formatStage6(fmtSpell), fmtSpell);

  // Spot-check canonical formatting & verbatim comment/string preservation
  assert.ok(fmtStd.includes('// leading comment stays verbatim: Int r4_alloc'));
  assert.ok(fmtStd.includes('/* block comment preserved */'));
  assert.ok(fmtStd.includes('"keep // spacing   inside \\"quotes\\""'));
  assert.ok(fmtStd.includes('const SCALE: i64 = 10i64'));
  assert.ok(fmtStd.includes('struct Box<T> { val: T }'));
  assert.ok(fmtStd.includes('tether h as p, n {'));
  assert.ok(fmtStd.includes('  while i < n {'));
  assert.ok(fmtStd.includes('Res::Err(e) => -e,'));
  assert.ok(fmtStd.includes('let cl: Fn(i64) -> i64 = |x: i64| -> i64 { x + got }'));
  assert.ok(fmtStd.includes('let z: Fn() -> i64 = || -> i64 { 7i64 }'));
  assert.ok(fmtStd.includes('let a: Alpha = Alpha::make(id<i64>(5i64)).scale(2i64)'));
  assert.ok(fmtSpell.includes('// Spell comment preserved verbatim'));
  assert.ok(fmtSpell.includes('anchor h as p, n {'));
  assert.ok(fmtSpell.includes('channel Oracle { pulse: nine } {'));
  assert.ok(fmtSpell.includes('grant Metric for Beta {'));

  // LSP textDocument/formatting produces exact same canonical output and [] when already formatted
  const client = createStdioClient(t);
  await client.request('initialize', { capabilities: {} });
  client.notify('initialized', {});
  const stdUri = 'file:///ws/fmt_s6_std.runelle';
  const spellUri = 'file:///ws/fmt_s6_spell.runelle';
  await client.openDoc(stdUri, messyStd);
  await client.openDoc(spellUri, messySpell);

  const editsStd = (await client.request('textDocument/formatting', {
    textDocument: { uri: stdUri },
    options: { tabSize: 2, insertSpaces: true },
  })).result;
  assert.equal(editsStd.length, 1);
  assert.equal(applyTextEdits(messyStd, editsStd), fmtStd);

  await client.changeDoc(stdUri, fmtStd, 2);
  const editsStdSecond = (await client.request('textDocument/formatting', {
    textDocument: { uri: stdUri },
    options: { tabSize: 2, insertSpaces: true },
  })).result;
  assert.deepEqual(editsStdSecond, [], 'Already-formatted Stage-6 Standard doc must produce 0 LSP edits');

  const editsSpell = (await client.request('textDocument/formatting', {
    textDocument: { uri: spellUri },
    options: { tabSize: 2, insertSpaces: true },
  })).result;
  assert.equal(editsSpell.length, 1);
  assert.equal(applyTextEdits(messySpell, editsSpell), fmtSpell);

  await client.changeDoc(spellUri, fmtSpell, 2);
  assert.deepEqual((await client.request('textDocument/formatting', {
    textDocument: { uri: spellUri },
    options: { tabSize: 2, insertSpaces: true },
  })).result, [], 'Already-formatted Stage-6 Spell doc must produce 0 LSP edits');

  await client.shutdownAndExit();

  // If shared rc6_3 compiler is present on Linux x64, verify both formatted Stage-6c outputs compile cleanly!
  const rc6 = '/tmp/rc6_shared/rc6_3';
  if (process.platform === 'linux' && process.arch === 'x64' && fs.existsSync(rc6)) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-fmt-'));
    try {
      const pStd = path.join(tmp, 'fmt_std.runelle');
      const pSpell = path.join(tmp, 'fmt_spell.runelle');
      fs.writeFileSync(pStd, fmtStd);
      fs.writeFileSync(pSpell, fmtSpell);
      const r1 = spawnSync(rc6, [pStd, '-o', path.join(tmp, 'fmt_std.o')], { encoding: 'utf8', timeout: 30000 });
      assert.equal(r1.status, 0, `rc6_3 failed on formatted Standard Stage-6 code: ${r1.stderr}`);
      const r2 = spawnSync(rc6, [pSpell, '-o', path.join(tmp, 'fmt_spell.o')], { encoding: 'utf8', timeout: 30000 });
      assert.equal(r2.status, 0, `rc6_3 failed on formatted Spell Stage-6 code: ${r2.stderr}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test('5. tools/stage6/migrate-v2.js: Int->i64, r4_*->r6_*, r4_get/r4_put manual review notes, --dry-run, --check, --write, comment preservation & idempotence', () => {
  const legacySrc = [
    'program',
    '// Keep comment untouched: Int r4_alloc r4_get r4_put set x = 1',
    '/* Block comment untouched: Int r4_free r4_clock_ms */',
    '//@needs heap, io, clock, thread',
    'extern fn r4_alloc(n: Int) -> Int',
    'extern fn r4_free(h: Int) -> Int',
    'extern fn r4_get8(h: Int, i: Int) -> Int',
    'extern fn r4_set8(h: Int, i: Int, v: Int) -> Int',
    'extern fn r4_get32(h: Int, i: Int) -> Int',
    'extern fn r4_set32(h: Int, i: Int, v: Int) -> Int',
    'extern fn r4_len(h: Int) -> Int',
    'extern fn r4_print_h(h: Int) -> Int',
    'extern fn r4_clock_ms() -> Int',
    'extern fn r4_get(idx: Int) -> Int',
    'extern fn r4_put(idx: Int, v: Int) -> Int',
    'extern fn r4_thread_cpu_count() -> Int',
    'extern fn r4_atomic_add(a: Int, d: Int) -> Int',
    'aspect Status {',
    '  Ready(v: Int),',
    '  Failed(code: Int)',
    '}',
    'fn work(n: Int) -> Int {',
    '  let mut acc: Int = 0 // Int in trailing comment stays Int',
    '  let lit = "Int r4_alloc r4_get r4_put stay untouched"',
    '  let h = r4_alloc(n)',
    '  r4_set8(h, 0, 65)',
    '  r4_put(0, r4_get8(h, 0))',
    '  set acc = r4_get(0) + r4_len(h) + r4_clock_ms() + r4_thread_cpu_count()',
    '  r4_print_h(h)',
    '  r4_free(h)',
    '  return acc',
    '}',
    '',
  ].join('\n');

  // Programmatic API verification
  const res = migrateSourceV2(legacySrc, { filePath: 'legacy.runelle' });
  assert.equal(res.changed, true);
  assert.ok(res.changeCount > 20, `Expected >20 changes, got ${res.changeCount}`);

  // Comments & strings preserved verbatim
  assert.ok(res.output.includes('// Keep comment untouched: Int r4_alloc r4_get r4_put set x = 1'));
  assert.ok(res.output.includes('/* Block comment untouched: Int r4_free r4_clock_ms */'));
  assert.ok(res.output.includes('//@needs heap, io, clock, thread'));
  assert.ok(res.output.includes('// Int in trailing comment stays Int'));
  assert.ok(res.output.includes('"Int r4_alloc r4_get r4_put stay untouched"'));

  // Rewrites applied in code
  assert.ok(res.output.includes('fn work(n: i64) -> i64 {'));
  assert.ok(res.output.includes('let mut acc: i64 = 0'));
  assert.ok(res.output.includes('element Status {'));
  assert.ok(res.output.includes('r6_alloc(n)'));
  assert.ok(res.output.includes('r6_set8(h, 0, 65)'));
  assert.ok(res.output.includes('r6_get8(h, 0)'));
  assert.ok(res.output.includes('r6_len(h)'));
  assert.ok(res.output.includes('r6_free(h)'));
  assert.ok(res.output.includes('r6_print_str(h)'));
  assert.ok(res.output.includes('r6_clock_ns()'));
  assert.ok(res.output.includes('r6_cpu_count()'));
  assert.ok(res.output.includes('r6_atomic_add(a: i64, d: i64) -> i64'));
  assert.ok(res.output.includes('r6_sput(0, r6_get8(h, 0))'));
  assert.ok(res.output.includes('acc = r6_sget(0) + r6_len(h) + r6_clock_ns() + r6_cpu_count()'));
  assert.ok(!/^\s*set\s+acc\s*=/m.test(res.output), 'Stage-4 `set acc =` prefix should be stripped');

  // Manual review notes for r4_get and r4_put (plus r4_clock_ms and r4_print_h)
  assert.ok(res.reviewNotes.some(n => n.symbol === 'r4_get' && /r6_root_set|r6_sget/.test(n.message)));
  assert.ok(res.reviewNotes.some(n => n.symbol === 'r4_put' && /r6_root_set|r6_sput/.test(n.message)));
  assert.ok(res.reviewNotes.some(n => n.symbol === 'r4_clock_ms' && /nanoseconds/i.test(n.message)));
  assert.ok(res.reviewNotes.some(n => n.symbol === 'r4_print_h' && /newline/i.test(n.message)));
  assert.ok(res.output.includes('// REVIEW(stage6): r4_get -> r6_sget'));
  assert.ok(res.output.includes('// REVIEW(stage6): r4_put -> r6_sput'));

  // Idempotence: second pass yields 0 changes and exact byte equality
  const res2 = migrateSourceV2(res.output, { filePath: 'legacy.runelle' });
  assert.equal(res2.changed, false, 'Migration must be strictly idempotent');
  assert.equal(res2.changeCount, 0);
  assert.equal(res2.output, res.output);

  // CLI verification: --dry-run, --check, --write, --json, and directory recursion
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-migrate-v2-'));
  try {
    const subDir = path.join(tmp, 'src');
    fs.mkdirSync(subDir, { recursive: true });
    const fileA = path.join(subDir, 'app.runelle');
    const fileB = path.join(subDir, 'already_v2.runelle');
    fs.writeFileSync(fileA, legacySrc);
    fs.writeFileSync(fileB, 'program\nfn ok(x: i64) -> i64 { return x }\n');

    // --dry-run exits 0, shows diff & review notes, does NOT modify fileA
    const dry = spawnSync(process.execPath, [MIGRATE_V2_BIN, '--dry-run', tmp], { encoding: 'utf8', timeout: 10000 });
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /WOULD MIGRATE/);
    assert.match(dry.stdout, /--- a\//);
    assert.match(dry.stderr, /REVIEW .*\[r4_get\]/);
    assert.match(dry.stderr, /REVIEW .*\[r4_put\]/);
    assert.equal(fs.readFileSync(fileA, 'utf8'), legacySrc, '--dry-run must never modify disk');

    // --check exits 1 when migration needed and does NOT modify disk
    const chk1 = spawnSync(process.execPath, [MIGRATE_V2_BIN, '--check', '--json', tmp], { encoding: 'utf8', timeout: 10000 });
    assert.equal(chk1.status, 1);
    const chkJson = JSON.parse(chk1.stdout);
    assert.equal(chkJson.ok, false);
    assert.equal(chkJson.changed, true);
    assert.ok(chkJson.totalReviewNotes >= 4);
    assert.equal(fs.readFileSync(fileA, 'utf8'), legacySrc, '--check must never modify disk');

    // --write migrates fileA in place and leaves already_v2.runelle untouched
    const wr = spawnSync(process.execPath, [MIGRATE_V2_BIN, '--write', tmp], { encoding: 'utf8', timeout: 10000 });
    assert.equal(wr.status, 0, wr.stderr);
    assert.equal(fs.readFileSync(fileA, 'utf8'), res.output);
    assert.equal(fs.readFileSync(fileB, 'utf8'), 'program\nfn ok(x: i64) -> i64 { return x }\n');

    // --check --to-stage6 now exits 0 (idempotent)
    const chk2 = spawnSync(process.execPath, [MIGRATE_V2_BIN, '--to-stage6', '--check', '--json', tmp], { encoding: 'utf8', timeout: 10000 });
    assert.equal(chk2.status, 0, chk2.stderr);
    const chk2Json = JSON.parse(chk2.stdout);
    assert.equal(chk2Json.ok, true);
    assert.equal(chk2Json.changed, false);
    assert.equal(chk2Json.totalChanges, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
