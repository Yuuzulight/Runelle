#!/usr/bin/env node
'use strict';

// Sub-100ms Definition-Addressed Incremental Check & Affected-Test-Only CLI for Runelle.
//
// Usage:
//   node tools/incremental/runelle-fast.js check <dir-or-files...> [--store <dir>] [--json]
//   node tools/incremental/runelle-fast.js test <dir> [--store <dir>] [--json]
//   node tools/incremental/runelle-fast.js status [--store <dir>] [--json]
//   node tools/incremental/runelle-fast.js bench [--defs 500] [--json]
//
// Zero external dependencies.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

const {
  STORE_SCHEMA_VERSION,
  buildWorkspaceIndex,
  computeAffected,
  loadStore,
  saveStore,
  verdictKey,
  discoverRunelleFiles,
} = require('./store');

const {
  checkDefinitions,
  executeTestEntry,
  buildStage4Env,
} = require('./checker');

function roundMs(ms) {
  return Math.round(ms * 100) / 100;
}

function defaultStoreDir(rootDir) {
  return path.join(rootDir, '.runelle', 'store');
}

function runIncrementalCheck(targets, options = {}) {
  const t0 = performance.now();
  const { rootDir, files } = discoverRunelleFiles(targets);
  const storeDir = options.storeDir ? path.resolve(options.storeDir) : defaultStoreDir(rootDir);

  const { index: prevIndex, verdicts } = loadStore(storeDir);
  const nextIndex = buildWorkspaceIndex(files, prevIndex);
  const affected = computeAffected(prevIndex, nextIndex);

  const sourceByRel = new Map();
  for (const f of files) sourceByRel.set(f.relPath, f.content);

  const allDefIds = Object.keys(nextIndex.defs).sort();
  const defsToCheck = [];
  const cachedDefIds = [];

  for (const id of allDefIds) {
    const def = nextIndex.defs[id];
    const key = verdictKey(id, def.transitiveHash);
    const cached = verdicts.checkVerdicts[key];
    const fileHasParseErr = (nextIndex.files[def.file]?.parseErrors?.length || 0) > 0;
    if (!fileHasParseErr && cached && cached.ok === true) {
      cachedDefIds.push(id);
    } else {
      defsToCheck.push(id);
    }
  }

  const checkResult = checkDefinitions(defsToCheck, nextIndex, sourceByRel);

  // Update content-addressed check verdicts (only mark ok: true when actually verified passing)
  const nowIso = new Date().toISOString();
  for (const [id, r] of checkResult.defResults.entries()) {
    const def = nextIndex.defs[id];
    if (!def) continue;
    const key = verdictKey(id, def.transitiveHash);
    if (r.ok) {
      verdicts.checkVerdicts[key] = {
        ok: true,
        defId: id,
        bodyHash: def.bodyHash,
        transitiveHash: def.transitiveHash,
        checker: r.checker,
        checkedAt: nowIso,
      };
    } else {
      // Never cache ok: true for a failing definition; record diagnostic state
      verdicts.checkVerdicts[key] = {
        ok: false,
        defId: id,
        bodyHash: def.bodyHash,
        transitiveHash: def.transitiveHash,
        checker: r.checker,
        checkedAt: nowIso,
        diagnostics: r.diagnostics,
      };
    }
  }

  const indexDirty = !prevIndex ||
    nextIndex.stats.filesReparsed > 0 ||
    Object.keys(nextIndex.files).length !== Object.keys(prevIndex.files).length;
  const verdictsDirty = !prevIndex || checkResult.defResults.size > 0;

  if (!options._skipSave && (indexDirty || verdictsDirty)) {
    saveStore(storeDir, nextIndex, verdicts, {
      writeIndex: indexDirty,
      writeVerdicts: verdictsDirty,
    });
  }
  const elapsedMs = roundMs(performance.now() - t0);

  return {
    ok: checkResult.ok,
    elapsedMs,
    totalDefs: allDefIds.length,
    checkedDefs: defsToCheck.length,
    cachedDefs: cachedDefIds.length,
    filesScanned: files.length,
    filesReparsed: nextIndex.stats.filesReparsed,
    changedDefs: affected.changedDefs,
    removedDefs: affected.removedDefs,
    transitivelyAffectedDefs: affected.transitivelyAffectedDefs,
    checkedDefIds: defsToCheck,
    cachedDefIds,
    diagnostics: checkResult.diagnostics,
    storeDir: path.relative(rootDir, storeDir) || '.runelle/store',
    _internal: { rootDir, storeDir, nextIndex, verdicts, sourceByRel, affected, indexDirty, verdictsDirty },
  };
}

