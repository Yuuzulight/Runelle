'use strict';

// Real Incremental Checker & Test Executor for Runelle
// - Mode A (`job`): verified via runelle/check.js
// - Mode B (`program`/`system`/`module`/`domain`): verified & executed via runelle/pure.js
// - Stage-4 (`extern fn`, `while`, `let mut`, `geis`, `form`, `aspect`, infix ops, mutual recursion):
//   verified via strict recursive-descent Stage-4 parser + static checker, and executed via
//   bounded Stage-4 interpreter with managed-heap r4_* runtime.
// Zero external dependencies.

const path = require('node:path');
const {
  BUILTIN_TYPES,
  lexRunelle,
  stripCommentsPreserveLines,
} = require('./store');

let cachedPure = null;
let cachedCheck = null;

function getPure() {
  if (!cachedPure) cachedPure = require(path.join(__dirname, '..', '..', 'runelle', 'pure.js'));
  return cachedPure;
}

function getCheck() {
  if (!cachedCheck) cachedCheck = require(path.join(__dirname, '..', '..', 'runelle', 'check.js'));
  return cachedCheck;
}

const STAGE4_BUILTINS_ARITY = new Map([
  ['read', 0],
  ['write', 1],
  ['get', 1],
  ['put', 2],
  ['abort', 1],
  ['not', 1],
  ['add', 2],
  ['sub', 2],
  ['mul', 2],
  ['div', 2],
  ['rem', 2],
  ['mod', 2],
  ['eq', 2],
  ['lt', 2],
  ['band', 2],
  ['bor', 2],
  ['bxor', 2],
  ['shl', 2],
  ['shr', 2],
]);

class CheckFault extends Error {
  constructor(code, message, line = 1) {
    super(message);
    this.code = code;
    this.line = line;
  }
}

// ============================================================================
// Mode A & Mode B Checking & Execution (using Runelle's real checker/runtime)
// ============================================================================

function collectClosureIds(startDefIds, index) {
  const visited = new Set();
  const queue = [...startDefIds];
  while (queue.length > 0) {
    const id = queue.shift();
    if (visited.has(id)) continue;
    const def = index.defs[id];
    if (!def) continue;
    visited.add(id);
    for (const dep of def.deps) {
      if (index.defs[dep] && !visited.has(dep)) {
        queue.push(dep);
      }
    }
  }
  return visited;
}

function buildModuleHeader(fileRec) {
  const flags = (fileRec.headerFlags || '').split('+');
  const unitKind = fileRec.unitKind === 'domain' ? 'domain' : 'module';
  const parts = [unitKind, fileRec.moduleName];
  if (flags.includes('strings')) parts.push('strings');
  return parts.join(' ');
}

function buildProgramHeader(fileRec) {
  const flags = (fileRec.headerFlags || '').split('+');
  const unitKind = fileRec.unitKind === 'system' ? 'system' : 'program';
  const parts = [unitKind];
  if (unitKind === 'system' && flags.includes('wards')) parts.push('wards');
  if (unitKind === 'system' && flags.includes('weaves')) parts.push('weaves');
  if (flags.includes('input')) parts.push('input Bytes');
  if (flags.includes('strings')) parts.push('strings');
  return parts.join(' ');
}

function sliceDefSource(def, sourceByRel) {
  const raw = sourceByRel.get(def.file);
  if (typeof raw !== 'string') return '';
  return stripCommentsPreserveLines(raw.slice(def.startOffset, def.endOffset)).trim();
}

function buildModeBDepModuleMap(index) {
  const byMod = new Map();
  for (const [rel, fRec] of Object.entries(index.files)) {
    if (fRec.moduleName && fRec.mode === 'mode_b') {
      byMod.set(fRec.moduleName, fRec);
    }
  }
  return byMod;
}

/**
 * Validate explicit import/access directives on a Mode B file before slicing so
 * broken or private imports never slip past minimal definition slicing.
 */
function validateModeBImports(fileRec, index) {
  const diagnostics = [];
  const modMap = buildModeBDepModuleMap(index);
  for (const imp of fileRec.imports || []) {
    if (!imp.symbolName) {
      diagnostics.push({
        file: fileRec.file,
        line: imp.line || 1,
        defId: null,
        code: 'Syntax',
        message: `Mode B import requires module.symbol syntax: '${imp.keyword} ${imp.moduleName}'`,
      });
      continue;
    }
    const targetMod = modMap.get(imp.moduleName);
    if (!targetMod) {
      diagnostics.push({
        file: fileRec.file,
        line: imp.line || 1,
        defId: null,
        code: 'MissingModule',
        message: `Imported module '${imp.moduleName}' not found`,
      });
      continue;
    }
    const targetDefId = `${imp.moduleName}::${imp.symbolName}`;
    const targetDef = index.defs[targetDefId];
    if (!targetDef) {
      diagnostics.push({
        file: fileRec.file,
        line: imp.line || 1,
        defId: null,
        code: 'MissingExport',
        message: `Symbol '${imp.moduleName}.${imp.symbolName}' not found`,
      });
      continue;
    }
    if (!targetDef.exported) {
      diagnostics.push({
        file: fileRec.file,
        line: imp.line || 1,
        defId: null,
        code: 'PrivateExport',
        message: `Symbol '${imp.moduleName}.${imp.symbolName}' is not exported`,
      });
    }
  }
  return diagnostics;
}

/**
 * Synthesize a minimal valid Mode B module or program source containing ONLY
 * the definitions in `closureIds` belonging to `fileRec`, plus the exact imports
 * referenced by those definitions.
 */
function synthesizeModeBUnit(fileRec, closureIds, index, sourceByRel, options = {}) {
  const { forceExportDefId = null, customEntryReturn = null } = options;
  const isModule = fileRec.unitKind === 'module' || fileRec.unitKind === 'domain';
  const header = isModule ? buildModuleHeader(fileRec) : buildProgramHeader(fileRec);

  const includedDefs = (fileRec.defIds || [])
    .filter(id => closureIds.has(id))
    .map(id => index.defs[id])
    .filter(Boolean)
    .sort((a, b) => a.order - b.order);

  // Determine which imports are needed by included definitions
  const neededCrossModIds = new Set();
  for (const d of includedDefs) {
    for (const dep of d.deps) {
      const target = index.defs[dep];
      if (target && target.file !== fileRec.file && target.moduleName) {
        neededCrossModIds.add(dep);
      }
    }
  }

  const importLines = [];
  const importedModules = new Set();
  for (const imp of fileRec.imports || []) {
    if (!imp.symbolName) continue;
    const tid = `${imp.moduleName}::${imp.symbolName}`;
    if (neededCrossModIds.has(tid)) {
      importLines.push(`${imp.keyword} ${imp.moduleName}.${imp.symbolName}`);
      importedModules.add(imp.moduleName);
    }
  }

  const bodyLines = [];
  for (const d of includedDefs) {
    if (d.kind === 'entry' && customEntryReturn !== null) continue;
    let src = sliceDefSource(d, sourceByRel);
    if (forceExportDefId && d.id === forceExportDefId && !d.exported && isModule) {
      src = 'export ' + src;
    }
    bodyLines.push(src);
  }

  if (!isModule && customEntryReturn !== null) {
    bodyLines.push(customEntryReturn);
  }

  return {
    source: [header, ...importLines, ...bodyLines].join('\n'),
    importedModules,
  };
}

/**
 * Collect minimal dependency module sources needed by `rootImportedModules`
 * restricted to definitions in `closureIds` (preventing UnusedModule / MAX_MODULES overflow).
 */
function buildMinimalDepSources(rootImportedModules, closureIds, index, sourceByRel, excludeFile) {
  const modMap = buildModeBDepModuleMap(index);
  const visited = new Set();
  const queue = [...rootImportedModules];
  const sources = [];

  while (queue.length > 0) {
    const modName = queue.shift();
    if (visited.has(modName)) continue;
    visited.add(modName);
    const fRec = modMap.get(modName);
    if (!fRec || fRec.file === excludeFile) continue;
    const synth = synthesizeModeBUnit(fRec, closureIds, index, sourceByRel);
    sources.push(synth.source);
    for (const nextMod of synth.importedModules) {
      if (!visited.has(nextMod)) queue.push(nextMod);
    }
  }

  return sources;
}

/**
 * Check a Mode B definition (or small batch of definitions in one file) using
 * Runelle's real `runelle/pure.js` parser & type-checker.
 */
function checkModeBDef(def, index, sourceByRel) {
  const { parse } = getPure();
  const fileRec = index.files[def.file];
  if (!fileRec) {
    return [{ file: def.file, line: def.line, defId: def.id, code: 'Internal', message: 'Missing file record' }];
  }

  // Validate file-level Mode B imports first
  const importDiags = validateModeBImports(fileRec, index);
  if (importDiags.length > 0) {
    return importDiags.map(d => ({ ...d, defId: d.defId || def.id }));
  }

  const closureIds = collectClosureIds([def.id], index);
  const isModule = fileRec.unitKind === 'module' || fileRec.unitKind === 'domain';

  try {
    if (isModule) {
      const synth = synthesizeModeBUnit(fileRec, closureIds, index, sourceByRel);
      const depSources = buildMinimalDepSources(synth.importedModules, closureIds, index, sourceByRel, fileRec.file);
      let probe = '__inc_probe';
      while (synth.source.includes(probe)) probe += '_';
      const ref = `${fileRec.moduleName}.${probe}`;
      const entry = `program import ${ref} return 0`;
      try {
        parse(entry, [synth.source, ...depSources]);
      } catch (err) {
        if (err?.detail?.code !== 'MissingExport' || err.detail.reference !== ref) {
          throw err;
        }
      }
    } else {
      // Program or system unit: if checking a helper fn (not __entry__), attach a valid dummy return
      const needsReturn = def.kind !== 'entry';
      const customReturn = needsReturn ? 'return 0' : null;
      const synth = synthesizeModeBUnit(fileRec, closureIds, index, sourceByRel, {
        customEntryReturn: customReturn,
      });
      const depSources = buildMinimalDepSources(synth.importedModules, closureIds, index, sourceByRel, fileRec.file);
      parse(synth.source, depSources);
    }
    return [];
  } catch (err) {
    const code = err?.detail?.code || err?.code || 'CheckError';
    const detailRef = err?.detail?.reference ? ` (${err.detail.reference})` : '';
    const line = def.line || err?.detail?.line || 1;
    return [{
      file: def.file,
      line,
      defId: def.id,
      code,
      message: `${code}${detailRef}: ${err.message || code}`,
    }];
  }
}

