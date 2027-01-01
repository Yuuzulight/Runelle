'use strict';

const {
  findCodeTokenAtPosition,
  findEnclosingScope,
  inferReceiverType,
  makeRange,
  tokenRange,
  posCompare,
} = require('./analyzer');

function locationOf(uri, range) {
  return { uri, range };
}

function sameLocation(a, b) {
  return Boolean(
    a && b &&
    a.uri === b.uri &&
    a.range.start.line === b.range.start.line &&
    a.range.start.character === b.range.start.character &&
    a.range.end.line === b.range.end.line &&
    a.range.end.character === b.range.end.character,
  );
}

function findWorkspaceModuleAnalysis(moduleName, workspaceAnalyses) {
  if (!workspaceAnalyses) return null;
  for (const a of workspaceAnalyses.values()) {
    if ((a.unitKind === 'module' || a.unitKind === 'domain') && a.unitName === moduleName) {
      return a;
    }
  }
  return null;
}

/**
 * Identify the canonical symbol target at `position` inside `analysis`.
 * Returns null if cursor is not on a symbol identifier (e.g. keyword, literal, whitespace).
 */
function identifySymbol(uri, analysis, position, workspaceAnalyses, stdlibCatalog) {
  const hit = findCodeTokenAtPosition(analysis.codeTokens, position);
  if (!hit || hit.token.kind !== 'ident') return null;

  const { token, index } = hit;
  const word = token.word;
  const codeTokens = analysis.codeTokens;
  const prev = codeTokens[index - 1];
  const next = codeTokens[index + 1];

  // Explicit keyword positions are NOT user symbols
  if (analysis.headerToken === token) return null;
  for (const imp of analysis.imports) {
    if (imp.keywordToken === token) return null;
    if (imp.moduleToken === token) return null;
    if (imp.symbolToken === token) {
      return resolveImportedTarget(imp.moduleName, imp.symbolName, workspaceAnalyses, stdlibCatalog);
    }
  }
  for (const ext of analysis.externs || []) {
    if (ext.externKeywordToken === token || ext.keywordToken === token) return null;
    if (ext.token === token) {
      return {
        kind: 'function',
        name: ext.name,
        uri,
        range: ext.selectionRange,
        exported: false,
        moduleName: null,
        isExtern: true,
      };
    }
  }
  for (const fn of analysis.functions) {
    if (fn.kernelKeywordToken === token || fn.keywordToken === token) return null;
    for (const c of fn.contracts) {
      if (c.keywordToken === token) return null;
    }
    for (const b of fn.bindings || []) {
      if (b.keywordToken === token || b.mutToken === token) return null;
      if (b.token === token) {
        return { kind: 'local', name: b.name, uri, range: b.selectionRange, scope: fn };
      }
    }
    if (fn.token === token) {
      return {
        kind: 'function',
        name: fn.name,
        uri,
        range: fn.selectionRange,
        exported: fn.exported,
        moduleName: (analysis.unitKind === 'module' || analysis.unitKind === 'domain') ? analysis.unitName : null,
      };
    }
  }
  for (const wv of analysis.weaves) {
    if (wv.keywordToken === token) return null;
    if (wv.token === token) {
      return {
        kind: 'function',
        name: wv.name,
        uri,
        range: wv.selectionRange,
        exported: false,
        moduleName: null,
      };
    }
  }
  for (const st of analysis.structs) {
    if (st.keywordToken === token) return null;
    if (st.token === token) {
      return { kind: 'struct', name: st.name, uri, range: st.selectionRange };
    }
    for (const f of st.fields) {
      if (f.token === token) {
        return { kind: 'field', name: f.name, parentStruct: st.name, uri, range: f.selectionRange };
      }
    }
  }
  for (const en of analysis.enums) {
    if (en.keywordToken === token) return null;
    if (en.token === token) {
      return { kind: 'enum', name: en.name, uri, range: en.selectionRange };
    }
    for (const v of en.variants) {
      if (v.token === token) {
        return { kind: 'enumMember', name: v.name, parentEnum: en.name, uri, range: v.selectionRange };
      }
    }
  }
  for (const svc of analysis.services || []) {
    if (svc.keywordToken === token) return null;
    if (svc.token === token) {
      return { kind: 'service', name: svc.name, uri, range: svc.selectionRange };
    }
    for (const m of svc.methods || []) {
      if (m.keywordToken === token) return null;
      if (m.token === token) {
        return { kind: 'serviceMethod', name: m.name, parentService: svc.name, uri, range: m.selectionRange };
      }
    }
  }
  for (const col of analysis.collections) {
    if (col.keywordToken === token) return null;
    if (col.token === token) {
      return { kind: 'collection', name: col.name, uri, range: col.selectionRange };
    }
  }
  for (const tr of analysis.traits) {
    if (tr.keywordToken === token) return null;
    if (tr.token === token) {
      return { kind: 'trait', name: tr.name, uri, range: tr.selectionRange };
    }
  }
  for (const c of analysis.constants) {
    if (c.keywordToken === token) return null;
    if (c.token === token) {
      return { kind: 'constant', name: c.name, uri, range: c.selectionRange };
    }
  }
  for (const job of analysis.jobs) {
    if (job.keywordToken === token) return null;
    if (job.token === token) {
      return { kind: 'job', name: job.name, uri, range: job.selectionRange };
    }
    for (const b of job.bindings) {
      if (b.keywordToken === token) return null;
      if (b.token === token) {
        return { kind: 'local', name: b.name, uri, range: b.selectionRange, scope: job };
      }
    }
    for (const p of job.params) {
      if (p.authorityToken === token) return null;
    }
  }

  // Path-qualified member (`Service::op`, `Enum::Variant`) and Dot-projected field / variant / trait method
  const scope = findEnclosingScope(analysis, position);
  if (prev?.word === '::' && codeTokens[index - 2]?.kind === 'ident') {
    const qual = codeTokens[index - 2].word;
    const svc = analysis.servicesByName?.get(qual);
    if (svc?.methodsByName?.has(word)) {
      const m = svc.methodsByName.get(word);
      return { kind: 'serviceMethod', name: m.name, parentService: svc.name, uri, range: m.selectionRange };
    }
    const en = analysis.enumsByName.get(qual);
    if (en?.variantsByName?.has(word)) {
      const v = en.variantsByName.get(word);
      return { kind: 'enumMember', name: v.name, parentEnum: en.name, uri, range: v.selectionRange };
    }
  }
  if (prev?.word === '.') {
    const recvType = inferReceiverType(analysis, codeTokens, index - 1, scope);
    if (recvType) {
      if (recvType.startsWith('enum:')) {
        const en = analysis.enumsByName.get(recvType.slice(5));
        const v = en?.variantsByName.get(word);
        if (v) return { kind: 'enumMember', name: v.name, parentEnum: en.name, uri, range: v.selectionRange };
      }
      const st = analysis.structsByName.get(recvType);
      const field = st?.fieldsByName.get(word);
      if (field) return { kind: 'field', name: field.name, parentStruct: st.name, uri, range: field.selectionRange };
    }
    return null;
  }

  // Enclosing scope parameter, local binding, tether binding, match binding
  if (scope) {
    if (scope.tetherBindings) {
      for (const tb of scope.tetherBindings) {
        if (tb.name === word && index >= tb.scopeStartIdx && index <= tb.scopeEndIdx) {
          return {
            kind: 'tetherBinding',
            name: tb.name,
            uri,
            range: tb.selectionRange,
            scope,
            binding: tb,
          };
        }
      }
    }
    if (scope.matchBindings) {
      for (const mb of scope.matchBindings) {
        if (mb.name === word && index >= mb.scopeStartIdx && index <= mb.scopeEndIdx) {
          return {
            kind: 'matchBinding',
            name: mb.name,
            uri,
            range: mb.selectionRange,
            scope,
            binding: mb,
          };
        }
      }
    }
    const param = scope.paramsByName?.get(word);
    if (param && (param.token === token || (next?.word !== '(' && next?.word !== '<'))) {
      return { kind: 'parameter', name: param.name, uri, range: param.selectionRange, scope };
    }
    const binding = scope.bindingsByName?.get(word);
    if (binding) {
      return { kind: 'local', name: binding.name, uri, range: binding.selectionRange, scope };
    }
  }

  // Top-level local declarations referenced in expressions or annotations
  const localExtern = analysis.externsByName?.get(word);
  if (localExtern) {
    return {
      kind: 'function',
      name: localExtern.name,
      uri,
      range: localExtern.selectionRange,
      exported: false,
      moduleName: null,
      isExtern: true,
    };
  }

  const localFn = analysis.functionsByName.get(word);
  if (localFn) {
    // Exclude match arm variant tags (e.g. `geis(x) ->`)
    if (!isMatchArmTag(codeTokens, index)) {
      return {
        kind: 'function',
        name: localFn.name,
        uri,
        range: localFn.selectionRange,
        exported: Boolean(localFn.exported),
        moduleName: (analysis.unitKind === 'module' || analysis.unitKind === 'domain') ? analysis.unitName : null,
      };
    }
  }

  const localSvc = analysis.servicesByName?.get(word);
  if (localSvc) return { kind: 'service', name: localSvc.name, uri, range: localSvc.selectionRange };

  const localStruct = analysis.structsByName.get(word);
  if (localStruct) return { kind: 'struct', name: localStruct.name, uri, range: localStruct.selectionRange };

  const localEnum = analysis.enumsByName.get(word);
  if (localEnum) return { kind: 'enum', name: localEnum.name, uri, range: localEnum.selectionRange };

  const localCol = analysis.collectionsByName.get(word);
  if (localCol) return { kind: 'collection', name: localCol.name, uri, range: localCol.selectionRange };

  const localTrait = analysis.traitsByName.get(word);
  if (localTrait) return { kind: 'trait', name: localTrait.name, uri, range: localTrait.selectionRange };

  const localConst = analysis.constantsByName.get(word);
  if (localConst) return { kind: 'constant', name: localConst.name, uri, range: localConst.selectionRange };

  // Imported symbol usage
  const imp = analysis.importsByName.get(word);
  if (imp) {
    return resolveImportedTarget(imp.moduleName, imp.symbolName, workspaceAnalyses, stdlibCatalog);
  }

  // Direct stdlib/stage4/* export call (Stage-4 concatenated --lib convention)
  if ((analysis.isStage4 && !analysis.isStage6 || next?.word === '(') && stdlibCatalog) {
    for (const stdMod of stdlibCatalog.values()) {
      if (stdMod.tier !== 'stage4') continue;
      const exp = stdMod.exports.get(word);
      if (exp) {
        return {
          kind: 'function',
          name: exp.name,
          uri: stdMod.uri,
          range: makeRange(exp.line, exp.character, exp.line, exp.endCharacter),
          exported: true,
          moduleName: stdMod.name,
          isStdlib: true,
        };
      }
    }
  }

  return null;
}