function runIncrementalTest(targets, options = {}) {
  const t0 = performance.now();
  const checkOut = runIncrementalCheck(targets, { ...options, _skipSave: true });
  const { rootDir, storeDir, nextIndex, verdicts, sourceByRel, affected, indexDirty, verdictsDirty } = checkOut._internal;

  if (!checkOut.ok) {
    if (indexDirty || verdictsDirty) {
      saveStore(storeDir, nextIndex, verdicts, { writeIndex: indexDirty, writeVerdicts: verdictsDirty });
    }
    return {
      ok: false,
      elapsedMs: roundMs(performance.now() - t0),
      totalDefs: checkOut.totalDefs,
      checkedDefs: checkOut.checkedDefs,
      cachedDefs: checkOut.cachedDefs,
      totalTests: nextIndex.stats.totalTests,
      testsRun: 0,
      testsSkipped: 0,
      testsPassed: 0,
      testsFailed: 0,
      diagnostics: checkOut.diagnostics,
      results: [],
      storeDir: path.relative(rootDir, storeDir) || '.runelle/store',
    };
  }

  const testDefs = Object.values(nextIndex.defs)
    .filter(d => d.isTest)
    .sort((a, b) => a.id.localeCompare(b.id));

  let stage4Env = null;
  let testsRun = 0;
  let testsSkipped = 0;
  let testsPassed = 0;
  let testsFailed = 0;
  const results = [];
  const nowIso = new Date().toISOString();

  for (const tDef of testDefs) {
    const key = verdictKey(tDef.id, tDef.transitiveHash);
    const cached = verdicts.testVerdicts[key];
    if (cached && cached.ok === true && !options.noCache) {
      testsSkipped++;
      testsPassed++;
      results.push({
        id: tDef.id,
        file: tDef.file,
        name: tDef.name,
        mode: tDef.mode,
        status: 'skipped',
        cached: true,
        elapsedMs: 0,
        transitiveHash: tDef.transitiveHash.slice(0, 12),
      });
      continue;
    }

    if (tDef.mode === 'stage4' && !stage4Env) {
      stage4Env = buildStage4Env(nextIndex);
    }

    const tt0 = performance.now();
    const res = executeTestEntry(tDef, nextIndex, sourceByRel, stage4Env);
    const tElapsed = roundMs(performance.now() - tt0);
    testsRun++;

    if (res.ok) {
      testsPassed++;
      verdicts.testVerdicts[key] = {
        ok: true,
        testId: tDef.id,
        transitiveHash: tDef.transitiveHash,
        elapsedMs: tElapsed,
        ranAt: nowIso,
      };
      results.push({
        id: tDef.id,
        file: tDef.file,
        name: tDef.name,
        mode: tDef.mode,
        status: 'pass',
        cached: false,
        elapsedMs: tElapsed,
        transitiveHash: tDef.transitiveHash.slice(0, 12),
      });
    } else {
      testsFailed++;
      verdicts.testVerdicts[key] = {
        ok: false,
        testId: tDef.id,
        transitiveHash: tDef.transitiveHash,
        elapsedMs: tElapsed,
        error: res.error,
        ranAt: nowIso,
      };
      results.push({
        id: tDef.id,
        file: tDef.file,
        name: tDef.name,
        mode: tDef.mode,
        status: 'fail',
        cached: false,
        elapsedMs: tElapsed,
        error: res.error,
        transitiveHash: tDef.transitiveHash.slice(0, 12),
      });
    }
  }

  const writeVerdicts = verdictsDirty || testsRun > 0;
  if (indexDirty || writeVerdicts) {
    saveStore(storeDir, nextIndex, verdicts, {
      writeIndex: indexDirty,
      writeVerdicts,
    });
  }
  const elapsedMs = roundMs(performance.now() - t0);

  return {
    ok: testsFailed === 0,
    elapsedMs,
    totalDefs: checkOut.totalDefs,
    checkedDefs: checkOut.checkedDefs,
    cachedDefs: checkOut.cachedDefs,
    changedDefs: affected.changedDefs,
    transitivelyAffectedDefs: affected.transitivelyAffectedDefs,
    totalTests: testDefs.length,
    testsRun,
    testsSkipped,
    testsPassed,
    testsFailed,
    diagnostics: [],
    results,
    storeDir: path.relative(rootDir, storeDir) || '.runelle/store',
  };
}