/**
 * Fast batch check of an entire Mode B file when ALL its definitions need checking
 * (cold check), falling back to per-def checking if the file exceeds Mode B size/module limits
 * or fails (so failures pinpoint the exact offending definition!).
 */
function checkModeBFileBatch(fileRec, defIds, index, sourceByRel) {
  const { parse } = getPure();
  const importDiags = validateModeBImports(fileRec, index);
  if (importDiags.length > 0) return { ok: false, diagnostics: importDiags };

  const closureIds = collectClosureIds(defIds, index);
  const isModule = fileRec.unitKind === 'module' || fileRec.unitKind === 'domain';

  const hasEntry = defIds.some(id => index.defs[id]?.kind === 'entry');
  const synth = synthesizeModeBUnit(fileRec, closureIds, index, sourceByRel, {
    customEntryReturn: (!isModule && !hasEntry) ? 'return 0' : null,
  });
  const depSources = buildMinimalDepSources(synth.importedModules, closureIds, index, sourceByRel, fileRec.file);

  // Stay strictly within runelle/modules.js limits for fast batch pass
  const totalBytes = synth.source.length + depSources.reduce((acc, s) => acc + s.length, 0);
  if (synth.source.length > 8192 || depSources.some(s => s.length > 8192) ||
      depSources.length + (isModule ? 1 : 0) > 15 || totalBytes > 30000) {
    return null; // Caller will check per-definition minimal slices
  }

  try {
    if (isModule) {
      let probe = '__inc_probe';
      while (synth.source.includes(probe)) probe += '_';
      const ref = `${fileRec.moduleName}.${probe}`;
      const entry = `program import ${ref} return 0`;
      try {
        parse(entry, [synth.source, ...depSources]);
      } catch (err) {
        if (err?.detail?.code !== 'MissingExport' || err.detail.reference !== ref) {
          throw err;
        }
      }
    } else {
      parse(synth.source, depSources);
    }
    return { ok: true, diagnostics: [] };
  } catch {
    // Fall back to per-def checking so diagnostics pinpoint exact failing def(s)
    return null;
  }
}

function checkJobDef(def, sourceByRel) {
  const { check } = getCheck();
  const raw = sourceByRel.get(def.file) || '';
  const cleaned = stripCommentsPreserveLines(raw);
  try {
    check(cleaned);
    return [];
  } catch (err) {
    const code = err?.detail?.code || 'Syntax';
    return [{
      file: def.file,
      line: err?.detail?.line || def.line || 1,
      defId: def.id,
      code,
      message: `${code}: ${err.message || code}`,
    }];
  }
}

function runModeBTest(testDef, index, sourceByRel) {
  const { run } = getPure();
  const fileRec = index.files[testDef.file];
  const closureIds = collectClosureIds([testDef.id], index);
  const isModule = fileRec.unitKind === 'module' || fileRec.unitKind === 'domain';

  let entrySource;
  let depSources;

  if (testDef.kind === 'entry') {
    const synth = synthesizeModeBUnit(fileRec, closureIds, index, sourceByRel);
    entrySource = synth.source;
    depSources = buildMinimalDepSources(synth.importedModules, closureIds, index, sourceByRel, fileRec.file);
  } else if (isModule) {
    const synthMod = synthesizeModeBUnit(fileRec, closureIds, index, sourceByRel, {
      forceExportDefId: testDef.id,
    });
    const extraDeps = buildMinimalDepSources(synthMod.importedModules, closureIds, index, sourceByRel, fileRec.file);
    const isSpell = fileRec.dialect === 'spell';
    entrySource = isSpell
      ? `system access ${fileRec.moduleName}.${testDef.name} return invoke ${testDef.name}()`
      : `program import ${fileRec.moduleName}.${testDef.name} return ${testDef.name}()`;
    depSources = [synthMod.source, ...extraDeps];
  } else {
    const isSpell = fileRec.dialect === 'spell';
    const retLine = isSpell ? `return invoke ${testDef.name}()` : `return ${testDef.name}()`;
    const synth = synthesizeModeBUnit(fileRec, closureIds, index, sourceByRel, {
      customEntryReturn: retLine,
    });
    entrySource = synth.source;
    depSources = buildMinimalDepSources(synth.importedModules, closureIds, index, sourceByRel, fileRec.file);
  }

  try {
    const value = run(entrySource, undefined, depSources);
    if (typeof value === 'boolean') {
      return value
        ? { ok: true, value }
        : { ok: false, value, error: `Test '${testDef.name}' returned false` };
    }
    if (typeof value === 'number') {
      return value === 0
        ? { ok: true, value }
        : { ok: false, value, error: `Test '${testDef.name}' returned non-zero status ${value}` };
    }
    return { ok: true, value };
  } catch (err) {
    const code = err?.detail?.code || err?.code || 'RuntimeFault';
    return {
      ok: false,
      error: `${code}: ${err.message || code}`,
    };
  }
}

// ============================================================================
// Stage-4 Recursive-Descent AST Parser & Strict Static Semantic Checker
// ============================================================================

function buildStage4Env(index) {
  const defsByFile = new Map();
  const defsByModule = new Map();
  const exportedByName = new Map();
  const nonExternByName = new Map();
  const externByName = new Map();
  const structsByName = new Map();
  const enumsByName = new Map();
  const variantsByName = new Map(); // vname -> [{ enumDef, tag, payloadCount }]
  const constsByName = new Map();

  for (const def of Object.values(index.defs)) {
    if (!defsByFile.has(def.file)) defsByFile.set(def.file, new Map());
    defsByFile.get(def.file).set(def.name, def);

    if (def.moduleName) {
      if (!defsByModule.has(def.moduleName)) defsByModule.set(def.moduleName, new Map());
      defsByModule.get(def.moduleName).set(def.name, def);
    }

    if (def.kind === 'extern_fn') {
      if (!externByName.has(def.name)) externByName.set(def.name, []);
      externByName.get(def.name).push(def);
    } else if (def.kind !== 'entry') {
      if (!nonExternByName.has(def.name)) nonExternByName.set(def.name, []);
      nonExternByName.get(def.name).push(def);
      if (def.exported) {
        if (!exportedByName.has(def.name)) exportedByName.set(def.name, []);
        exportedByName.get(def.name).push(def);
      }
    }

    if (def.kind === 'struct') {
      structsByName.set(def.name, def);
    } else if (def.kind === 'enum') {
      enumsByName.set(def.name, def);
      (def.variants || []).forEach((v, tag) => {
        if (!variantsByName.has(v.name)) variantsByName.set(v.name, []);
        variantsByName.get(v.name).push({ enumDef: def, tag, payloadCount: v.payloadCount, name: v.name });
      });
    } else if (def.kind === 'const') {
      constsByName.set(def.name, def);
    }
  }

  function resolveSymbolInFile(fileRec, name) {
    const fMap = defsByFile.get(fileRec.file);
    if (fMap?.has(name)) return fMap.get(name);
    if (fileRec.moduleName && defsByModule.get(fileRec.moduleName)?.has(name)) {
      return defsByModule.get(fileRec.moduleName).get(name);
    }
    for (const imp of fileRec.imports || []) {
      if (imp.symbolName === name) {
        const t = defsByModule.get(imp.moduleName)?.get(name);
        if (t) return t;
      } else if (!imp.symbolName) {
        const t = defsByModule.get(imp.moduleName)?.get(name);
        if (t) return t;
      }
    }
    const exp = exportedByName.get(name);
    if (exp && exp.length > 0) return exp[0];
    const nonExt = nonExternByName.get(name);
    if (nonExt && nonExt.length === 1) return nonExt[0];
    const ext = externByName.get(name);
    if (ext && ext.length > 0) return ext[0];
    return null;
  }

  function resolveQualified(modOrEnum, name) {
    const modDef = defsByModule.get(modOrEnum)?.get(name);
    if (modDef) return { kind: 'def', def: modDef };
    const enumDef = enumsByName.get(modOrEnum);
    if (enumDef) {
      const idx = (enumDef.variants || []).findIndex(v => v.name === name);
      if (idx >= 0) {
        return { kind: 'variant', enumDef, tag: idx, variant: enumDef.variants[idx] };
      }
      return { kind: 'missing_variant', enumDef };
    }
    return null;
  }

  function isKnownType(tName) {
    return BUILTIN_TYPES.has(tName) || structsByName.has(tName) || enumsByName.has(tName);
  }

  return {
    defsByFile,
    defsByModule,
    structsByName,
    enumsByName,
    variantsByName,
    constsByName,
    resolveSymbolInFile,
    resolveQualified,
    isKnownType,
  };
}

function decodeStage4String(rawWord) {
  const inner = rawWord.slice(1, -1);
  const bytes = [];
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === '\\' && i + 1 < inner.length) {
      const n = inner[++i];
      if (n === 'n') bytes.push(10);
      else if (n === 'r') bytes.push(13);
      else if (n === 't') bytes.push(9);
      else if (n === '0') bytes.push(0);
      else if (n === '\\') bytes.push(92);
      else if (n === '"') bytes.push(34);
      else if (n === 'x' && i + 2 < inner.length) {
        const hex = inner.slice(i + 1, i + 3);
        const v = Number.parseInt(hex, 16);
        if (Number.isNaN(v)) throw new CheckFault('StringEscape', `Invalid hex escape \\x${hex}`);
        bytes.push(v & 0xff);
        i += 2;
      } else {
        bytes.push(n.charCodeAt(0));
      }
    } else {
      const cp = inner.codePointAt(i);
      if (cp > 0xffff) i++;
      const buf = Buffer.from(String.fromCodePoint(cp), 'utf8');
      for (const b of buf) bytes.push(b);
    }
  }
  return Uint8Array.from(bytes);
}