function resolveImportedTarget(moduleName, symbolName, workspaceAnalyses, stdlibCatalog) {
  const wsMod = findWorkspaceModuleAnalysis(moduleName, workspaceAnalyses);
  if (wsMod) {
    const fn = wsMod.functionsByName.get(symbolName);
    if (fn) {
      return {
        kind: 'function',
        name: fn.name,
        uri: wsMod.uri,
        range: fn.selectionRange,
        exported: fn.exported,
        moduleName,
      };
    }
  }
  const stdMod = stdlibCatalog?.get(moduleName);
  const stdExp = stdMod?.exports.get(symbolName);
  if (stdExp) {
    return {
      kind: 'function',
      name: stdExp.name,
      uri: stdMod.uri,
      range: makeRange(stdExp.line, stdExp.character, stdExp.line, stdExp.endCharacter),
      exported: true,
      moduleName,
      isStdlib: true,
    };
  }
  return null;
}

function isMatchArmTag(codeTokens, idx) {
  if (codeTokens[idx + 1]?.word === '=>') return true;
  if (codeTokens[idx + 1]?.word !== '(') return false;
  let depth = 0;
  for (let j = idx + 1; j < codeTokens.length; j++) {
    const w = codeTokens[j].word;
    if (w === '(') depth++;
    else if (w === ')') {
      depth--;
      if (depth === 0) {
        const after = codeTokens[j + 1]?.word;
        return after === '->' || after === '=>';
      }
    }
  }
  return false;
}

