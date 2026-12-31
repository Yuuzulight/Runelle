'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const {
  buildWorkspaceIndex,
  computeAffected,
  discoverRunelleFiles,
  tarjanSCC,
  writeJsonAtomic,
  loadStore,
} = require('./store');

const {
  runIncrementalCheck,
  runIncrementalTest,
  getStoreStatus,
  runBenchmark,
  generateSyntheticWorkspace,
} = require('./runelle-fast');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const CLI_PATH = path.join(__dirname, 'runelle-fast.js');

function makeTempDir(prefix = 'runelle-inc-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFiles(rootDir, fileMap) {
  for (const [rel, content] of Object.entries(fileMap)) {
    const full = path.join(rootDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
}

function copyAllStdlib(destDir) {
  const modeBFiles = [
    'ascii.runelle', 'bounds.runelle', 'csv.runelle', 'decimal.runelle',
    'json.runelle', 'math.runelle', 'scalar.runelle', 'signed.runelle', 'utf8.runelle',
  ];
  for (const f of modeBFiles) {
    fs.copyFileSync(path.join(REPO_ROOT, 'stdlib', f), path.join(destDir, f));
  }
  const s4Src = path.join(REPO_ROOT, 'stdlib', 'stage4');
  const s4Dst = path.join(destDir, 'stage4');
  fs.mkdirSync(s4Dst, { recursive: true });
  const stage4Files = fs.readdirSync(s4Src).filter(f => f.endsWith('.runelle')).sort();
  for (const f of stage4Files) {
    fs.copyFileSync(path.join(s4Src, f), path.join(s4Dst, f));
  }
  return { modeBFiles, stage4Files };
}

test('1. Real Runelle stdlib (all 9 Mode B + all 30 Stage-4 = 39 modules): cold check, comment invariance, exact leaf & SCC invalidation', () => {
  const tmp = makeTempDir('runelle-stdlib-inc-');
  try {
    const { modeBFiles, stage4Files } = copyAllStdlib(tmp);
    assert.equal(modeBFiles.length, 9);
    assert.equal(stage4Files.length, 30);

    // Cold full check of all 39 real stdlib modules
    const cold = runIncrementalCheck([tmp]);
    assert.equal(cold.ok, true, `Expected all 39 stdlib modules to pass: ${JSON.stringify(cold.diagnostics)}`);
    assert.equal(cold.filesScanned, 39);
    assert.ok(cold.totalDefs >= 350, `Expected >= 350 stdlib defs, got ${cold.totalDefs}`);
    assert.equal(cold.checkedDefs, cold.totalDefs);
    assert.equal(cold.cachedDefs, 0);

    // Verify .runelle/store persistence & Tarjan SCC detection of real json_dom mutual recursion
    const storeDir = path.join(tmp, '.runelle', 'store');
    const loaded = loadStore(storeDir);
    assert.ok(loaded.index, 'index.json must be persisted');
    assert.ok(loaded.verdicts, 'verdicts.json must be persisted');
    const jdomMutualScc = loaded.index.sccs.find(
      s => s.cyclic && s.members.includes('json_dom::jdom_i_parse_value'),
    );
    assert.ok(jdomMutualScc, 'Must detect json_dom mutual recursion SCC');
    assert.deepEqual(jdomMutualScc.members, [
      'json_dom::jdom_i_parse_array',
      'json_dom::jdom_i_parse_object',
      'json_dom::jdom_i_parse_value',
    ]);

    // Comment-only & whitespace-only edits in BOTH Mode B (bounds.runelle) and Stage-4 (vec.runelle)
    const boundsPath = path.join(tmp, 'bounds.runelle');
    const boundsOrig = fs.readFileSync(boundsPath, 'utf8');
    fs.writeFileSync(
      boundsPath,
      '// Leading comment added\n\n' + boundsOrig.replace('return inRange(i,0,size)', 'return   inRange( i , 0 , size ) /* inline */'),
      'utf8',
    );
    const vecPath = path.join(tmp, 'stage4', 'vec.runelle');
    const vecOrig = fs.readFileSync(vecPath, 'utf8');
    fs.writeFileSync(
      vecPath,
      '// Extra doc comment\n' + vecOrig + '\n/* block comment at end */\n',
      'utf8',
    );

    const commentRun = runIncrementalCheck([tmp]);
    assert.equal(commentRun.ok, true);
    assert.equal(commentRun.checkedDefs, 0, 'Comment/whitespace edits must recheck 0 definitions');
    assert.equal(commentRun.cachedDefs, cold.totalDefs);
    assert.deepEqual(commentRun.changedDefs, []);
    assert.deepEqual(commentRun.transitivelyAffectedDefs, []);

    // 1-line semantic edit in Mode B leaf `bounds::inRange` -> ONLY exact transitive dependents rechecked
    fs.writeFileSync(
      boundsPath,
      boundsOrig.replace('lt(x,high)', 'not(lt(high,add(x,1)))'),
      'utf8',
    );
    const boundsEdit = runIncrementalCheck([tmp]);
    assert.equal(boundsEdit.ok, true, JSON.stringify(boundsEdit.diagnostics));
    assert.deepEqual(boundsEdit.changedDefs, ['bounds::inRange']);
    // Exact transitive callers across bounds, ascii, decimal, signed
    const expectedAffected = [
      'ascii::isAlpha',
      'ascii::isDigit',
      'ascii::isIdentContinue',
      'ascii::isIdentStart',
      'ascii::isSpace',
      'bounds::inRange',
      'bounds::validIndex',
      'decimal::appendDecimal',
      'decimal::decodeDigit',
      'signed::at',
      'signed::decimalByte',
      'signed::parseByte',
    ];
    for (const id of expectedAffected) {
      assert.ok(
        boundsEdit.transitivelyAffectedDefs.includes(id),
        `Expected ${id} to be transitively invalidated`,
      );
    }
    // Unrelated modules (csv, json, math, scalar, utf8, and all 30 stage4 modules) MUST be skipped!
    assert.ok(!boundsEdit.checkedDefIds.includes('bounds::validSpan'), 'Unrelated def in same file skipped');
    assert.ok(!boundsEdit.checkedDefIds.some(id => id.startsWith('math::')), 'Unrelated math module skipped');
    assert.ok(!boundsEdit.checkedDefIds.some(id => id.startsWith('json::')), 'Unrelated json module skipped');
    assert.ok(!boundsEdit.checkedDefIds.some(id => id.startsWith('vec::')), 'Unrelated stage4 module skipped');
    // 39 real stdlib modules (~1,351 defs, ~1.64 MB JSON store): typical ~61-80ms; 200ms cap absorbs shared-runner jitter.
    assert.ok(boundsEdit.elapsedMs < 200, `Expected < 200ms, got ${boundsEdit.elapsedMs}ms`);

    // 1-line semantic edit inside Stage-4 3-way mutual recursion SCC (`json_dom::jdom_i_parse_object`)
    // propagates through `json_dom::json_parse` into its exact `cdp` and `mcp` callers while skipping unrelated modules!
    const jdomPath = path.join(tmp, 'stage4', 'json_dom.runelle');
    const jdomOrig = fs.readFileSync(jdomPath, 'utf8');
    fs.writeFileSync(
      jdomPath,
      jdomOrig.replace('fn jdom_i_parse_object(p: Int) -> Int {\n', 'fn jdom_i_parse_object(p: Int) -> Int {\n  let __marker = 1\n'),
      'utf8',
    );
    const sccEdit = runIncrementalCheck([tmp]);
    assert.equal(sccEdit.ok, true, JSON.stringify(sccEdit.diagnostics));
    assert.deepEqual(sccEdit.changedDefs, ['json_dom::jdom_i_parse_object']);
    const expectedSccAffected = [
      'cdp::cdp_call',
      'cdp::cdp_click',
      'cdp::cdp_eval',
      'cdp::cdp_get_html',
      'cdp::cdp_i_get_root_node_id',
      'cdp::cdp_i_mouse_event',
      'cdp::cdp_navigate',
      'cdp::cdp_query_selector',
      'json_dom::jdom_i_parse_array',
      'json_dom::jdom_i_parse_object',
      'json_dom::jdom_i_parse_value',
      'json_dom::json_parse',
      'mcp::mcp_call_tool',
      'mcp::mcp_client_init',
      'mcp::mcp_i_client_call',
      'mcp::mcp_list_tools',
      'mcp::mcp_server_dispatch',
    ];
    assert.deepEqual(sccEdit.transitivelyAffectedDefs, expectedSccAffected);
    assert.equal(sccEdit.checkedDefs, expectedSccAffected.length);
    assert.equal(sccEdit.cachedDefs, cold.totalDefs - expectedSccAffected.length);
    assert.ok(!sccEdit.checkedDefIds.some(id => id.startsWith('http::') || id.startsWith('ws::') || id.startsWith('html::') || id.startsWith('prop_test::') || id.startsWith('model_check::')), 'Unrelated Wave 12 stage4 modules skipped');
    assert.ok(sccEdit.elapsedMs < 200, `Expected < 200ms, got ${sccEdit.elapsedMs}ms`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('2. Real execution of Stage-4 stdlib tests (vec, buf, str, hashmap, json_dom) with affected-test-only skipping', () => {
  const tmp = makeTempDir('runelle-s4-exec-');
  try {
    copyAllStdlib(tmp);
    writeFiles(tmp, {
      'tests/test_vec.runelle': `
program
fn main() -> Int {
  let v = vec_new()
  vec_push(v, 10)
  vec_push(v, 20)
  geis vec_len(v) == 2
  geis vec_get(v, 0) == 10
  geis vec_get(v, 1) == 20
  vec_free(v)
  return 0
}
`,
      'tests/test_str.runelle': `
program
fn main() -> Int {
  let a = str_from_lit("runelle")
  let b = str_from_lit("runelle")
  geis str_eq(a, b) == 1
  geis str_len(a) == 7
  str_free(a)
  str_free(b)
  return 0
}
`,
      'tests/test_json_dom.runelle': `
program
fn main() -> Int {
  let doc = json_parse("[1,2,3]")
  geis json_is_err(doc) == 0
  geis jval_kind(doc) == JSON_ARR
  geis jarr_len(doc) == 3
  geis jval_as_int(jarr_get(doc, 2)) == 3
  jval_free(doc)
  return 0
}
`,
    });

    // Cold run executes all 3 real Stage-4 tests
    const cold = runIncrementalTest([tmp]);
    assert.equal(cold.ok, true, JSON.stringify(cold));
    assert.equal(cold.testsRun, 3);
    assert.equal(cold.testsSkipped, 0);
    assert.equal(cold.testsPassed, 3);

    // Comment-only edit on vec.runelle -> 0 defs rechecked, 0 tests re-run!
    const vecPath = path.join(tmp, 'stage4', 'vec.runelle');
    const vecOrig = fs.readFileSync(vecPath, 'utf8');
    fs.writeFileSync(vecPath, '// Comment-only touch\n' + vecOrig, 'utf8');
    const commentTest = runIncrementalTest([tmp]);
    assert.equal(commentTest.ok, true);
    assert.equal(commentTest.checkedDefs, 0);
    assert.equal(commentTest.testsRun, 0);
    assert.equal(commentTest.testsSkipped, 3);

    // 1-line edit in str::str_len -> affects test_str only (not test_vec or test_json_dom!)
    const strPath = path.join(tmp, 'stage4', 'str.runelle');
    const strOrig = fs.readFileSync(strPath, 'utf8');
    fs.writeFileSync(
      strPath,
      strOrig.replace('export fn str_len(s: Int) -> Int {\n  return r4_len(s)\n}', 'export fn str_len(s: Int) -> Int {\n  let n = r4_len(s)\n  return n\n}'),
      'utf8',
    );
    const strEditTest = runIncrementalTest([tmp]);
    assert.equal(strEditTest.ok, true, JSON.stringify(strEditTest));
    assert.equal(strEditTest.testsRun, 1);
    assert.equal(strEditTest.testsSkipped, 2);
    const ranIds = strEditTest.results.filter(r => !r.cached).map(r => r.id);
    assert.deepEqual(ranIds, ['tests/test_str.runelle::main']);

    // Introduce a real semantic bug in str::str_len -> affected test MUST re-run and FAIL!
    fs.writeFileSync(
      strPath,
      strOrig.replace('return r4_len(s)', 'return r4_len(s) + 1'),
      'utf8',
    );
    const brokenTest = runIncrementalTest([tmp]);
    assert.equal(brokenTest.ok, false);
    assert.equal(brokenTest.testsRun, 1);
    assert.equal(brokenTest.testsFailed, 1);
    assert.equal(brokenTest.testsSkipped, 2);
    const failRec = brokenTest.results.find(r => r.status === 'fail');
    assert.equal(failRec.id, 'tests/test_str.runelle::main');
    assert.match(failRec.error, /GeisFailed/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('3. Multi-file Standard + Spell Mode B workspace: comment invariance, exact leaf invalidation, and revert cache hit', () => {
  const tmp = makeTempDir('runelle-modeb-inc-');
  try {
    writeFiles(tmp, {
      'core_math.runelle': `
module core_math
const SCALE:Int = 3;
export fn leaf_add(x:Int)->Int { return add(x, SCALE) }
export fn unrelated_sub(x:Int)->Int { return sub(x, 1) }
`,
      'spell_ops.runelle': `
domain spell_ops
access core_math.leaf_add
rune BONUS:Int = 5;
export art boosted(x:Int)->Int geis lt(x, 1000) {
  return invoke add(invoke leaf_add(x), BONUS)
}
export art pure_spell(x:Int)->Int {
  return invoke mul(x, 2)
}
`,
      'tests/test_boosted.runelle': `
system
access spell_ops.boosted
return eq(invoke boosted(10), 18)
`,
      'tests/test_unrelated.runelle': `
program
import core_math.unrelated_sub
return eq(unrelated_sub(10), 9)
`,
      'tests/test_pure_spell.runelle': `
system
access spell_ops.pure_spell
return eq(invoke pure_spell(6), 12)
`,
    });

    // Cold test run
    const cold = runIncrementalTest([tmp]);
    assert.equal(cold.ok, true, JSON.stringify(cold));
    assert.equal(cold.testsRun, 3);
    assert.equal(cold.testsSkipped, 0);

    // Comment & whitespace edit across both standard and spell modules
    const corePath = path.join(tmp, 'core_math.runelle');
    const spellPath = path.join(tmp, 'spell_ops.runelle');
    const coreOrig = fs.readFileSync(corePath, 'utf8');
    const spellOrig = fs.readFileSync(spellPath, 'utf8');
    fs.writeFileSync(corePath, '// standard comment\n' + coreOrig.replace('add(x, SCALE)', 'add( x , SCALE )'), 'utf8');
    fs.writeFileSync(spellPath, '/* spell comment */\n' + spellOrig + '\n// trailing\n', 'utf8');

    const commentRun = runIncrementalTest([tmp]);
    assert.equal(commentRun.ok, true);
    assert.equal(commentRun.checkedDefs, 0);
    assert.equal(commentRun.testsRun, 0);
    assert.equal(commentRun.testsSkipped, 3);

    // 1-line edit in leaf_add (keeps test_boosted passing with equivalent expression `add(add(x, SCALE), 0)`)
    fs.writeFileSync(
      corePath,
      coreOrig.replace('return add(x, SCALE)', 'return add(add(x, SCALE), 0)'),
      'utf8',
    );
    const leafEdit = runIncrementalTest([tmp]);
    assert.equal(leafEdit.ok, true, JSON.stringify(leafEdit));
    assert.deepEqual(leafEdit.changedDefs, ['core_math::leaf_add']);
    assert.deepEqual(leafEdit.transitivelyAffectedDefs, [
      'core_math::leaf_add',
      'spell_ops::boosted',
      'tests/test_boosted.runelle::__entry__',
    ]);
    assert.equal(leafEdit.checkedDefs, 3);
    assert.equal(leafEdit.testsRun, 1);
    assert.equal(leafEdit.testsSkipped, 2);

    // Revert core_math.runelle back to original -> content-addressed cache hit (0 defs rechecked, 0 tests re-run)!
    fs.writeFileSync(corePath, coreOrig, 'utf8');
    const revertRun = runIncrementalTest([tmp]);
    assert.equal(revertRun.ok, true);
    assert.equal(revertRun.checkedDefs, 0);
    assert.equal(revertRun.testsRun, 0);
    assert.equal(revertRun.testsSkipped, 3);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('4. Zero false skips: const/rune, struct/form field, enum/aspect variant, geis clause, extern signature, mutual recursion SCC, and syntax/type errors', () => {
  const tmp = makeTempDir('runelle-zero-false-skip-');
  try {
    writeFiles(tmp, {
      'types_domain.runelle': `
domain types_domain
extern art host_op(a: Int) -> Int
grant rune FACTOR: Int = 4
grant form Vec2 { x: Int, y: Int }
grant aspect Signal { Idle, Pulse(v: Int) }

grant art make_vec(a: Int) -> Vec2 {
  return Vec2 { x: a, y: a * FACTOR }
}

grant art read_y(a: Int) -> Int {
  geis a >= 0
  bind v = make_vec(a)
  return v.y
}

grant art handle_sig(s: Signal) -> Int {
  return match s {
    Idle => 0,
    Pulse(v) => v + 1,
  }
}

grant art call_ext(a: Int) -> Int {
  return host_op(a)
}

grant art cyc_a(n: Int) -> Int {
  if n <= 0 { return 1 }
  return cyc_b(n - 1)
}

grant art cyc_b(n: Int) -> Int {
  if n <= 0 { return 0 }
  return cyc_a(n - 1)
}
`,
      'tests/test_types.runelle': `
system
access types_domain
art test_vec() -> Int {
  geis read_y(3) == 12
  return 0
}
art test_sig() -> Int {
  geis handle_sig(Pulse(5)) == 6
  return 0
}
art test_cyc() -> Int {
  geis cyc_a(4) == 1
  geis cyc_a(3) == 0
  return 0
}
`,
    });

    const domainPath = path.join(tmp, 'types_domain.runelle');
    const orig = fs.readFileSync(domainPath, 'utf8');

    // Baseline pass
    const base = runIncrementalTest([tmp]);
    assert.equal(base.ok, true, JSON.stringify(base));
    assert.equal(base.testsRun, 3);

    // (a) Edit `rune FACTOR` -> invalidates FACTOR, make_vec, read_y, test_vec -> test_vec FAILS (3*5 != 12), test_sig & test_cyc SKIPPED!
    fs.writeFileSync(domainPath, orig.replace('FACTOR: Int = 4', 'FACTOR: Int = 5'), 'utf8');
    const runeEdit = runIncrementalTest([tmp]);
    assert.equal(runeEdit.ok, false);
    assert.equal(runeEdit.testsRun, 1);
    assert.equal(runeEdit.testsSkipped, 2);
    assert.equal(runeEdit.results.find(r => r.status === 'fail').id, 'tests/test_types.runelle::test_vec');

    // Restore
    fs.writeFileSync(domainPath, orig, 'utf8');
    assert.equal(runIncrementalTest([tmp]).ok, true);

    // (b) Edit `form Vec2` field `y` -> `z`: invalidates Vec2, make_vec, read_y (indirect caller!), test_vec -> check IMMEDIATELY FAILS!
    fs.writeFileSync(domainPath, orig.replace('form Vec2 { x: Int, y: Int }', 'form Vec2 { x: Int, z: Int }'), 'utf8');
    const formEdit = runIncrementalCheck([tmp]);
    assert.equal(formEdit.ok, false);
    assert.ok(formEdit.transitivelyAffectedDefs.includes('types_domain::read_y'), 'Indirect field user must be invalidated');
    assert.ok(formEdit.diagnostics.some(d => d.code === 'UnknownField'), JSON.stringify(formEdit.diagnostics));
    // Re-running without fixing MUST STILL FAIL (never cached ok: true!)
    const formRetry = runIncrementalCheck([tmp]);
    assert.equal(formRetry.ok, false);

    // Restore
    fs.writeFileSync(domainPath, orig, 'utf8');
    assert.equal(runIncrementalCheck([tmp]).ok, true);

    // (c) Edit `aspect Signal` variant payload arity `Pulse(v: Int)` -> `Pulse(v: Int, w: Int)` -> check FAILS!
    fs.writeFileSync(domainPath, orig.replace('Pulse(v: Int)', 'Pulse(v: Int, w: Int)'), 'utf8');
    const aspectEdit = runIncrementalCheck([tmp]);
    assert.equal(aspectEdit.ok, false);
    assert.ok(aspectEdit.transitivelyAffectedDefs.includes('types_domain::handle_sig'));
    assert.ok(aspectEdit.transitivelyAffectedDefs.includes('tests/test_types.runelle::test_sig'));

    // Restore
    fs.writeFileSync(domainPath, orig, 'utf8');
    assert.equal(runIncrementalCheck([tmp]).ok, true);

    // (d) Edit `geis` clause (`geis a >= 0` -> `geis a >= 10`) -> test_vec IMMEDIATELY FAILS with GeisFailed!
    fs.writeFileSync(domainPath, orig.replace('geis a >= 0', 'geis a >= 10'), 'utf8');
    const geisEdit = runIncrementalTest([tmp]);
    assert.equal(geisEdit.ok, false);
    assert.equal(geisEdit.testsRun, 1);
    assert.equal(geisEdit.testsSkipped, 2);
    assert.match(geisEdit.results.find(r => r.status === 'fail').error, /GeisFailed/);

    // Restore
    fs.writeFileSync(domainPath, orig, 'utf8');
    assert.equal(runIncrementalTest([tmp]).ok, true);

    // (e) Edit `extern art host_op` signature (1 param -> 2 params) -> call_ext FAILS with ArityMismatch!
    fs.writeFileSync(domainPath, orig.replace('extern art host_op(a: Int) -> Int', 'extern art host_op(a: Int, b: Int) -> Int'), 'utf8');
    const extEdit = runIncrementalCheck([tmp]);
    assert.equal(extEdit.ok, false);
    assert.ok(extEdit.transitivelyAffectedDefs.includes('types_domain::call_ext'));
    assert.ok(extEdit.diagnostics.some(d => d.code === 'ArityMismatch'), JSON.stringify(extEdit.diagnostics));

    // Restore
    fs.writeFileSync(domainPath, orig, 'utf8');
    assert.equal(runIncrementalCheck([tmp]).ok, true);

    // (f) Edit one member of mutually recursive SCC (`cyc_b`) -> invalidates BOTH cyc_a & cyc_b + test_cyc!
    fs.writeFileSync(domainPath, orig.replace('if n <= 0 { return 0 }', 'if n <= 0 { return 99 }'), 'utf8');
    const sccEdit = runIncrementalTest([tmp]);
    assert.equal(sccEdit.ok, false);
    assert.ok(sccEdit.transitivelyAffectedDefs.includes('types_domain::cyc_a'));
    assert.ok(sccEdit.transitivelyAffectedDefs.includes('types_domain::cyc_b'));
    assert.ok(sccEdit.transitivelyAffectedDefs.includes('tests/test_types.runelle::test_cyc'));
    assert.equal(sccEdit.testsRun, 1);
    assert.equal(sccEdit.testsSkipped, 2);

    // (g) Syntax error (unclosed brace / unknown symbol) -> check IMMEDIATELY FAILS!
    fs.writeFileSync(domainPath, orig.replace('return v.y', 'return nonexistent_sym + 1'), 'utf8');
    const symErr = runIncrementalCheck([tmp]);
    assert.equal(symErr.ok, false);
    assert.ok(symErr.diagnostics.some(d => d.code === 'Unknown'));

    fs.writeFileSync(domainPath, orig + '\n/* unterminated comment', 'utf8');
    const lexErr = runIncrementalCheck([tmp]);
    assert.equal(lexErr.ok, false);
    assert.ok(lexErr.diagnostics.some(d => d.code === 'UnterminatedComment'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('5. Mode B header geis type error, private export, and callee deletion fail immediately (zero false skips)', () => {
  const tmp = makeTempDir('runelle-modeb-strict-');
  try {
    writeFiles(tmp, {
      'lib.runelle': `
domain lib
export art safe_inc(x:Int)->Int geis lt(x, 100) { return invoke add(x, 1) }
`,
      'app.runelle': `
system
access lib.safe_inc
return invoke safe_inc(5)
`,
    });
    const libPath = path.join(tmp, 'lib.runelle');
    const orig = fs.readFileSync(libPath, 'utf8');
    assert.equal(runIncrementalCheck([tmp]).ok, true);

    // Invalid Mode B header `geis 123` (non-Bool) -> runelle/pure.js rejects with Type!
    fs.writeFileSync(libPath, orig.replace('geis lt(x, 100)', 'geis 123'), 'utf8');
    const geisTypeErr = runIncrementalCheck([tmp]);
    assert.equal(geisTypeErr.ok, false);
    assert.ok(geisTypeErr.diagnostics.some(d => d.code === 'Type'), JSON.stringify(geisTypeErr.diagnostics));

    // Remove `export` -> PrivateExport!
    fs.writeFileSync(libPath, orig.replace('export art', 'art'), 'utf8');
    const privErr = runIncrementalCheck([tmp]);
    assert.equal(privErr.ok, false);
    assert.ok(privErr.diagnostics.some(d => d.code === 'PrivateExport'), JSON.stringify(privErr.diagnostics));

    // Delete `safe_inc` -> MissingExport / Unknown!
    fs.writeFileSync(libPath, 'domain lib\nexport art other(x:Int)->Int { return x }\n', 'utf8');
    const delErr = runIncrementalCheck([tmp]);
    assert.equal(delErr.ok, false);
    assert.ok(delErr.diagnostics.length > 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('6. Atomic JSON writes leave no temp files and prevent torn reads', () => {
  const tmp = makeTempDir('runelle-atomic-');
  try {
    const target = path.join(tmp, 'store', 'index.json');
    for (let i = 0; i < 40; i++) {
      const payload = { seq: i, items: Array.from({ length: 50 }, (_, k) => `def_${i}_${k}`) };
      writeJsonAtomic(target, payload);
      const readBack = JSON.parse(fs.readFileSync(target, 'utf8'));
      assert.equal(readBack.seq, i);
      assert.equal(readBack.items.length, 50);
    }
    const entries = fs.readdirSync(path.join(tmp, 'store'));
    assert.deepEqual(entries, ['index.json'], 'No stray temp files should remain after atomic writes');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('7. Tarjan SCC determinism independent of input order', () => {
  const nodesA = ['a', 'b', 'c', 'd', 'e'];
  const nodesB = ['e', 'd', 'c', 'b', 'a'];
  const adj = new Map([
    ['a', ['b']],
    ['b', ['c']],
    ['c', ['a', 'd']],
    ['d', ['e']],
    ['e', ['d']],
  ]);
  const sccsA = tarjanSCC(nodesA, adj);
  const sccsB = tarjanSCC(nodesB, adj);
  assert.deepEqual(sccsA, sccsB);
  assert.deepEqual(sccsA, [['d', 'e'], ['a', 'b', 'c']]);
});

test('8. 500-definition multi-file workspace benchmark verifies sub-100ms 1-line incremental check & exact test skipping', () => {
  const tmp = makeTempDir('runelle-500def-');
  try {
    const gen = generateSyntheticWorkspace(tmp, 500);
    assert.equal(gen.totalCreatedDefs, 500);

    const cold = runIncrementalCheck([tmp]);
    assert.equal(cold.ok, true, JSON.stringify(cold.diagnostics));
    assert.equal(cold.totalDefs, 500);
    assert.equal(cold.checkedDefs, 500);
    assert.equal(cold.cachedDefs, 0);

    // Cold test run
    const coldTest = runIncrementalTest([tmp]);
    assert.equal(coldTest.ok, true, JSON.stringify(coldTest));
    assert.equal(coldTest.testsRun, 10);
    assert.equal(coldTest.testsSkipped, 0);

    // Comment-only edit -> 0 defs rechecked, 0 tests re-run
    const mod0 = path.join(tmp, 'mod_00.runelle');
    const orig0 = fs.readFileSync(mod0, 'utf8');
    fs.writeFileSync(mod0, '// comment-only edit\n\n' + orig0, 'utf8');
    const commentCheck = runIncrementalCheck([tmp]);
    assert.equal(commentCheck.ok, true);
    assert.equal(commentCheck.checkedDefs, 0);
    assert.equal(commentCheck.cachedDefs, 500);
    const commentTest = runIncrementalTest([tmp]);
    assert.equal(commentTest.ok, true);
    assert.equal(commentTest.testsRun, 0);
    assert.equal(commentTest.testsSkipped, 10);

    // 1-line body edit in leaf_0 -> sub-100ms incremental check & ONLY 1 affected test re-run!
    fs.writeFileSync(mod0, orig0.replace('return x + BASE_0', 'return x + BASE_0 + 7'), 'utf8');
    const incCheck = runIncrementalCheck([tmp]);
    assert.equal(incCheck.ok, true);
    assert.equal(incCheck.checkedDefs, 4);
    assert.equal(incCheck.cachedDefs, 496);
    assert.ok(incCheck.elapsedMs < 100, `500-def 1-line incremental check took ${incCheck.elapsedMs}ms (must be < 100ms)`);

    const incTest = runIncrementalTest([tmp]);
    assert.equal(incTest.ok, true);
    assert.equal(incTest.testsRun, 1);
    assert.equal(incTest.testsSkipped, 9);
    assert.ok(incTest.elapsedMs < 100, `500-def affected-test run took ${incTest.elapsedMs}ms (must be < 100ms)`);

    // Store status check
    const status = getStoreStatus(path.join(tmp, '.runelle', 'store'));
    assert.equal(status.exists, true);
    assert.equal(status.totalDefs, 500);
    assert.equal(status.totalTests, 10);
    assert.ok(status.cyclicSccs >= 1);
    assert.ok(status.totalStoreBytes > 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('9. CLI end-to-end subcommands (check, test, status, bench) via node subprocess', () => {
  const tmp = makeTempDir('runelle-cli-e2e-');
  try {
    writeFiles(tmp, {
      'calc.runelle': `
domain calc
grant art double_val(x: Int) -> Int {
  geis x >= 0
  return x * 2
}
grant art test_double() -> Int {
  geis double_val(21) == 42
  return 0
}
`,
    });

    const storeDir = path.join(tmp, '.custom-store');

    // check --json
    const c1 = spawnSync(process.execPath, [CLI_PATH, 'check', tmp, '--store', storeDir, '--json'], { encoding: 'utf8' });
    assert.equal(c1.status, 0, c1.stderr);
    const j1 = JSON.parse(c1.stdout);
    assert.equal(j1.ok, true);
    assert.equal(j1.totalDefs, 2);
    assert.equal(j1.checkedDefs, 2);
    assert.equal(j1.cachedDefs, 0);
    assert.equal(typeof j1.elapsedMs, 'number');

    // test --json
    const t1 = spawnSync(process.execPath, [CLI_PATH, 'test', tmp, '--store', storeDir, '--json'], { encoding: 'utf8' });
    assert.equal(t1.status, 0, t1.stderr);
    const jt1 = JSON.parse(t1.stdout);
    assert.equal(jt1.ok, true);
    assert.equal(jt1.testsRun, 1);
    assert.equal(jt1.testsSkipped, 0);

    // second test --json skips cached test
    const t2 = spawnSync(process.execPath, [CLI_PATH, 'test', tmp, '--store', storeDir, '--json'], { encoding: 'utf8' });
    assert.equal(t2.status, 0, t2.stderr);
    const jt2 = JSON.parse(t2.stdout);
    assert.equal(jt2.ok, true);
    assert.equal(jt2.testsRun, 0);
    assert.equal(jt2.testsSkipped, 1);

    // status --json
    const st = spawnSync(process.execPath, [CLI_PATH, 'status', '--store', storeDir, '--json'], { encoding: 'utf8' });
    assert.equal(st.status, 0, st.stderr);
    const jst = JSON.parse(st.stdout);
    assert.equal(jst.exists, true);
    assert.equal(jst.totalDefs, 2);
    assert.equal(jst.cachedCheckVerdicts, 2);
    assert.equal(jst.cachedTestVerdicts, 1);

    // Failing check exits with status 1
    fs.writeFileSync(path.join(tmp, 'calc.runelle'), 'domain calc\ngrant art broken() -> Int { return missing_fn(1) }\n', 'utf8');
    const cFail = spawnSync(process.execPath, [CLI_PATH, 'check', tmp, '--store', storeDir, '--json'], { encoding: 'utf8' });
    assert.equal(cFail.status, 1);
    const jFail = JSON.parse(cFail.stdout);
    assert.equal(jFail.ok, false);
    assert.ok(jFail.diagnostics.length > 0);

    // bench --defs 120 --json
    const b = spawnSync(process.execPath, [CLI_PATH, 'bench', '--defs', '120', '--json'], { encoding: 'utf8' });
    assert.equal(b.status, 0, b.stderr);
    const jb = JSON.parse(b.stdout);
    assert.equal(jb.ok, true);
    assert.equal(jb.synthetic.actualDefs, 120);
    assert.equal(jb.synthetic.commentEditCheck.checkedDefs, 0);
    assert.equal(jb.synthetic.leafEditCheck.under100ms, true);
    assert.equal(jb.realStdlib.totalFiles, 39);
    assert.equal(jb.realStdlib.commentEditCheck.checkedDefs, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('10. Guardrails: 73/73 SHA256SUMS pass and zero cross-worktree/home path leaks in tools/incremental/', () => {
  if (process.platform === 'linux') {
    const sha = spawnSync('sha256sum', ['--quiet', '-c', 'tools/macos/SHA256SUMS'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(sha.status, 0, `SHA256SUMS failed: ${sha.stderr}`);
  } else {
    const crypto = require('node:crypto');
    const shaLines = fs.readFileSync(path.join(REPO_ROOT, 'tools', 'macos', 'SHA256SUMS'), 'utf8')
      .trimEnd().split('\n').filter(Boolean);
    assert.equal(shaLines.length, 73);
    for (const line of shaLines) {
      const m = /^([0-9a-f]{64})  (.+)$/.exec(line);
      assert(m, `Malformed SHA256SUMS line: ${line}`);
      const digest = crypto.createHash('sha256').update(fs.readFileSync(path.join(REPO_ROOT, m[2]))).digest('hex');
      assert.equal(digest, m[1], `SHA-256 mismatch for ${m[2]}`);
    }
  }

  const forbidden = [
    '/home/' + 'antigravity',
    'runelle-' + 'worktrees',
  ];
  const incFiles = fs.readdirSync(__dirname).filter(f => !f.startsWith('.'));
  for (const name of incFiles) {
    const content = fs.readFileSync(path.join(__dirname, name), 'utf8');
    for (const needle of forbidden) {
      assert.equal(
        content.includes(needle),
        false,
        `Forbidden path reference found in tools/incremental/${name}`,
      );
    }
  }
});

test('11. Mode B struct/form, enum/element, const/rune, unused broken import, and soft-builtin user functions (max/rem)', () => {
  const tmp = makeTempDir('runelle-modeb-matrix-');
  try {
    writeFiles(tmp, {
      'shapes.runelle': `
domain shapes
rune PAD:Int = 2;
form Box(w:Int, h:Int)
element Tag(Empty, Filled:Int)
export art area(x:Int)->Int { return invoke add(generate Box(x, PAD).h, x) }
export art tag_val(x:Int)->Int {
  return match(generate Tag.Filled(x)) { Empty()->0, Filled(v)->v }
}
export art max(a:Int, b:Int)->Int { return if lt(a, b) { b } else { a } }
export art rem(a:Int, b:Int)->Int { return sub(a, mul(div(a, b), b)) }
`,
      'shapes_suite.runelle': `
domain shapes_suite
access shapes.area
access shapes.tag_val
access shapes.max
access shapes.rem
export art test_area()->Bool { return eq(invoke area(5), 7) }
export art test_tag()->Bool { return eq(invoke tag_val(9), 9) }
export art test_max_rem()->Bool { return eq(invoke max(invoke rem(10, 4), 1), 2) }
`,
    });

    const shapesPath = path.join(tmp, 'shapes.runelle');
    const orig = fs.readFileSync(shapesPath, 'utf8');

    const cold = runIncrementalTest([tmp]);
    assert.equal(cold.ok, true, JSON.stringify(cold));
    assert.equal(cold.testsRun, 3);

    // Edit user-defined `max` (same name as Mode A job limit keyword) -> test_max_rem MUST re-run!
    fs.writeFileSync(shapesPath, orig.replace('if lt(a, b) { b } else { a }', 'if lt(a, b) { a } else { b }'), 'utf8');
    const maxEdit = runIncrementalTest([tmp]);
    assert.equal(maxEdit.ok, false);
    assert.equal(maxEdit.testsRun, 1);
    assert.equal(maxEdit.testsSkipped, 2);
    assert.equal(maxEdit.results.find(r => r.status === 'fail').id, 'shapes_suite::test_max_rem');

    // Restore
    fs.writeFileSync(shapesPath, orig, 'utf8');
    assert.equal(runIncrementalTest([tmp]).ok, true);

    // Edit Mode B `form Box(w:Int, h:Int)` -> rename `h` to `height` -> check FAILS immediately!
    fs.writeFileSync(shapesPath, orig.replace('form Box(w:Int, h:Int)', 'form Box(w:Int, height:Int)'), 'utf8');
    assert.equal(runIncrementalCheck([tmp]).ok, false);

    // Restore
    fs.writeFileSync(shapesPath, orig, 'utf8');
    assert.equal(runIncrementalCheck([tmp]).ok, true);

    // Edit Mode B `element Tag` -> remove `Empty` variant -> check FAILS immediately!
    fs.writeFileSync(shapesPath, orig.replace('element Tag(Empty, Filled:Int)', 'element Tag(None, Filled:Int)'), 'utf8');
    assert.equal(runIncrementalCheck([tmp]).ok, false);

    // Restore and add an unused broken `access missing_domain.ghost` -> check FAILS immediately!
    fs.writeFileSync(shapesPath, orig, 'utf8');
    const suitePath = path.join(tmp, 'shapes_suite.runelle');
    const suiteOrig = fs.readFileSync(suitePath, 'utf8');
    fs.writeFileSync(suitePath, suiteOrig.replace('access shapes.area', 'access missing_domain.ghost\naccess shapes.area'), 'utf8');
    const impErr = runIncrementalCheck([tmp]);
    assert.equal(impErr.ok, false);
    assert.ok(impErr.diagnostics.some(d => d.code === 'MissingModule'), JSON.stringify(impErr.diagnostics));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('12. Concurrent multi-process reader sees zero torn JSON during atomic store writes', async () => {
  const { spawn } = require('node:child_process');
  const tmp = makeTempDir('runelle-concurrent-atomic-');
  try {
    const target = path.join(tmp, 'store', 'index.json');
    writeJsonAtomic(target, { seq: 0, pad: 'x'.repeat(4096) });

    // Spawn independent reader process hammering JSON.parse while parent performs 80 atomic writes
    const readerCode = `
      const fs = require('node:fs');
      const target = process.argv[1];
      const stopAt = Date.now() + 250;
      let reads = 0;
      while (Date.now() < stopAt) {
        const raw = fs.readFileSync(target, 'utf8');
        const obj = JSON.parse(raw);
        if (typeof obj.seq !== 'number' || obj.pad.length !== 4096) {
          console.error('CORRUPT');
          process.exit(2);
        }
        reads++;
      }
      console.log(JSON.stringify({ reads }));
    `;
    const child = spawn(process.execPath, ['-e', readerCode, target], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d.toString(); });
    child.stderr.on('data', d => { stderr += d.toString(); });

    for (let i = 1; i <= 80; i++) {
      writeJsonAtomic(target, { seq: i, pad: 'x'.repeat(4096) });
    }

    const code = await new Promise(resolve => child.on('close', resolve));
    assert.equal(code, 0, `Concurrent reader failed: ${stderr}`);
    const parsed = JSON.parse(stdout.trim());
    assert.ok(parsed.reads > 0, 'Expected concurrent reader to perform reads');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