function decodeStage4Char(rawWord) {
  const inner = rawWord.slice(1, -1);
  if (inner.startsWith('\\')) {
    const c = inner[1];
    if (c === 'n') return 10;
    if (c === 'r') return 13;
    if (c === 't') return 9;
    if (c === '0') return 0;
    if (c === '\\') return 92;
    if (c === '\'') return 39;
    return c.charCodeAt(0);
  }
  return inner.charCodeAt(0);
}

function parseStage4Int(word, line) {
  if (word.startsWith('0x') || word.startsWith('0X')) {
    const n = Number.parseInt(word.slice(2), 16);
    if (!Number.isFinite(n)) throw new CheckFault('NumberLiteral', `Invalid hex literal '${word}'`, line);
    return n | 0;
  }
  if (!/^\d+$/.test(word)) {
    throw new CheckFault('NumberLiteral', `Invalid integer literal '${word}'`, line);
  }
  const n = Number(word);
  if (n > 2147483648) {
    throw new CheckFault('Overflow', `Integer literal '${word}' exceeds 32-bit range`, line);
  }
  return n;
}

/**
 * Full recursive-descent parser & static checker for a single Stage-4 definition.
 * Returns a clean AST ready for direct execution by the Stage-4 bounded interpreter.
 */
function parseAndCheckStage4Def(def, index, sourceByRel, env) {
  const fileRec = index.files[def.file];
  const raw = sourceByRel.get(def.file);
  const defText = raw.slice(def.startOffset, def.endOffset);
  const { tokens, errors: lexErrors } = lexRunelle(defText);
  const lineOffset = (def.line || 1) - 1;

  if (lexErrors.length > 0) {
    throw new CheckFault(lexErrors[0].code, lexErrors[0].message, lexErrors[0].line + lineOffset);
  }

  let pos = 0;
  const peek = (k = 0) => tokens[pos + k];
  const word = (k = 0) => tokens[pos + k]?.word;
  const curLine = () => (tokens[pos]?.line ?? tokens[tokens.length - 1]?.line ?? 1) + lineOffset;

  function fail(code, message) {
    throw new CheckFault(code, message, curLine());
  }

  function expect(w, code = 'Syntax') {
    if (word() !== w) fail(code, `Expected '${w}', got '${word() ?? 'EOF'}'`);
    return tokens[pos++];
  }

  function expectIdent(code = 'Syntax') {
    const t = peek();
    if (!t || t.kind !== 'ident') fail(code, `Expected identifier, got '${t?.word ?? 'EOF'}'`);
    pos++;
    return t.word;
  }

  const activeTypeParams = new Set();

  function parseTypeParams() {
    const tps = [];
    if (word() !== '<') return tps;
    pos++;
    while (word() !== '>' && pos < tokens.length) {
      const tp = expectIdent('Type');
      tps.push(tp);
      activeTypeParams.add(tp);
      if (word() === ':') {
        pos++;
        expectIdent('Type');
      }
      if (word() === ',') pos++;
      else if (word() !== '>') fail('Syntax', `Expected ',' or '>' in generic parameter list, got '${word() ?? 'EOF'}'`);
    }
    expect('>');
    return tps;
  }

  function parseTypeName() {
    const tName = expectIdent('Type');
    if (!env.isKnownType(tName) && !activeTypeParams.has(tName)) {
      fail('UnknownType', `Unknown type '${tName}'`);
    }
    if (tName === 'Fn' && word() === '(') {
      pos++;
      while (word() !== ')' && pos < tokens.length) {
        parseTypeName();
        if (word() === ',') pos++;
        else if (word() !== ')') fail('Syntax', `Expected ',' or ')' in Fn type, got '${word() ?? 'EOF'}'`);
      }
      expect(')');
      if (word() === '->') {
        pos++;
        parseTypeName();
      }
      return 'Fn';
    }
    if (word() === '<') {
      pos++;
      while (word() !== '>' && pos < tokens.length) {
        parseTypeName();
        if (word() === ',') pos++;
        else if (word() !== '>') fail('Syntax', `Expected ',' or '>' in generic type '${tName}', got '${word() ?? 'EOF'}'`);
      }
      expect('>');
    }
    return tName;
  }

  // Consume optional `export` / `grant`
  while (word() === 'export' || word() === 'grant') pos++;

  // ---- extern fn / extern art ----
  if (def.kind === 'extern_fn') {
    expect('extern');
    if (word() !== 'fn' && word() !== 'art') fail('Syntax', "Expected 'fn' or 'art' after 'extern'");
    pos++;
    const name = expectIdent();
    expect('(');
    const params = [];
    const seen = new Set();
    while (word() !== ')') {
      const pname = expectIdent();
      if (seen.has(pname)) fail('Duplicate', `Duplicate parameter '${pname}' in extern '${name}'`);
      seen.add(pname);
      let ptype = 'Int';
      if (word() === ':') {
        pos++;
        ptype = parseTypeName();
      }
      params.push({ name: pname, type: ptype });
      if (word() === ',') pos++;
      else if (word() !== ')') fail('Syntax', `Expected ',' or ')' in extern '${name}'`);
    }
    expect(')');
    let returnType = 'Int';
    if (word() === '->') {
      pos++;
      returnType = parseTypeName();
    }
    if (word() === ';') pos++;
    if (pos !== tokens.length) fail('Syntax', `Unexpected token '${word()}' after extern '${name}'`);
    return { kind: 'extern_fn', name, params, returnType };
  }

  // ---- struct / form ----
  if (def.kind === 'struct') {
    if (word() !== 'struct' && word() !== 'form') fail('Syntax', "Expected 'struct' or 'form'");
    pos++;
    const name = expectIdent();
    const typeParams = parseTypeParams();
    const closeCh = word() === '(' ? ')' : '}';
    expect(closeCh === ')' ? '(' : '{');
    const fields = [];
    const seen = new Set();
    while (word() !== closeCh) {
      const fname = expectIdent();
      if (seen.has(fname)) fail('Duplicate', `Duplicate field '${fname}' in '${name}'`);
      seen.add(fname);
      let ftype = 'Int';
      if (word() === ':') {
        pos++;
        ftype = parseTypeName();
      }
      fields.push({ name: fname, type: ftype });
      if (word() === ',' || word() === ';') pos++;
      else if (word() !== closeCh) fail('Syntax', `Expected ',' or '${closeCh}' in '${name}'`);
    }
    expect(closeCh);
    if (fields.length === 0) fail('EmptyType', `Struct '${name}' must declare at least one field`);
    if (word() === ';') pos++;
    if (pos !== tokens.length) fail('Syntax', `Unexpected token '${word()}' after struct '${name}'`);
    return { kind: 'struct', name, typeParams, fields };
  }

  // ---- enum / aspect / element ----
  if (def.kind === 'enum') {
    if (word() !== 'enum' && word() !== 'aspect' && word() !== 'element') {
      fail('Syntax', "Expected 'enum', 'aspect', or 'element'");
    }
    pos++;
    const name = expectIdent();
    const typeParams = parseTypeParams();
    const closeCh = word() === '(' ? ')' : '}';
    expect(closeCh === ')' ? '(' : '{');
    const variants = [];
    const seen = new Set();
    while (word() !== closeCh) {
      const vname = expectIdent();
      if (seen.has(vname)) fail('Duplicate', `Duplicate variant '${vname}' in '${name}'`);
      seen.add(vname);
      const payloadTypes = [];
      if (word() === ':') {
        pos++;
        payloadTypes.push(parseTypeName());
      } else if (word() === '(') {
        pos++;
        while (word() !== ')') {
          const id = expectIdent();
          if (word() === ':') {
            pos++;
            payloadTypes.push(parseTypeName());
          } else {
            if (!env.isKnownType(id) && !activeTypeParams.has(id)) fail('UnknownType', `Unknown type '${id}' in variant '${vname}'`);
            payloadTypes.push(id);
          }
          if (word() === ',') pos++;
          else if (word() !== ')') fail('Syntax', `Expected ',' or ')' in variant '${vname}'`);
        }
        expect(')');
      }
      variants.push({ name: vname, tag: variants.length, payloadTypes });
      if (word() === ',' || word() === ';') pos++;
      else if (word() !== closeCh) fail('Syntax', `Expected ',' or '${closeCh}' in '${name}'`);
    }
    expect(closeCh);
    if (variants.length === 0) fail('EmptyType', `Enum '${name}' must declare at least one variant`);
    if (word() === ';') pos++;
    if (pos !== tokens.length) fail('Syntax', `Unexpected token '${word()}' after enum '${name}'`);
    return { kind: 'enum', name, typeParams, variants };
  }

  // ---- Shared expression / statement parser with lexical scopes ----
  const scopes = []; // array of Map<name, { type, mutable }>
  let loopDepth = 0;

  function pushScope() { scopes.push(new Map()); }
  function popScope() { scopes.pop(); }
  function defineLocal(name, type, mutable) {
    scopes[scopes.length - 1].set(name, { type, mutable });
  }
  function lookupLocal(name) {
    for (let s = scopes.length - 1; s >= 0; s--) {
      if (scopes[s].has(name)) return scopes[s].get(name);
    }
    return null;
  }

  function isStructOrEnumType(t) {
    return env.structsByName.has(t) || env.enumsByName.has(t);
  }

  function baseTypeName(t) {
    if (!t) return t;
    if (t.startsWith('Fn(')) return 'Fn';
    const lt = t.indexOf('<');
    return lt >= 0 ? t.slice(0, lt) : t;
  }

  function checkTypeCompat(expected, actual, contextMsg) {
    expected = baseTypeName(expected);
    actual = baseTypeName(actual);
    if (!expected || !actual || expected === 'Any' || actual === 'Any') return;
    if (activeTypeParams.has(expected) || activeTypeParams.has(actual)) return;
    if (expected === actual) return;
    // In Stage-4, Int and Bool share i32 representation (e.g. `let neg = n < 0; total = cnt + neg`)
    if ((expected === 'Int' || expected === 'Bool') && (actual === 'Int' || actual === 'Bool')) return;
    // String handles in Stage-4 are Int handles (`r4_len("abc")`)
    if ((expected === 'Int' && actual === 'String') || (expected === 'String' && actual === 'Int')) return;
    // Reject Bool/String passed to concrete struct/enum, or mismatched distinct struct/enum types
    if (isStructOrEnumType(expected) && isStructOrEnumType(actual) && expected !== actual) {
      fail('Type', `${contextMsg}: expected '${expected}', got '${actual}'`);
    }
    if (expected === 'Bool' && actual === 'String') {
      fail('Type', `${contextMsg}: expected 'Bool', got 'String'`);
    }
    if (isStructOrEnumType(expected) && (actual === 'Bool' || actual === 'String')) {
      fail('Type', `${contextMsg}: expected '${expected}', got '${actual}'`);
    }
  }

  function parseExpr(constOnly = false) {
    return parseOr(constOnly);
  }

  function parseBinLevel(nextFn, opsSet, constOnly, resultType) {
    let left = nextFn(constOnly);
    while (opsSet.has(word())) {
      const op = tokens[pos++].word;
      const right = nextFn(constOnly);
      left = {
        node: 'binop',
        op,
        left,
        right,
        type: resultType || 'Int',
      };
    }
    return left;
  }

  const parseOr = c => parseBinLevel(parseAnd, new Set(['||']), c, 'Bool');
  const parseAnd = c => parseBinLevel(parseBitOr, new Set(['&&']), c, 'Bool');
  const parseBitOr = c => parseBinLevel(parseBitXor, new Set(['|']), c, 'Int');
  const parseBitXor = c => parseBinLevel(parseBitAnd, new Set(['^']), c, 'Int');
  const parseBitAnd = c => parseBinLevel(parseEq, new Set(['&']), c, 'Int');
  const parseEq = c => parseBinLevel(parseRel, new Set(['==', '!=']), c, 'Bool');
  const parseRel = c => parseBinLevel(parseShift, new Set(['<', '<=', '>', '>=']), c, 'Bool');
  const parseShift = c => parseBinLevel(parseAdd, new Set(['<<', '>>']), c, 'Int');
  const parseAdd = c => parseBinLevel(parseMul, new Set(['+', '-']), c, 'Int');
  const parseMul = c => parseBinLevel(parseUnary, new Set(['*', '/', '%']), c, 'Int');

  function parseUnary(constOnly) {
    const w = word();
    if (w === '-' || w === '!' || w === '~') {
      pos++;
      if (w === '-' && peek()?.kind === 'number' && peek().word === '2147483648') {
        pos++;
        return { node: 'int', value: -2147483648, type: 'Int' };
      }
      const operand = parseUnary(constOnly);
      return { node: 'unary', op: w, operand, type: w === '!' ? 'Bool' : 'Int' };
    }
    return parsePostfix(constOnly);
  }

  function parsePostfix(constOnly) {
    let expr = parsePrimary(constOnly);
    while (word() === '.') {
      pos++;
      const field = expectIdent();
      let fieldType = 'Int';
      let fieldIndex = -1;
      if (expr.type && env.structsByName.has(expr.type)) {
        const sDef = env.structsByName.get(expr.type);
        const idx = (sDef.fields || []).findIndex(f => f.name === field);
        if (idx < 0) {
          fail('UnknownField', `Struct '${expr.type}' has no field '${field}'`);
        }
        fieldIndex = idx;
        fieldType = sDef.fields[idx].type;
      } else {
        // Check if field exists on at least one struct in workspace
        let matched = null;
        for (const sDef of env.structsByName.values()) {
          const idx = (sDef.fields || []).findIndex(f => f.name === field);
          if (idx >= 0) {
            matched = { idx, type: sDef.fields[idx].type };
            break;
          }
        }
        if (!matched) {
          fail('UnknownField', `Unknown field '${field}'`);
        }
        fieldIndex = matched.idx;
        fieldType = matched.type;
      }
      expr = { node: 'field', target: expr, field, fieldIndex, type: fieldType };
    }
    return expr;
  }

  function parseCallArgs(constOnly) {
    expect('(');
    const args = [];
    if (word() !== ')') {
      while (true) {
        args.push(parseExpr(constOnly));
        if (word() === ',') {
          pos++;
          if (word() === ')') break;
        } else {
          break;
        }
      }
    }
    expect(')');
    return args;
  }

  function parsePrimary(constOnly) {
    const t = peek();
    if (!t) fail('Syntax', 'Unexpected end of input in expression');

    // Number literal
    if (t.kind === 'number') {
      pos++;
      const val = parseStage4Int(t.word, t.line + lineOffset);
      if (val > 2147483647) fail('Overflow', `Integer literal '${t.word}' exceeds Int32 max`);
      return { node: 'int', value: val, type: 'Int' };
    }

    // Char literal
    if (t.kind === 'char') {
      pos++;
      return { node: 'int', value: decodeStage4Char(t.word), type: 'Int' };
    }

    // String literal
    if (t.kind === 'string') {
      pos++;
      const bytes = decodeStage4String(t.word);
      return { node: 'string', bytes, raw: t.word, type: 'String' };
    }

    // Parenthesized expression
    if (t.word === '(') {
      pos++;
      const inner = parseExpr(constOnly);
      expect(')');
      return inner;
    }

    // Booleans
    if (t.word === 'true') {
      pos++;
      return { node: 'bool', value: 1, type: 'Bool' };
    }
    if (t.word === 'false') {
      pos++;
      return { node: 'bool', value: 0, type: 'Bool' };
    }

    // `if` expression
    if (t.word === 'if') {
      if (constOnly) fail('ConstantEffect', "'if' is not permitted in constant expressions");
      return parseIfExpr();
    }

    // `match` expression
    if (t.word === 'match') {
      if (constOnly) fail('ConstantEffect', "'match' is not permitted in constant expressions");
      return parseMatchExpr();
    }

    // Optional `invoke` prefix (spell dialect)
    let forcedInvoke = false;
    if (t.word === 'invoke' && word(1) !== '(') {
      forcedInvoke = true;
      pos++;
    }

    const idTok = peek();
    if (!idTok || idTok.kind !== 'ident') {
      fail('Syntax', `Unexpected token '${idTok?.word ?? 'EOF'}' in expression`);
    }
    const name = idTok.word;
    pos++;

    // Optional Stage-4.5 generic type arguments before `::`, `{`, or `(`:
    // e.g. `Option<U>::Some(v)`, `VecOf<T> { ... }`, `vecof_with_cap<T>(8)`.
    if (word() === '<') {
      const saved = pos;
      let depth = 0;
      let k = pos;
      let matched = -1;
      while (k < tokens.length) {
        const w = tokens[k].word;
        if (w === '<') depth++;
        else if (w === '>') {
          depth--;
          if (depth === 0) { matched = k; break; }
        } else if (w === ';' || w === '{' || w === '}' || w === '==') {
          break;
        }
        k++;
      }
      const nextAfter = matched >= 0 ? tokens[matched + 1]?.word : null;
      if (matched >= 0 && (nextAfter === '::' || nextAfter === '{' || nextAfter === '(')) {
        pos++;
        while (word() !== '>' && pos < tokens.length) {
          parseTypeName();
          if (word() === ',') pos++;
          else if (word() !== '>') { pos = saved; break; }
        }
        if (pos !== saved) expect('>');
      }
    }

    // Qualified: `Mod::sym`, `Mod.sym`, `Enum::Variant`, `Enum.Variant`
    if (word() === '::' || (word() === '.' && !lookupLocal(name) &&
        (env.defsByModule.has(name) || env.enumsByName.has(name)))) {
      pos++;
      const member = expectIdent();
      const q = env.resolveQualified(name, member);
      if (!q) {
        fail('Unknown', `Unknown qualified symbol '${name}.${member}'`);
      }
      if (q.kind === 'missing_variant') {
        fail('UnknownVariant', `Enum '${name}' has no variant '${member}'`);
      }
      if (q.kind === 'variant') {
        if (constOnly) fail('ConstantEffect', 'Enum construction is not permitted in constant expressions');
        let payloads = [];
        if (q.variant.payloadCount > 0) {
          payloads = parseCallArgs(false);
          if (payloads.length !== q.variant.payloadCount) {
            fail('ArityMismatch', `Variant '${name}::${member}' expects ${q.variant.payloadCount} args, got ${payloads.length}`);
          }
        } else if (word() === '(') {
          payloads = parseCallArgs(false);
          if (payloads.length !== 0) {
            fail('ArityMismatch', `Variant '${name}::${member}' expects 0 args, got ${payloads.length}`);
          }
        }
        return { node: 'enum_ctor', enumName: name, variant: member, tag: q.tag, payloads, type: name };
      }
      // Module-qualified def
      const targetDef = q.def;
      if (word() === '(') {
        if (constOnly) fail('ConstantEffect', `Call to '${targetDef.id}' not permitted in constant expression`);
        const args = parseCallArgs(false);
        return buildCallNode(targetDef, args);
      }
      if (targetDef.kind === 'const') {
        return { node: 'const_ref', defId: targetDef.id, name: targetDef.name, type: targetDef.returnType || 'Int' };
      }
      fail('Syntax', `Expected '(' to call '${name}.${member}'`);
    }

    // Builtin call: `add(a, b)`, `shr(x, 8)`, etc.
    if (STAGE4_BUILTINS_ARITY.has(name) && word() === '(') {
      const expectedArity = STAGE4_BUILTINS_ARITY.get(name);
      const args = parseCallArgs(constOnly);
      if (args.length !== expectedArity) {
        fail('ArityMismatch', `Builtin '${name}' expects ${expectedArity} argument(s), got ${args.length}`);
      }
      if (constOnly && ['read', 'write', 'get', 'put', 'abort'].includes(name)) {
        fail('ConstantEffect', `Builtin '${name}' is not allowed in constant expression`);
      }
      const retType = (name === 'eq' || name === 'lt' || name === 'not') ? 'Bool' : 'Int';
      return { node: 'builtin', name, args, type: retType };
    }

    // Named struct literal: `Point { x: 1, y: 2 }`
    if (!forcedInvoke && env.structsByName.has(name) && word() === '{') {
      if (constOnly) fail('ConstantEffect', 'Struct literal not allowed in constant expression');
      const sDef = env.structsByName.get(name);
      pos++; // consume '{'
      const fieldInits = new Array(sDef.fields.length).fill(null);
      while (word() !== '}') {
        const fname = expectIdent();
        const fidx = sDef.fields.findIndex(f => f.name === fname);
        if (fidx < 0) fail('UnknownField', `Struct '${name}' has no field '${fname}'`);
        expect(':');
        const val = parseExpr(false);
        checkTypeCompat(sDef.fields[fidx].type, val.type, `Field '${name}.${fname}'`);
        fieldInits[fidx] = val;
        if (word() === ',') pos++;
        else if (word() !== '}') fail('Syntax', `Expected ',' or '}' in struct literal '${name}'`);
      }
      expect('}');
      for (let k = 0; k < fieldInits.length; k++) {
        if (!fieldInits[k]) {
          fieldInits[k] = { node: 'int', value: 0, type: 'Int' };
        }
      }
      return { node: 'struct_ctor', structName: name, fields: fieldInits, type: name };
    }

    // Positional struct literal or function/extern/variant call: `name(...)`
    if (word() === '(') {
      if (constOnly) fail('ConstantEffect', `Call to '${name}' not permitted in constant expression`);
      const args = parseCallArgs(false);

      const locFn = lookupLocal(name);
      if (locFn && locFn.type === 'Fn') {
        return { node: 'fn_call', target: name, args, type: 'Any' };
      }

      if (!forcedInvoke && env.structsByName.has(name)) {
        const sDef = env.structsByName.get(name);
        if (args.length !== sDef.fields.length) {
          fail('ArityMismatch', `Struct '${name}' expects ${sDef.fields.length} field(s), got ${args.length}`);
        }
        for (let k = 0; k < args.length; k++) {
          checkTypeCompat(sDef.fields[k].type, args[k].type, `Struct '${name}' field '${sDef.fields[k].name}'`);
        }
        return { node: 'struct_ctor', structName: name, fields: args, type: name };
      }

      if (!forcedInvoke && env.variantsByName.has(name) && !env.resolveSymbolInFile(fileRec, name)) {
        const vEntry = env.variantsByName.get(name)[0];
        if (args.length !== vEntry.payloadCount) {
          fail('ArityMismatch', `Variant '${name}' expects ${vEntry.payloadCount} arg(s), got ${args.length}`);
        }
        return {
          node: 'enum_ctor',
          enumName: vEntry.enumDef.name,
          variant: name,
          tag: vEntry.tag,
          payloads: args,
          type: vEntry.enumDef.name,
        };
      }

      const targetDef = env.resolveSymbolInFile(fileRec, name);
      if (!targetDef) {
        fail('Unknown', `Unknown function '${name}'`);
      }
      return buildCallNode(targetDef, args);
    }

    if (forcedInvoke) {
      fail('Syntax', `Expected '(' after 'invoke ${name}'`);
    }

    // Local variable
    const loc = lookupLocal(name);
    if (loc) {
      return { node: 'local', name, type: loc.type };
    }

    // Constant reference
    const symDef = env.resolveSymbolInFile(fileRec, name);
    if (symDef && symDef.kind === 'const') {
      return { node: 'const_ref', defId: symDef.id, name: symDef.name, type: symDef.returnType || 'Int' };
    }

    // Unqualified 0-payload enum variant
    if (!constOnly && env.variantsByName.has(name)) {
      const vEntry = env.variantsByName.get(name)[0];
      if (vEntry.payloadCount !== 0) {
        fail('ArityMismatch', `Variant '${name}' requires ${vEntry.payloadCount} payload argument(s)`);
      }
      return {
        node: 'enum_ctor',
        enumName: vEntry.enumDef.name,
        variant: name,
        tag: vEntry.tag,
        payloads: [],
        type: vEntry.enumDef.name,
      };
    }

    fail('Unknown', `Unknown identifier '${name}'`);
  }

  function buildCallNode(targetDef, args) {
    if (targetDef.kind !== 'fn' && targetDef.kind !== 'extern_fn') {
      fail('Type', `'${targetDef.name}' is a ${targetDef.kind}, not a callable function`);
    }
    const expectedParams = targetDef.params || [];
    if (args.length !== expectedParams.length) {
      fail('ArityMismatch', `Function '${targetDef.name}' expects ${expectedParams.length} argument(s), got ${args.length}`);
    }
    for (let k = 0; k < args.length; k++) {
      checkTypeCompat(expectedParams[k].type, args[k].type, `Argument ${k + 1} of '${targetDef.name}'`);
    }
    return {
      node: 'call',
      defId: targetDef.id,
      name: targetDef.name,
      isExtern: targetDef.kind === 'extern_fn',
      args,
      type: targetDef.returnType || 'Int',
    };
  }

  function parseBlock() {
    expect('{');
    pushScope();
    const stmts = [];
    while (word() !== '}' && pos < tokens.length) {
      if (word() === ';') {
        pos++;
        continue;
      }
      stmts.push(parseStmt());
    }
    expect('}');
    popScope();
    const lastType = stmts.length > 0 ? (stmts[stmts.length - 1].type || 'Int') : 'Int';
    return { node: 'block', stmts, type: lastType };
  }

  function parseIfExpr() {
    expect('if');
    const cond = parseExpr(false);
    const thenBlock = parseBlock();
    let elseBranch = null;
    if (word() === 'else') {
      pos++;
      if (word() === 'if') elseBranch = parseIfExpr();
      else elseBranch = parseBlock();
    }
    return { node: 'if', cond, thenBlock, elseBranch, type: thenBlock.type };
  }

  function parseMatchExpr() {
    expect('match');
    const subject = parseExpr(false);
    expect('{');
    const arms = [];
    while (word() !== '}' && pos < tokens.length) {
      pushScope();
      let pattern;
      if (word() === '_') {
        pos++;
        pattern = { kind: 'wildcard' };
      } else if (peek().kind === 'number' || peek().kind === 'char' || word() === '-') {
        let neg = false;
        if (word() === '-') { neg = true; pos++; }
        const lit = peek();
        let v;
        if (lit.kind === 'char') { pos++; v = decodeStage4Char(lit.word); }
        else if (lit.kind === 'number') { pos++; v = parseStage4Int(lit.word, curLine()); }
        else fail('Syntax', 'Expected literal in match pattern');
        if (neg) v = -v;
        pattern = { kind: 'int', value: v | 0 };
      } else if (peek().kind === 'ident') {
        const first = expectIdent();
        if (word() === '::' || word() === '.') {
          pos++;
          const vname = expectIdent();
          const q = env.resolveQualified(first, vname);
          if (!q || q.kind !== 'variant') {
            fail('UnknownVariant', `Unknown match variant '${first}::${vname}'`);
          }
          const bindings = parseMatchBindings(q.variant.payloadCount);
          pattern = { kind: 'variant', tag: q.tag, bindings };
        } else if (env.variantsByName.has(first)) {
          const vEntry = env.variantsByName.get(first)[0];
          const bindings = parseMatchBindings(vEntry.payloadCount);
          pattern = { kind: 'variant', tag: vEntry.tag, bindings };
        } else {
          const cDef = env.resolveSymbolInFile(fileRec, first);
          if (!cDef || cDef.kind !== 'const') {
            fail('Unknown', `Unknown match pattern symbol '${first}'`);
          }
          pattern = { kind: 'const', defId: cDef.id, name: cDef.name };
        }
      } else {
        fail('Syntax', `Unexpected token '${word()}' in match pattern`);
      }

      expect('=>');
      const body = word() === '{' ? parseBlock() : parseExpr(false);
      popScope();
      arms.push({ pattern, body });
      if (word() === ',') pos++;
    }
    expect('}');
    const armType = arms.length > 0 ? (arms[0].body.type || 'Int') : 'Int';
    return { node: 'match', subject, arms, type: armType };
  }

  function parseMatchBindings(expectedCount) {
    const bindings = [];
    if (expectedCount > 0) {
      expect('(');
      for (let k = 0; k < expectedCount; k++) {
        const b = expectIdent();
        bindings.push(b);
        if (b !== '_') defineLocal(b, 'Int', false);
        if (k + 1 < expectedCount) expect(',');
      }
      expect(')');
    } else if (word() === '(') {
      pos++;
      expect(')');
    }
    return bindings;
  }

  function isAssignLookahead() {
    if (peek()?.kind !== 'ident') return false;
    let k = 1;
    while (word(k) === '.' && peek(k + 1)?.kind === 'ident') k += 2;
    return word(k) === '=';
  }

  function parseAssign(targetName) {
    const loc = lookupLocal(targetName);
    if (!loc) fail('Unknown', `Cannot assign to undeclared variable '${targetName}'`);
    const fieldPath = [];
    let curType = loc.type;
    while (word() === '.') {
      pos++;
      const fname = expectIdent();
      let fidx = -1;
      let nextType = 'Int';
      if (curType && env.structsByName.has(curType)) {
        const sDef = env.structsByName.get(curType);
        fidx = sDef.fields.findIndex(f => f.name === fname);
        if (fidx < 0) fail('UnknownField', `Struct '${curType}' has no field '${fname}'`);
        nextType = sDef.fields[fidx].type;
      } else {
        for (const sDef of env.structsByName.values()) {
          const idx = sDef.fields.findIndex(f => f.name === fname);
          if (idx >= 0) {
            fidx = idx;
            nextType = sDef.fields[idx].type;
            break;
          }
        }
        if (fidx < 0) fail('UnknownField', `Unknown field '${fname}'`);
      }
      fieldPath.push({ field: fname, fieldIndex: fidx });
      curType = nextType;
    }
    if (fieldPath.length === 0 && !loc.mutable) {
      fail('ImmutableAssign', `Cannot reassign immutable variable '${targetName}' (declare with 'mut')`);
    }
    expect('=');
    const value = parseExpr(false);
    checkTypeCompat(curType, value.type, `Assignment to '${targetName}'`);
    if (word() === ';') pos++;
    return { node: 'assign', target: targetName, fieldPath, value, type: 'Void' };
  }

  function parseStmt() {
    const w = word();

    if (w === 'let' || w === 'bind') {
      pos++;
      let mutable = false;
      if (word() === 'mut') {
        mutable = true;
        pos++;
      }
      const vname = expectIdent();
      let annotatedType = null;
      if (word() === ':') {
        pos++;
        annotatedType = parseTypeName();
      }
      expect('=');
      const init = parseExpr(false);
      if (annotatedType) {
        checkTypeCompat(annotatedType, init.type, `Variable '${vname}'`);
      }
      defineLocal(vname, annotatedType || init.type || 'Int', mutable);
      if (word() === ';') pos++;
      return { node: 'let', name: vname, mutable, init, type: 'Void' };
    }

    if (w === 'set') {
      pos++;
      const targetName = expectIdent();
      return parseAssign(targetName);
    }

    if (w === 'if') return parseIfExpr();

    if (w === 'while') {
      pos++;
      const cond = parseExpr(false);
      loopDepth++;
      const body = parseBlock();
      loopDepth--;
      return { node: 'while', cond, body, type: 'Void' };
    }

    if (w === 'break') {
      if (loopDepth <= 0) fail('BreakOutsideLoop', "'break' used outside of a 'while' loop");
      pos++;
      if (word() === ';') pos++;
      return { node: 'break', type: 'Void' };
    }

    if (w === 'continue') {
      if (loopDepth <= 0) fail('ContinueOutsideLoop', "'continue' used outside of a 'while' loop");
      pos++;
      if (word() === ';') pos++;
      return { node: 'continue', type: 'Void' };
    }

    if (w === 'geis') {
      const gLine = curLine();
      pos++;
      const cond = parseExpr(false);
      if (word() === ';') pos++;
      return { node: 'geis', cond, line: gLine, type: 'Void' };
    }

    if (w === 'return') {
      pos++;
      let value = null;
      if (word() !== '}' && word() !== ';' && pos < tokens.length) {
        value = parseExpr(false);
      }
      if (word() === ';') pos++;
      return { node: 'return', value, type: value ? value.type : 'Int' };
    }

    if (w === 'match') {
      const m = parseMatchExpr();
      if (word() === ';') pos++;
      return m;
    }

    if (isAssignLookahead()) {
      const targetName = expectIdent();
      return parseAssign(targetName);
    }

    const expr = parseExpr(false);
    if (word() === ';') pos++;
    return { node: 'expr_stmt', expr, type: expr.type };
  }

  // ---- const / rune ----
  if (def.kind === 'const') {
    if (word() !== 'const' && word() !== 'rune') fail('Syntax', "Expected 'const' or 'rune'");
    pos++;
    const name = expectIdent();
    let constType = 'Int';
    if (word() === ':') {
      pos++;
      constType = parseTypeName();
    }
    expect('=');
    pushScope();
    const init = parseExpr(true);
    popScope();
    checkTypeCompat(constType, init.type, `Constant '${name}'`);
    if (word() === ';') pos++;
    if (pos !== tokens.length) fail('Syntax', `Unexpected token '${word()}' after constant '${name}'`);
    return { kind: 'const', name, constType, init };
  }

  // ---- fn / art ----
  if (def.kind === 'fn') {
    if (word() !== 'fn' && word() !== 'art') fail('Syntax', "Expected 'fn' or 'art'");
    pos++;
    const name = expectIdent();
    parseTypeParams();
    expect('(');
    pushScope();
    const params = [];
    const seenParams = new Set();
    while (word() !== ')') {
      const pname = expectIdent();
      if (seenParams.has(pname)) fail('Duplicate', `Duplicate parameter '${pname}' in '${name}'`);
      seenParams.add(pname);
      let ptype = 'Int';
      if (word() === ':') {
        pos++;
        ptype = parseTypeName();
      }
      params.push({ name: pname, type: ptype });
      // Stage-4 parameters are mutable locals (matching runellec4.runelle line 1872)
      defineLocal(pname, ptype, true);
      if (word() === ',') pos++;
      else if (word() !== ')') fail('Syntax', `Expected ',' or ')' in '${name}'`);
    }
    expect(')');
    let returnType = 'Int';
    if (word() === '->') {
      pos++;
      returnType = parseTypeName();
    }
    // Optional header geis / requires / ensures clauses
    const headerGeis = [];
    while (word() === 'geis' || word() === 'requires' || word() === 'ensures') {
      const clauseKind = tokens[pos++].word;
      const cLine = curLine();
      if (clauseKind === 'ensures') {
        pushScope();
        defineLocal('result', returnType, false);
        const cond = parseExpr(false);
        popScope();
        headerGeis.push({ kind: clauseKind, cond, line: cLine });
      } else {
        const cond = parseExpr(false);
        headerGeis.push({ kind: clauseKind, cond, line: cLine });
      }
    }
    const body = parseBlock();
    popScope();
    if (pos !== tokens.length) {
      fail('Syntax', `Unexpected trailing token '${word()}' after function '${name}'`);
    }

    // Verify return statement types against declared returnType
    function verifyReturns(node) {
      if (!node) return;
      if (node.node === 'return' && node.value) {
        checkTypeCompat(returnType, node.value.type, `Return value of '${name}'`);
      } else if (node.node === 'block') {
        for (const s of node.stmts) verifyReturns(s);
      } else if (node.node === 'if') {
        verifyReturns(node.thenBlock);
        verifyReturns(node.elseBranch);
      } else if (node.node === 'while') {
        verifyReturns(node.body);
      } else if (node.node === 'match') {
        for (const arm of node.arms) verifyReturns(arm.body);
      }
    }
    verifyReturns(body);

    return { kind: 'fn', name, params, returnType, headerGeis, body };
  }

  fail('Syntax', `Unsupported Stage-4 definition kind '${def.kind}'`);
}