function resolveEnhancedDefinition(uri, analysis, position, workspaceAnalyses, stdlibCatalog, checkedDefinitionFn) {
  // 1. Prefer Runelle's exact checked definition resolver first
  if (typeof checkedDefinitionFn === 'function') {
    const checked = checkedDefinitionFn(uri, position);
    if (checked) return checked;
  }

  // 2. Fallback to structural & stdlib-aware resolution (constants, enums, traits, stdlib imports)
  const target = identifySymbol(uri, analysis, position, workspaceAnalyses, stdlibCatalog);
  if (!target) return null;

  // Do not jump from a declaration onto itself if checkedDefinition returned null on a syntax-broken file,
  // unless it's a reference to a different location (or an import to stdlib).
  const hit = findCodeTokenAtPosition(analysis.codeTokens, position);
  if (!hit) return null;
  const hitLoc = locationOf(uri, tokenRange(hit.token));
  const targetLoc = locationOf(target.uri, target.range);
  if (sameLocation(hitLoc, targetLoc)) return null;
  return targetLoc;
}

function collectMatchesInAnalysis(analysis, target) {
  const results = [];
  const { codeTokens, uri } = analysis;

  // Helper: is code token index inside a specific scope?
  const inScope = (tok, scope) => {
    const pos = { line: tok.line, character: tok.character };
    return posCompare(pos, scope.range.start) >= 0 && posCompare(pos, scope.range.end) <= 0;
  };

  if (target.kind === 'parameter' || target.kind === 'local' || target.kind === 'matchBinding' || target.kind === 'tetherBinding') {
    if (uri !== target.uri) return results;
    const scope = target.scope;
    for (let i = 0; i < codeTokens.length; i++) {
      const tok = codeTokens[i];
      if (tok.kind !== 'ident' || tok.word !== target.name) continue;
      if (!inScope(tok, scope)) continue;
      if (codeTokens[i - 1]?.word === '.') continue;
      if (tok === scope.keywordToken || tok === scope.token) continue;
      if (target.kind === 'matchBinding' || target.kind === 'tetherBinding') {
        if (i < target.binding.scopeStartIdx || i > target.binding.scopeEndIdx) continue;
      } else {
        // Skip if shadowed by a match arm binding with same name
        const shadowed = (scope.matchBindings || []).some(
          mb => mb.name === target.name && i >= mb.scopeStartIdx && i <= mb.scopeEndIdx,
        );
        if (shadowed) continue;
      }
      // Skip function call tokens with same spelling as parameter (e.g. `chant(chant)`)
      const isDecl = sameLocation(locationOf(uri, tokenRange(tok)), locationOf(target.uri, target.range));
      if (!isDecl && (codeTokens[i + 1]?.word === '(' || codeTokens[i + 1]?.word === '<')) continue;
      results.push(locationOf(uri, tokenRange(tok)));
    }
    // Also check string interpolations `${name}` inside scope
    for (const tok of codeTokens) {
      if (tok.kind !== 'string' || !tok.interpolations?.length) continue;
      if (!inScope(tok, scope)) continue;
      for (const interp of tok.interpolations) {
        if (interp.name === target.name) {
          results.push(locationOf(uri, makeRange(interp.line, interp.character, interp.line, interp.endCharacter)));
        }
      }
    }
    return results;
  }

  if (target.kind === 'serviceMethod') {
    if (uri !== target.uri) return results;
    for (let i = 0; i < codeTokens.length; i++) {
      const tok = codeTokens[i];
      if (tok.kind !== 'ident' || tok.word !== target.name) continue;
      const loc = locationOf(uri, tokenRange(tok));
      if (sameLocation(loc, locationOf(target.uri, target.range))) {
        results.push(loc);
        continue;
      }
      if (codeTokens[i - 1]?.word === '::' && codeTokens[i - 2]?.word === target.parentService) {
        results.push(loc);
      }
    }
    return results;
  }

  if (target.kind === 'field') {
    if (uri !== target.uri) return results;
    for (let i = 0; i < codeTokens.length; i++) {
      const tok = codeTokens[i];
      if (tok.kind !== 'ident' || tok.word !== target.name) continue;
      const loc = locationOf(uri, tokenRange(tok));
      if (sameLocation(loc, locationOf(target.uri, target.range))) {
        results.push(loc);
        continue;
      }
      if (codeTokens[i - 1]?.word === '.') {
        const scope = findEnclosingScope(analysis, { line: tok.line, character: tok.character });
        const recvType = inferReceiverType(analysis, codeTokens, i - 1, scope);
        if (recvType === target.parentStruct) {
          results.push(loc);
        }
      }
    }
    return results;
  }

  if (target.kind === 'enumMember') {
    if (uri !== target.uri) return results;
    for (let i = 0; i < codeTokens.length; i++) {
      const tok = codeTokens[i];
      if (tok.kind !== 'ident' || tok.word !== target.name) continue;
      const loc = locationOf(uri, tokenRange(tok));
      if (sameLocation(loc, locationOf(target.uri, target.range))) {
        results.push(loc);
        continue;
      }
      if ((codeTokens[i - 1]?.word === '.' || codeTokens[i - 1]?.word === '::') && codeTokens[i - 2]?.word === target.parentEnum) {
        results.push(loc);
        continue;
      }
      if (isMatchArmTag(codeTokens, i)) {
        results.push(loc);
      }
    }
    return results;
  }

  if (target.kind === 'struct' || target.kind === 'enum' || target.kind === 'service' ||
      target.kind === 'collection' || target.kind === 'trait' || target.kind === 'constant') {
    if (uri !== target.uri) return results;
    for (let i = 0; i < codeTokens.length; i++) {
      const tok = codeTokens[i];
      if (tok.kind !== 'ident' || tok.word !== target.name) continue;
      if (codeTokens[i - 1]?.word === '.') continue;
      const scope = findEnclosingScope(analysis, { line: tok.line, character: tok.character });
      if (scope && target.kind === 'constant' && scope.paramsByName?.has(target.name)) continue;
      results.push(locationOf(uri, tokenRange(tok)));
    }
    if (target.kind === 'constant') {
      for (const tok of codeTokens) {
        if (tok.kind !== 'string' || !tok.interpolations?.length) continue;
        for (const interp of tok.interpolations) {
          if (interp.name === target.name) {
            results.push(locationOf(uri, makeRange(interp.line, interp.character, interp.line, interp.endCharacter)));
          }
        }
      }
    }
    return results;
  }

  if (target.kind === 'function') {
    const isDefiningDoc = uri === target.uri;
    const importedHere = target.moduleName
      ? analysis.imports.find(imp => imp.moduleName === target.moduleName && imp.symbolName === target.name)
      : null;

    if (!isDefiningDoc && !importedHere) return results;

    if (importedHere) {
      results.push(locationOf(uri, tokenRange(importedHere.symbolToken)));
    }

    for (let i = 0; i < codeTokens.length; i++) {
      const tok = codeTokens[i];
      if (tok.kind !== 'ident' || tok.word !== target.name) continue;
      const loc = locationOf(uri, tokenRange(tok));

      // Skip the import token (already added above)
      if (importedHere && tok === importedHere.symbolToken) continue;

      // Include declaration in defining document
      if (isDefiningDoc && sameLocation(loc, locationOf(target.uri, target.range))) {
        results.push(loc);
        continue;
      }

      // Skip dot-member projections (fields, enum variants, module imports)
      if (codeTokens[i - 1]?.word === '.') continue;
      // Skip match arm variant tags
      if (isMatchArmTag(codeTokens, i)) continue;
      // Skip struct field declarations
      if (codeTokens[i + 1]?.word === ':') continue;
      // Skip contract keywords (e.g. `geis lt(...)` when a function is also named `geis`)
      let isContractKw = false;
      for (const fn of analysis.functions) {
        if (fn.contracts.some(c => c.keywordToken === tok)) { isContractKw = true; break; }
      }
      if (isContractKw) continue;

      // Check call / generic call / repeat or collection callback / impl target / weave stage
      const prevW = codeTokens[i - 1]?.word;
      const nextW = codeTokens[i + 1]?.word;
      const isCall = nextW === '(' || nextW === '<';
      const isCallback = isHigherOrderCallback(codeTokens, i);
      const isImplTarget = prevW === '=' && nextW === ';';
      const isWeaveStage = (prevW === '=' || prevW === '->') && (nextW === '->' || nextW === ';');

      if (isCall || isCallback || isImplTarget || isWeaveStage) {
        results.push(loc);
      }
    }
    return results;
  }

  return results;
}