function getStoreStatus(storeDir) {
  const absStore = path.resolve(storeDir);
  const { index, verdicts, indexPath, verdictsPath } = loadStore(absStore);
  const indexBytes = fs.existsSync(indexPath) ? fs.statSync(indexPath).size : 0;
  const verdictsBytes = fs.existsSync(verdictsPath) ? fs.statSync(verdictsPath).size : 0;

  if (!index) {
    return {
      exists: false,
      schemaVersion: STORE_SCHEMA_VERSION,
      indexBytes,
      verdictsBytes,
      totalStoreBytes: indexBytes + verdictsBytes,
      totalFiles: 0,
      totalDefs: 0,
      totalTests: 0,
      cachedCheckVerdicts: 0,
      cachedTestVerdicts: 0,
      graphEdges: 0,
      sccCount: 0,
      cyclicSccs: 0,
      maxSccSize: 0,
      dialects: {},
      modes: {},
    };
  }

  const defs = Object.values(index.defs);
  let graphEdges = 0;
  const dialects = {};
  const modes = {};
  for (const d of defs) {
    graphEdges += (d.deps || []).length;
    dialects[d.dialect] = (dialects[d.dialect] || 0) + 1;
    modes[d.mode] = (modes[d.mode] || 0) + 1;
  }

  const passingCheckVerdicts = Object.values(verdicts.checkVerdicts || {}).filter(v => v.ok).length;
  const passingTestVerdicts = Object.values(verdicts.testVerdicts || {}).filter(v => v.ok).length;

  return {
    exists: true,
    schemaVersion: index.schemaVersion,
    generatedAt: index.generatedAt,
    indexBytes,
    verdictsBytes,
    totalStoreBytes: indexBytes + verdictsBytes,
    totalFiles: Object.keys(index.files).length,
    totalDefs: defs.length,
    totalTests: defs.filter(d => d.isTest).length,
    cachedCheckVerdicts: passingCheckVerdicts,
    cachedTestVerdicts: passingTestVerdicts,
    graphEdges,
    sccCount: index.stats.sccCount,
    cyclicSccs: index.stats.cyclicSccs,
    maxSccSize: index.stats.maxSccSize,
    dialects,
    modes,
  };
}

// ============================================================================
// Reproducible Synthetic + Real-Stdlib Benchmark
// ============================================================================