// ============================================================================
// Stage-4 Bounded Interpreter (with safe managed heap r4_* runtime)
// ============================================================================

const RETURN_SIGNAL = Symbol('RETURN');
const BREAK_SIGNAL = Symbol('BREAK');
const CONTINUE_SIGNAL = Symbol('CONTINUE');

function checkI32(val) {
  if (val < -2147483648 || val > 2147483647) {
    throw new CheckFault('Overflow', `Signed 32-bit integer overflow (${val})`);
  }
  return val | 0;
}

function createManagedHeap() {
  let nextHandle = 1;
  const blocks = new Map(); // handle -> Buffer

  function getBuf(h) {
    const buf = blocks.get(h);
    if (!buf) throw new CheckFault('UseAfterFree', `Invalid or freed heap handle ${h}`);
    return buf;
  }

  function allocBytes(bytes) {
    if (bytes < 0 || bytes > 16 * 1024 * 1024) {
      throw new CheckFault('Limit', `Invalid allocation size ${bytes}`);
    }
    const h = nextHandle++;
    blocks.set(h, Buffer.alloc(bytes));
    return h;
  }

  function internString(uint8) {
    const h = nextHandle++;
    blocks.set(h, Buffer.from(uint8));
    return h;
  }

  const intrinsics = {
    r4_alloc(bytes) {
      return allocBytes(bytes);
    },
    r4_realloc(h, newBytes) {
      const old = getBuf(h);
      if (newBytes < 0 || newBytes > 16 * 1024 * 1024) {
        throw new CheckFault('Limit', `Invalid realloc size ${newBytes}`);
      }
      const next = Buffer.alloc(newBytes);
      old.copy(next, 0, 0, Math.min(old.length, newBytes));
      blocks.set(h, next);
      return h;
    },
    r4_free(h) {
      getBuf(h);
      blocks.delete(h);
      return 0;
    },
    r4_len(h) {
      return getBuf(h).length | 0;
    },
    r4_get8(h, idx) {
      const buf = getBuf(h);
      if (idx < 0 || idx >= buf.length) {
        throw new CheckFault('Bounds', `r4_get8 OOB: idx=${idx}, len=${buf.length}`);
      }
      return buf[idx];
    },
    r4_set8(h, idx, v) {
      const buf = getBuf(h);
      if (idx < 0 || idx >= buf.length) {
        throw new CheckFault('Bounds', `r4_set8 OOB: idx=${idx}, len=${buf.length}`);
      }
      buf[idx] = v & 0xff;
      return 0;
    },
    r4_get32(h, idx) {
      const buf = getBuf(h);
      const off = idx * 4;
      if (idx < 0 || off + 4 > buf.length) {
        throw new CheckFault('Bounds', `r4_get32 OOB: idx=${idx}, bytes=${buf.length}`);
      }
      return buf.readInt32LE(off);
    },
    r4_set32(h, idx, v) {
      const buf = getBuf(h);
      const off = idx * 4;
      if (idx < 0 || off + 4 > buf.length) {
        throw new CheckFault('Bounds', `r4_set32 OOB: idx=${idx}, bytes=${buf.length}`);
      }
      buf.writeInt32LE(v | 0, off);
      return 0;
    },
    r4_copy(dst, dstOff, src, srcOff, n) {
      const d = getBuf(dst);
      const s = getBuf(src);
      if (n < 0 || dstOff < 0 || srcOff < 0 || dstOff + n > d.length || srcOff + n > s.length) {
        throw new CheckFault('Bounds', `r4_copy OOB (dstOff=${dstOff}, srcOff=${srcOff}, n=${n})`);
      }
      s.copy(d, dstOff, srcOff, srcOff + n);
      return 0;
    },
    r4_print_h() { return 0; },
    r4_eprint_h() { return 0; },
    r4_write() { return 0; },
    r4_clock_ms() { return Date.now() | 0; },
  };

  return { allocBytes, internString, intrinsics };
}