const CALLBACK_CALLEES = new Set(['repeat', 'fold', 'map', 'filter', 'any', 'all']);

function isHigherOrderCallback(codeTokens, idx) {
  const prevW = codeTokens[idx - 1]?.word;
  const nextW = codeTokens[idx + 1]?.word;
  if (nextW !== ')' || (prevW !== ',' && prevW !== '(')) return false;
  let depth = 0;
  for (let j = idx - 1; j >= 0; j--) {
    const w = codeTokens[j].word;
    if (w === ')') depth++;
    else if (w === '(') {
      if (depth === 0) {
        const callee = codeTokens[j - 1]?.word;
        return CALLBACK_CALLEES.has(callee);
      }
      depth--;
    }
  }
  return false;
}

function provideReferences(uri, analysis, position, includeDeclaration, workspaceAnalyses, stdlibCatalog) {
  if (!analysis || !position) return [];

  const target = identifySymbol(uri, analysis, position, workspaceAnalyses, stdlibCatalog);
  if (!target) return [];

  const declLoc = locationOf(target.uri, target.range);
  const found = [];
  const seen = new Set();

  const addLoc = loc => {
    const key = `${loc.uri}:${loc.range.start.line}:${loc.range.start.character}:${loc.range.end.line}:${loc.range.end.character}`;
    if (seen.has(key)) return;
    seen.add(key);
    found.push(loc);
  };

  if (includeDeclaration) {
    addLoc(declLoc);
  }

  const allAnalyses = workspaceAnalyses ? [...workspaceAnalyses.values()] : [analysis];
  if (!allAnalyses.some(a => a.uri === uri)) allAnalyses.unshift(analysis);

  for (const docAnalysis of allAnalyses) {
    for (const loc of collectMatchesInAnalysis(docAnalysis, target)) {
      if (!includeDeclaration && sameLocation(loc, declLoc)) continue;
      addLoc(loc);
    }
  }

  return found;
}

module.exports = {
  identifySymbol,
  resolveEnhancedDefinition,
  provideReferences,
  sameLocation,
};