function generateSyntheticWorkspace(dir, targetDefs = 500) {
  const numModules = Math.max(5, Math.min(25, Math.ceil(targetDefs / 20)));
  const defsPerModule = Math.max(4, Math.ceil(targetDefs / numModules));

  // Build `numModules` modules mixing Standard (`module`/`fn`/`struct`/`const`)
  // and Spell (`domain`/`art`/`form`/`rune`/`geis`) Stage-4 modules, including
  // a mutually recursive SCC in module 0 and independent subsystem clusters + test suites.
  let created = 0;
  const moduleFiles = [];

  for (let m = 0; m < numModules && created < targetDefs; m++) {
    const isSpell = m % 2 === 1;
    const modName = `mod_${String(m).padStart(2, '0')}`;
    const lines = [];
    lines.push(`// Synthetic benchmark module ${modName} (${isSpell ? 'spell' : 'standard'} syntax)`);
    lines.push(`${isSpell ? 'domain' : 'module'} ${modName}`);

    const remaining = targetDefs - created;
    const count = Math.min(defsPerModule, remaining);
    let localCount = 0;

    // 1. Constant / Rune
    if (localCount < count) {
      const kw = isSpell ? 'rune' : 'const';
      const exp = isSpell ? 'grant' : 'export';
      lines.push(`${exp} ${kw} BASE_${m}: Int = ${(m + 1) * 7}`);
      localCount++;
      created++;
    }

    // 2. Struct / Form
    if (localCount < count) {
      const kw = isSpell ? 'form' : 'struct';
      const exp = isSpell ? 'grant' : 'export';
      lines.push(`${exp} ${kw} Rec_${m} { a: Int, b: Int }`);
      localCount++;
      created++;
    }

    // 3. Leaf function (edited during benchmark in mod_00)
    if (localCount < count) {
      const fnKw = isSpell ? 'art' : 'fn';
      const exp = isSpell ? 'grant' : 'export';
      lines.push(`${exp} ${fnKw} leaf_${m}(x: Int) -> Int {`);
      lines.push(`  geis x >= 0`);
      lines.push(`  return x + BASE_${m}`);
      lines.push(`}`);
      localCount++;
      created++;
    }

    // 4. Chain of internal callers + optional mutual recursion pair in mod_00
    if (m === 0 && localCount + 2 <= count) {
      lines.push(`export fn even_0(n: Int) -> Int {`);
      lines.push(`  if n == 0 { return 1 }`);
      lines.push(`  return odd_0(n - 1)`);
      lines.push(`}`);
      lines.push(`export fn odd_0(n: Int) -> Int {`);
      lines.push(`  if n == 0 { return 0 }`);
      lines.push(`  return even_0(n - 1)`);
      lines.push(`}`);
      localCount += 2;
      created += 2;
    }

    // Remaining helper functions in this module
    let fnIdx = 0;
    while (localCount < count - (m < 10 ? 1 : 0)) {
      const fnKw = isSpell ? 'art' : 'fn';
      const exp = isSpell ? 'grant' : 'export';
      const bindKw = isSpell ? 'bind' : 'let';
      const fnName = `step_${m}_${fnIdx}`;
      let body;
      if (fnIdx === 0) {
        body = `  ${bindKw} v = leaf_${m}(x)\n  return v + ${fnIdx + 1}`;
      } else if (fnIdx === 1) {
        body = `  ${bindKw} v = step_${m}_0(x)\n  return v * 2 + 1`;
      } else {
        // Independent pure helpers in the same module (not depending on leaf_m)
        body = `  ${bindKw} r = Rec_${m} { a: x, b: ${fnIdx + 3} }\n  return r.a + r.b`;
      }
      lines.push(`${exp} ${fnKw} ${fnName}(x: Int) -> Int {\n${body}\n}`);
      fnIdx++;
      localCount++;
      created++;
    }

    // Add a unit test function in the first 10 modules so affected-test skipping is exercised too!
    if (localCount < count && m < 10) {
      const fnKw = isSpell ? 'art' : 'fn';
      const exp = isSpell ? 'grant' : 'export';
      lines.push(`${exp} ${fnKw} test_mod_${m}() -> Int {`);
      if (m === 0) {
        lines.push(`  geis step_0_1(3) > 0`);
        lines.push(`  geis even_0(4) == 1`);
      } else {
        lines.push(`  geis step_${m}_1(3) > 0`);
      }
      lines.push(`  return 0`);
      lines.push(`}`);
      localCount++;
      created++;
    }

    const filePath = path.join(dir, `${modName}.runelle`);
    fs.writeFileSync(filePath, lines.join('\n') + '\n', 'utf8');
    moduleFiles.push(filePath);
  }

  return { moduleFiles, totalCreatedDefs: created, numModules };
}