function runStage4Test(testDef, index, sourceByRel, env) {
  const closureIds = collectClosureIds([testDef.id], index);
  const asts = new Map();

  try {
    for (const id of closureIds) {
      const def = index.defs[id];
      if (!def) continue;
      asts.set(id, parseAndCheckStage4Def(def, index, sourceByRel, env));
    }
  } catch (err) {
    return {
      ok: false,
      error: `${err.code || 'CheckError'}: ${err.message}`,
    };
  }

  const heap = createManagedHeap();
  const stringCache = new Map();
  const constCache = new Map();
  const cells = new Map();
  let steps = 0;
  let depth = 0;
  const MAX_STEPS = 5000000;
  const MAX_DEPTH = 512;

  function step() {
    if (++steps > MAX_STEPS) {
      throw new CheckFault('Limit', `Stage-4 test exceeded step budget (${MAX_STEPS})`);
    }
  }

  function evalConst(defId) {
    if (constCache.has(defId)) return constCache.get(defId);
    const ast = asts.get(defId);
    if (!ast || ast.kind !== 'const') throw new CheckFault('Unknown', `Missing constant '${defId}'`);
    const v = evalExpr(ast.init, [new Map()]);
    constCache.set(defId, v);
    return v;
  }

  function evalBuiltin(name, args) {
    const [a, b] = args;
    switch (name) {
      case 'add': return checkI32(a + b);
      case 'sub': return checkI32(a - b);
      case 'mul': return checkI32(a * b);
      case 'div':
        if (b === 0) throw new CheckFault('Division', 'Division by zero');
        return checkI32(Math.trunc(a / b));
      case 'rem':
      case 'mod':
        if (b === 0) throw new CheckFault('Division', 'Remainder by zero');
        return (a % b) | 0;
      case 'eq': return a === b ? 1 : 0;
      case 'lt': return a < b ? 1 : 0;
      case 'not': return a === 0 ? 1 : 0;
      case 'band': return (a & b) | 0;
      case 'bor': return (a | b) | 0;
      case 'bxor': return (a ^ b) | 0;
      case 'shl': return (a << (b & 31)) | 0;
      case 'shr': return (a >>> (b & 31)) | 0;
      case 'get': return cells.get(a) ?? 0;
      case 'put': cells.set(a, b | 0); return b | 0;
      case 'abort': throw new CheckFault('Aborted', `abort(${a})`);
      case 'read': return -1;
      case 'write': return 0;
      default: throw new CheckFault('Unknown', `Unsupported builtin '${name}'`);
    }
  }

  function lookupVar(frames, name) {
    for (let i = frames.length - 1; i >= 0; i--) {
      if (frames[i].has(name)) return frames[i].get(name);
    }
    throw new CheckFault('Unknown', `Runtime unknown variable '${name}'`);
  }

  function setVar(frames, name, value) {
    for (let i = frames.length - 1; i >= 0; i--) {
      if (frames[i].has(name)) {
        frames[i].set(name, value);
        return;
      }
    }
    throw new CheckFault('Unknown', `Runtime unknown variable '${name}'`);
  }

  function evalExpr(node, frames) {
    step();
    switch (node.node) {
      case 'int':
      case 'bool':
        return node.value | 0;
      case 'string': {
        if (!stringCache.has(node.raw)) {
          stringCache.set(node.raw, heap.internString(node.bytes));
        }
        return stringCache.get(node.raw);
      }
      case 'local':
        return lookupVar(frames, node.name);
      case 'const_ref':
        return evalConst(node.defId);
      case 'unary': {
        const v = evalExpr(node.operand, frames);
        if (node.op === '-') return checkI32(-v);
        if (node.op === '!') return v === 0 ? 1 : 0;
        if (node.op === '~') return (~v) | 0;
        throw new CheckFault('Syntax', `Unknown unary op '${node.op}'`);
      }
      case 'binop': {
        if (node.op === '&&') {
          return evalExpr(node.left, frames) !== 0 && evalExpr(node.right, frames) !== 0 ? 1 : 0;
        }
        if (node.op === '||') {
          return evalExpr(node.left, frames) !== 0 || evalExpr(node.right, frames) !== 0 ? 1 : 0;
        }
        const l = evalExpr(node.left, frames);
        const r = evalExpr(node.right, frames);
        switch (node.op) {
          case '+': return checkI32(l + r);
          case '-': return checkI32(l - r);
          case '*': return checkI32(l * r);
          case '/':
            if (r === 0) throw new CheckFault('Division', 'Division by zero');
            return checkI32(Math.trunc(l / r));
          case '%':
            if (r === 0) throw new CheckFault('Division', 'Modulo by zero');
            return (l % r) | 0;
          case '&': return (l & r) | 0;
          case '|': return (l | r) | 0;
          case '^': return (l ^ r) | 0;
          case '<<': return (l << (r & 31)) | 0;
          case '>>': return (l >> (r & 31)) | 0;
          case '==': return l === r ? 1 : 0;
          case '!=': return l !== r ? 1 : 0;
          case '<': return l < r ? 1 : 0;
          case '<=': return l <= r ? 1 : 0;
          case '>': return l > r ? 1 : 0;
          case '>=': return l >= r ? 1 : 0;
          default: throw new CheckFault('Syntax', `Unknown binary op '${node.op}'`);
        }
      }
      case 'builtin': {
        const args = node.args.map(a => evalExpr(a, frames));
        return evalBuiltin(node.name, args);
      }
      case 'struct_ctor': {
        const h = heap.allocBytes(node.fields.length * 4);
        for (let k = 0; k < node.fields.length; k++) {
          heap.intrinsics.r4_set32(h, k, evalExpr(node.fields[k], frames));
        }
        return h;
      }
      case 'enum_ctor': {
        const h = heap.allocBytes((1 + node.payloads.length) * 4);
        heap.intrinsics.r4_set32(h, 0, node.tag);
        for (let k = 0; k < node.payloads.length; k++) {
          heap.intrinsics.r4_set32(h, 1 + k, evalExpr(node.payloads[k], frames));
        }
        return h;
      }
      case 'field': {
        const h = evalExpr(node.target, frames);
        return heap.intrinsics.r4_get32(h, node.fieldIndex);
      }
      case 'call': {
        const args = node.args.map(a => evalExpr(a, frames));
        if (node.isExtern) {
          const fn = heap.intrinsics[node.name];
          if (typeof fn !== 'function') {
            throw new CheckFault('ExternUnsupported', `Extern '${node.name}' not available in fast sandbox`);
          }
          return fn(...args) | 0;
        }
        return callFn(node.defId, args);
      }
      case 'block': {
        const res = evalBlock(node, frames);
        if (res && typeof res === 'object' && res.signal) return res;
        return res;
      }
      case 'if': {
        const c = evalExpr(node.cond, frames);
        if (c !== 0) return evalBlock(node.thenBlock, frames);
        if (node.elseBranch) {
          return node.elseBranch.node === 'if'
            ? evalExpr(node.elseBranch, frames)
            : evalBlock(node.elseBranch, frames);
        }
        return 0;
      }
      case 'match': {
        const subj = evalExpr(node.subject, frames);
        for (const arm of node.arms) {
          const p = arm.pattern;
          let matched = false;
          const armFrame = new Map();
          if (p.kind === 'wildcard') {
            matched = true;
          } else if (p.kind === 'int') {
            matched = subj === p.value;
          } else if (p.kind === 'const') {
            matched = subj === evalConst(p.defId);
          } else if (p.kind === 'variant') {
            const tag = heap.intrinsics.r4_get32(subj, 0);
            if (tag === p.tag) {
              matched = true;
              for (let k = 0; k < p.bindings.length; k++) {
                if (p.bindings[k] !== '_') {
                  armFrame.set(p.bindings[k], heap.intrinsics.r4_get32(subj, 1 + k));
                }
              }
            }
          }
          if (matched) {
            frames.push(armFrame);
            try {
              return arm.body.node === 'block'
                ? evalBlock(arm.body, frames)
                : evalExpr(arm.body, frames);
            } finally {
              frames.pop();
            }
          }
        }
        throw new CheckFault('MatchExhausted', 'No match arm matched value');
      }
      default:
        throw new CheckFault('RuntimeFault', `Unhandled AST node '${node.node}'`);
    }
  }

  function evalBlock(block, frames) {
    frames.push(new Map());
    let lastVal = 0;
    try {
      for (const s of block.stmts) {
        step();
        switch (s.node) {
          case 'let': {
            const v = evalExpr(s.init, frames);
            frames[frames.length - 1].set(s.name, v);
            lastVal = 0;
            break;
          }
          case 'assign': {
            const v = evalExpr(s.value, frames);
            if (s.fieldPath.length === 0) {
              setVar(frames, s.target, v);
            } else {
              let h = lookupVar(frames, s.target);
              for (let k = 0; k < s.fieldPath.length - 1; k++) {
                h = heap.intrinsics.r4_get32(h, s.fieldPath[k].fieldIndex);
              }
              heap.intrinsics.r4_set32(h, s.fieldPath[s.fieldPath.length - 1].fieldIndex, v);
            }
            lastVal = 0;
            break;
          }
          case 'geis': {
            const cond = evalExpr(s.cond, frames);
            if (cond === 0) {
              throw new CheckFault('GeisFailed', `geis contract failed at line ${s.line}`, s.line);
            }
            lastVal = 0;
            break;
          }
          case 'return': {
            const v = s.value ? evalExpr(s.value, frames) : 0;
            return { signal: RETURN_SIGNAL, value: v };
          }
          case 'break':
            return { signal: BREAK_SIGNAL };
          case 'continue':
            return { signal: CONTINUE_SIGNAL };
          case 'while': {
            while (evalExpr(s.cond, frames) !== 0) {
              const r = evalBlock(s.body, frames);
              if (r && typeof r === 'object' && r.signal) {
                if (r.signal === RETURN_SIGNAL) return r;
                if (r.signal === BREAK_SIGNAL) break;
                if (r.signal === CONTINUE_SIGNAL) continue;
              }
            }
            lastVal = 0;
            break;
          }
          case 'if':
          case 'match': {
            const r = evalExpr(s, frames);
            if (r && typeof r === 'object' && r.signal) return r;
            lastVal = r;
            break;
          }
          case 'expr_stmt': {
            lastVal = evalExpr(s.expr, frames);
            break;
          }
          default:
            throw new CheckFault('RuntimeFault', `Unhandled stmt '${s.node}'`);
        }
      }
      return lastVal;
    } finally {
      frames.pop();
    }
  }

  function callFn(defId, args) {
    if (++depth > MAX_DEPTH) {
      throw new CheckFault('StackOverflow', `Call depth exceeded ${MAX_DEPTH}`);
    }
    try {
      const ast = asts.get(defId);
      if (!ast || ast.kind !== 'fn') {
        throw new CheckFault('Unknown', `Missing function AST '${defId}'`);
      }
      const fnFrame = new Map();
      for (let k = 0; k < ast.params.length; k++) {
        fnFrame.set(ast.params[k].name, args[k] | 0);
      }
      const frames = [fnFrame];
      for (const hc of ast.headerGeis || []) {
        if (hc.kind === 'geis' || hc.kind === 'requires') {
          if (evalExpr(hc.cond, frames) === 0) {
            throw new CheckFault('GeisFailed', `Header ${hc.kind} failed in '${ast.name}'`, hc.line);
          }
        }
      }
      const res = evalBlock(ast.body, frames);
      const retVal = (res && typeof res === 'object' && res.signal === RETURN_SIGNAL) ? res.value : 0;
      for (const hc of ast.headerGeis || []) {
        if (hc.kind === 'ensures') {
          frames.push(new Map([['result', retVal]]));
          const ok = evalExpr(hc.cond, frames);
          frames.pop();
          if (ok === 0) {
            throw new CheckFault('EnsuresFailed', `Header ensures failed in '${ast.name}'`, hc.line);
          }
        }
      }
      return retVal | 0;
    } finally {
      depth--;
    }
  }

  try {
    const val = callFn(testDef.id, []);
    if (testDef.returnType === 'Bool') {
      return val !== 0
        ? { ok: true, value: true }
        : { ok: false, value: false, error: `Test '${testDef.name}' returned false` };
    }
    return val === 0
      ? { ok: true, value: val }
      : { ok: false, value: val, error: `Test '${testDef.name}' returned non-zero status ${val}` };
  } catch (err) {
    return {
      ok: false,
      error: `${err.code || 'RuntimeFault'}: ${err.message}`,
    };
  }
}

// ============================================================================
// Unified Incremental Definition Verification Entry Points
// ============================================================================

/**
 * Verify ONLY the specified `defIdsToCheck` using Runelle's real checker for each
 * definition's mode (Mode A `runelle/check.js`, Mode B `runelle/pure.js`, or Stage-4
 * strict parser & static semantic checker).
 * Returns `{ ok, checkedCount, defResults: Map<defId, { ok, checker, diagnostics }>, diagnostics }`.
 */
function checkDefinitions(defIdsToCheck, index, sourceByRel) {
  const diagnostics = [];
  const defResults = new Map();

  // First surface any file-level lex / parse / duplicate errors immediately
  const filesWithParseErrors = new Set();
  for (const [rel, fRec] of Object.entries(index.files)) {
    if (fRec.parseErrors && fRec.parseErrors.length > 0) {
      filesWithParseErrors.add(rel);
      for (const pe of fRec.parseErrors) {
        diagnostics.push({
          file: rel,
          line: pe.line || 1,
          defId: null,
          code: pe.code || 'Syntax',
          message: pe.message || 'Parse error',
        });
      }
    }
  }

  // Partition definitions to check by mode
  const modeBByFile = new Map();
  const stage4Defs = [];
  const jobDefs = [];

  for (const id of defIdsToCheck) {
    const def = index.defs[id];
    if (!def) continue;
    if (filesWithParseErrors.has(def.file)) {
      defResults.set(id, {
        ok: false,
        checker: def.mode,
        diagnostics: index.files[def.file].parseErrors.map(pe => ({
          file: def.file,
          line: pe.line || 1,
          defId: id,
          code: pe.code || 'Syntax',
          message: pe.message,
        })),
      });
      continue;
    }
    if (def.mode === 'job') jobDefs.push(def);
    else if (def.mode === 'stage4') stage4Defs.push(def);
    else {
      if (!modeBByFile.has(def.file)) modeBByFile.set(def.file, []);
      modeBByFile.get(def.file).push(def);
    }
  }

  // Validate explicit import/access lines on every file (O(imports), sub-millisecond)
  // so adding or breaking an import directive never produces a false skip.
  const allModules = new Set();
  for (const fRec of Object.values(index.files)) {
    if (fRec.moduleName) allModules.add(fRec.moduleName);
  }
  for (const [rel, fRec] of Object.entries(index.files)) {
    if (filesWithParseErrors.has(rel)) continue;
    for (const imp of fRec.imports || []) {
      if (!allModules.has(imp.moduleName)) {
        diagnostics.push({
          file: rel,
          line: imp.line || 1,
          defId: null,
          code: 'MissingModule',
          message: `Imported module '${imp.moduleName}' not found`,
        });
        continue;
      }
      if (imp.symbolName) {
        const tid = `${imp.moduleName}::${imp.symbolName}`;
        const targetDef = index.defs[tid];
        if (!targetDef) {
          diagnostics.push({
            file: rel,
            line: imp.line || 1,
            defId: null,
            code: 'MissingExport',
            message: `Imported symbol '${imp.moduleName}.${imp.symbolName}' not found`,
          });
        } else if (fRec.mode === 'mode_b' && !targetDef.exported) {
          diagnostics.push({
            file: rel,
            line: imp.line || 1,
            defId: null,
            code: 'PrivateExport',
            message: `Imported symbol '${imp.moduleName}.${imp.symbolName}' is private`,
          });
        }
      }
    }
  }

  // 1. Mode A jobs
  for (const def of jobDefs) {
    const diags = checkJobDef(def, sourceByRel);
    const ok = diags.length === 0;
    defResults.set(def.id, { ok, checker: 'runelle/check', diagnostics: diags });
    for (const d of diags) diagnostics.push(d);
  }

  // 2. Mode B definitions (via runelle/pure.js)
  for (const [rel, defs] of modeBByFile.entries()) {
    const fileRec = index.files[rel];
    // Fast batch path when checking >= 2 defs in the same small Mode B file
    if (defs.length >= 2 && defs.length === fileRec.defIds.length) {
      const batch = checkModeBFileBatch(fileRec, defs.map(d => d.id), index, sourceByRel);
      if (batch && batch.ok) {
        for (const d of defs) {
          defResults.set(d.id, { ok: true, checker: 'runelle/pure', diagnostics: [] });
        }
        continue;
      }
    }
    // Minimal per-definition closed-slice verification via runelle/pure.js
    for (const def of defs) {
      const diags = checkModeBDef(def, index, sourceByRel);
      const ok = diags.length === 0;
      defResults.set(def.id, { ok, checker: 'runelle/pure', diagnostics: diags });
      for (const d of diags) diagnostics.push(d);
    }
  }

  // 3. Stage-4 definitions (strict recursive-descent AST & static semantic checker)
  if (stage4Defs.length > 0) {
    const env = buildStage4Env(index);
    for (const def of stage4Defs) {
      try {
        parseAndCheckStage4Def(def, index, sourceByRel, env);
        defResults.set(def.id, { ok: true, checker: 'stage4-static', diagnostics: [] });
      } catch (err) {
        const diag = {
          file: def.file,
          line: err.line || def.line || 1,
          defId: def.id,
          code: err.code || 'Syntax',
          message: err.message || String(err),
        };
        defResults.set(def.id, { ok: false, checker: 'stage4-static', diagnostics: [diag] });
        diagnostics.push(diag);
      }
    }
  }

  return {
    ok: diagnostics.length === 0,
    checkedCount: defResults.size,
    defResults,
    diagnostics,
  };
}

/**
 * Execute a single test entry using Runelle's real evaluator (Mode B via `runelle/pure.js`
 * or Stage-4 via bounded Stage-4 interpreter).
 */
function executeTestEntry(testDef, index, sourceByRel, stage4Env = null) {
  if (testDef.mode === 'stage4') {
    const env = stage4Env || buildStage4Env(index);
    return runStage4Test(testDef, index, sourceByRel, env);
  }
  return runModeBTest(testDef, index, sourceByRel);
}

module.exports = {
  CheckFault,
  checkDefinitions,
  executeTestEntry,
  buildStage4Env,
  parseAndCheckStage4Def,
  collectClosureIds,
};