function runBenchmark(targetDefs = 500) {
  const repoRoot = path.resolve(__dirname, '..', '..');
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-fast-bench-'));

  try {
    // ---- Part 1: Synthetic N-definition multi-file workspace ----
    const synthDir = path.join(tmpBase, 'synth');
    fs.mkdirSync(synthDir, { recursive: true });
    const gen = generateSyntheticWorkspace(synthDir, targetDefs);

    const synthColdCheck = runIncrementalCheck([synthDir]);
    const synthNoopCheck = runIncrementalCheck([synthDir]);

    // Cold test run (all tests execute)
    const synthColdTest = runIncrementalTest([synthDir]);

    // Comment-only + whitespace edit on mod_00.runelle
    const mod0Path = path.join(synthDir, 'mod_00.runelle');
    const mod0Orig = fs.readFileSync(mod0Path, 'utf8');
    fs.writeFileSync(mod0Path, '// Added benchmark comment line\n\n' + mod0Orig + '\n/* trailing block comment */\n', 'utf8');
    const synthCommentCheck = runIncrementalCheck([synthDir]);
    const synthCommentTest = runIncrementalTest([synthDir]);

    // 1-line semantic body edit on leaf_0 in mod_00.runelle (standard syntax) -> incremental check
    const mod0Edited = mod0Orig.replace('return x + BASE_0', 'return x + BASE_0 + 1');
    fs.writeFileSync(mod0Path, mod0Edited, 'utf8');
    const synthLeafEditCheck = runIncrementalCheck([synthDir]);

    // Revert mod_00 (content-addressed cache hit) & apply fresh 1-line edit to leaf_1 in mod_01.runelle (spell syntax)
    fs.writeFileSync(mod0Path, mod0Orig, 'utf8');
    const mod1Path = path.join(synthDir, 'mod_01.runelle');
    const mod1Orig = fs.readFileSync(mod1Path, 'utf8');
    fs.writeFileSync(mod1Path, mod1Orig.replace('return x + BASE_1', 'return x + BASE_1 + 2'), 'utf8');
    const synthLeafEditTest = runIncrementalTest([synthDir]);

    // ---- Part 2: Real Runelle Stdlib (all 9 Mode B + all 11 Stage-4 = 20 modules) ----
    const stdDir = path.join(tmpBase, 'stdlib-copy');
    const stdS4Dir = path.join(stdDir, 'stage4');
    fs.mkdirSync(stdS4Dir, { recursive: true });

    const modeBModules = [
      'ascii.runelle', 'bounds.runelle', 'csv.runelle', 'decimal.runelle',
      'json.runelle', 'math.runelle', 'scalar.runelle', 'signed.runelle', 'utf8.runelle',
    ];
    for (const name of modeBModules) {
      fs.copyFileSync(path.join(repoRoot, 'stdlib', name), path.join(stdDir, name));
    }
    const stage4Modules = fs.readdirSync(path.join(repoRoot, 'stdlib', 'stage4'))
      .filter(f => f.endsWith('.runelle'))
      .sort();
    for (const name of stage4Modules) {
      fs.copyFileSync(path.join(repoRoot, 'stdlib', 'stage4', name), path.join(stdS4Dir, name));
    }

    const stdColdCheck = runIncrementalCheck([stdDir]);

    // Comment-only edit on stdlib/bounds.runelle
    const boundsPath = path.join(stdDir, 'bounds.runelle');
    const boundsOrig = fs.readFileSync(boundsPath, 'utf8');
    fs.writeFileSync(boundsPath, '// Comment-only stdlib edit\n' + boundsOrig, 'utf8');
    const stdCommentCheck = runIncrementalCheck([stdDir]);

    // 1-line semantic edit in bounds::inRange
    fs.writeFileSync(
      boundsPath,
      boundsOrig.replace('if lt(x,low) { false } else { lt(x,high) }', 'if lt(x,low) { false } else { not(lt(high,add(x,1))) }'),
      'utf8',
    );
    const stdBoundsEditCheck = runIncrementalCheck([stdDir]);

    // 1-line semantic edit inside json_dom 3-way mutual recursion SCC
    const jdomPath = path.join(stdS4Dir, 'json_dom.runelle');
    const jdomOrig = fs.readFileSync(jdomPath, 'utf8');
    fs.writeFileSync(
      jdomPath,
      jdomOrig.replace('fn jdom_i_parse_object(p: Int) -> Int {\n', 'fn jdom_i_parse_object(p: Int) -> Int {\n  let __bench_noop = 0\n'),
      'utf8',
    );
    const stdSccEditCheck = runIncrementalCheck([stdDir]);

    return {
      ok: synthColdCheck.ok && synthCommentCheck.ok && synthLeafEditCheck.ok && synthLeafEditTest.ok &&
        stdColdCheck.ok && stdCommentCheck.ok && stdBoundsEditCheck.ok && stdSccEditCheck.ok,
      synthetic: {
        targetDefs,
        actualDefs: synthColdCheck.totalDefs,
        numModules: gen.numModules,
        coldCheck: {
          elapsedMs: synthColdCheck.elapsedMs,
          checkedDefs: synthColdCheck.checkedDefs,
          cachedDefs: synthColdCheck.cachedDefs,
        },
        noopCheck: {
          elapsedMs: synthNoopCheck.elapsedMs,
          checkedDefs: synthNoopCheck.checkedDefs,
          cachedDefs: synthNoopCheck.cachedDefs,
        },
        commentEditCheck: {
          elapsedMs: synthCommentCheck.elapsedMs,
          checkedDefs: synthCommentCheck.checkedDefs,
          cachedDefs: synthCommentCheck.cachedDefs,
        },
        commentEditTest: {
          elapsedMs: synthCommentTest.elapsedMs,
          testsRun: synthCommentTest.testsRun,
          testsSkipped: synthCommentTest.testsSkipped,
        },
        leafEditCheck: {
          elapsedMs: synthLeafEditCheck.elapsedMs,
          checkedDefs: synthLeafEditCheck.checkedDefs,
          cachedDefs: synthLeafEditCheck.cachedDefs,
          under100ms: synthLeafEditCheck.elapsedMs < 100,
        },
        coldTest: {
          elapsedMs: synthColdTest.elapsedMs,
          testsRun: synthColdTest.testsRun,
          testsSkipped: synthColdTest.testsSkipped,
        },
        leafEditTest: {
          elapsedMs: synthLeafEditTest.elapsedMs,
          testsRun: synthLeafEditTest.testsRun,
          testsSkipped: synthLeafEditTest.testsSkipped,
        },
      },
      realStdlib: {
        totalFiles: stdColdCheck.filesScanned,
        modeBModules: modeBModules.length,
        stage4Modules: stage4Modules.length,
        totalDefs: stdColdCheck.totalDefs,
        coldCheck: {
          elapsedMs: stdColdCheck.elapsedMs,
          checkedDefs: stdColdCheck.checkedDefs,
          cachedDefs: stdColdCheck.cachedDefs,
        },
        commentEditCheck: {
          elapsedMs: stdCommentCheck.elapsedMs,
          checkedDefs: stdCommentCheck.checkedDefs,
          cachedDefs: stdCommentCheck.cachedDefs,
        },
        boundsLeafEditCheck: {
          elapsedMs: stdBoundsEditCheck.elapsedMs,
          checkedDefs: stdBoundsEditCheck.checkedDefs,
          cachedDefs: stdBoundsEditCheck.cachedDefs,
          under100ms: stdBoundsEditCheck.elapsedMs < 100,
        },
        jsonDomSccEditCheck: {
          elapsedMs: stdSccEditCheck.elapsedMs,
          checkedDefs: stdSccEditCheck.checkedDefs,
          cachedDefs: stdSccEditCheck.cachedDefs,
          under100ms: stdSccEditCheck.elapsedMs < 100,
        },
      },
    };
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}

// ============================================================================
// CLI Argument Parsing & Formatting
// ============================================================================

function usage() {
  return [
    'Runelle Fast Incremental Check & Affected-Test Runner (.runelle/store)',
    '',
    'Usage:',
    '  node tools/incremental/runelle-fast.js check <dir-or-files...> [--store <dir>] [--json]',
    '  node tools/incremental/runelle-fast.js test <dir> [--store <dir>] [--json]',
    '  node tools/incremental/runelle-fast.js status [--store <dir>] [--json]',
    '  node tools/incremental/runelle-fast.js bench [--defs 500] [--json]',
  ].join('\n');
}

function parseCliArgs(argv) {
  const cmd = argv[0];
  if (!cmd || cmd === '-h' || cmd === '--help') {
    return { cmd: 'help' };
  }
  let storeDir = null;
  let json = false;
  let defs = 500;
  const positional = [];

  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') {
      json = true;
    } else if (arg === '--store') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --store');
      storeDir = argv[++i];
    } else if (arg.startsWith('--store=')) {
      storeDir = arg.slice('--store='.length);
    } else if (arg === '--defs') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --defs');
      defs = Number(argv[++i]);
      if (!Number.isInteger(defs) || defs < 10 || defs > 50000) {
        throw new Error('--defs must be an integer between 10 and 50000');
      }
    } else if (arg.startsWith('--defs=')) {
      defs = Number(arg.slice('--defs='.length));
      if (!Number.isInteger(defs) || defs < 10 || defs > 50000) {
        throw new Error('--defs must be an integer between 10 and 50000');
      }
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  return { cmd, storeDir, json, defs, positional };
}

function stripInternal(obj) {
  const copy = { ...obj };
  delete copy._internal;
  return copy;
}

function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseCliArgs(argv);
  } catch (err) {
    console.error(`runelle-fast: ${err.message}\n\n${usage()}`);
    process.exit(2);
  }

  if (args.cmd === 'help') {
    console.log(usage());
    process.exit(0);
  }

  if (args.cmd === 'check') {
    const targets = args.positional.length > 0 ? args.positional : ['.'];
    const out = stripInternal(runIncrementalCheck(targets, { storeDir: args.storeDir }));
    if (args.json) {
      console.log(JSON.stringify(out, null, 2));
    } else {
      console.log(
        `check ${out.ok ? 'PASS' : 'FAIL'} | elapsedMs=${out.elapsedMs} | totalDefs=${out.totalDefs} | checkedDefs=${out.checkedDefs} | cachedDefs=${out.cachedDefs} | ok=${out.ok}`,
      );
      for (const d of out.diagnostics) {
        console.error(`  ${d.file}:${d.line} [${d.code}] ${d.message}`);
      }
    }
    process.exit(out.ok ? 0 : 1);
  }

  if (args.cmd === 'test') {
    const targets = args.positional.length > 0 ? args.positional : ['.'];
    const out = runIncrementalTest(targets, { storeDir: args.storeDir });
    if (args.json) {
      console.log(JSON.stringify(out, null, 2));
    } else {
      for (const r of out.results) {
        const tag = r.status === 'pass' ? 'PASS' : r.status === 'skipped' ? 'SKIP' : 'FAIL';
        const suffix = r.cached ? ' (cached)' : ` (${r.elapsedMs}ms)`;
        console.log(`  [${tag}] ${r.id}${suffix}${r.error ? ' — ' + r.error : ''}`);
      }
      for (const d of out.diagnostics) {
        console.error(`  ${d.file}:${d.line} [${d.code}] ${d.message}`);
      }
      console.log(
        `test ${out.ok ? 'PASS' : 'FAIL'} | testsRun=${out.testsRun} | testsSkipped=${out.testsSkipped} | elapsedMs=${out.elapsedMs} | checkedDefs=${out.checkedDefs} | cachedDefs=${out.cachedDefs} | ok=${out.ok}`,
      );
    }
    process.exit(out.ok ? 0 : 1);
  }

  if (args.cmd === 'status') {
    const targetDir = args.positional[0] ? path.resolve(args.positional[0]) : process.cwd();
    const storeDir = args.storeDir ? path.resolve(args.storeDir) : defaultStoreDir(targetDir);
    const out = getStoreStatus(storeDir);
    if (args.json) {
      console.log(JSON.stringify(out, null, 2));
    } else if (!out.exists) {
      console.log('store status: empty (no .runelle/store/index.json found)');
    } else {
      console.log(
        `store status: files=${out.totalFiles} defs=${out.totalDefs} tests=${out.totalTests} edges=${out.graphEdges} sccs=${out.sccCount} (cyclic=${out.cyclicSccs}, max=${out.maxSccSize}) cachedChecks=${out.cachedCheckVerdicts} cachedTests=${out.cachedTestVerdicts} bytes=${out.totalStoreBytes}`,
      );
    }
    process.exit(0);
  }

  if (args.cmd === 'bench') {
    const out = runBenchmark(args.defs);
    if (args.json) {
      console.log(JSON.stringify(out, null, 2));
    } else {
      const s = out.synthetic;
      const r = out.realStdlib;
      console.log(`=== Synthetic Workspace (${s.actualDefs} defs, ${s.numModules} modules, Standard+Spell) ===`);
      console.log(`  cold check:         ${s.coldCheck.elapsedMs} ms  (checked=${s.coldCheck.checkedDefs}, cached=${s.coldCheck.cachedDefs})`);
      console.log(`  warm no-op check:   ${s.noopCheck.elapsedMs} ms  (checked=${s.noopCheck.checkedDefs}, cached=${s.noopCheck.cachedDefs})`);
      console.log(`  comment-only check: ${s.commentEditCheck.elapsedMs} ms  (checked=${s.commentEditCheck.checkedDefs}, cached=${s.commentEditCheck.cachedDefs})`);
      console.log(`  comment-only test:  ${s.commentEditTest.elapsedMs} ms  (run=${s.commentEditTest.testsRun}, skipped=${s.commentEditTest.testsSkipped})`);
      console.log(`  1-line leaf check:  ${s.leafEditCheck.elapsedMs} ms  (checked=${s.leafEditCheck.checkedDefs}, cached=${s.leafEditCheck.cachedDefs})`);
      console.log(`  cold test run:      ${s.coldTest.elapsedMs} ms  (run=${s.coldTest.testsRun}, skipped=${s.coldTest.testsSkipped})`);
      console.log(`  1-line leaf test:   ${s.leafEditTest.elapsedMs} ms  (run=${s.leafEditTest.testsRun}, skipped=${s.leafEditTest.testsSkipped})`);
      console.log(`=== Real Runelle Stdlib (${r.totalFiles} modules: ${r.modeBModules} Mode B + ${r.stage4Modules} Stage-4, ${r.totalDefs} defs) ===`);
      console.log(`  cold check:         ${r.coldCheck.elapsedMs} ms  (checked=${r.coldCheck.checkedDefs}, cached=${r.coldCheck.cachedDefs})`);
      console.log(`  comment-only check: ${r.commentEditCheck.elapsedMs} ms  (checked=${r.commentEditCheck.checkedDefs}, cached=${r.commentEditCheck.cachedDefs})`);
      console.log(`  bounds.inRange:     ${r.boundsLeafEditCheck.elapsedMs} ms  (checked=${r.boundsLeafEditCheck.checkedDefs}, cached=${r.boundsLeafEditCheck.cachedDefs})`);
      console.log(`  json_dom SCC edit:  ${r.jsonDomSccEditCheck.elapsedMs} ms  (checked=${r.jsonDomSccEditCheck.checkedDefs}, cached=${r.jsonDomSccEditCheck.cachedDefs})`);
    }
    process.exit(out.ok ? 0 : 1);
  }

  console.error(`runelle-fast: unknown command '${args.cmd}'\n\n${usage()}`);
  process.exit(2);
}

if (require.main === module) {
  main();
}

module.exports = {
  runIncrementalCheck,
  runIncrementalTest,
  getStoreStatus,
  runBenchmark,
  generateSyntheticWorkspace,
  parseCliArgs,
};
