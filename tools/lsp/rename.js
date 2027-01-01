'use strict';

const {
  IDENT_RE,
  ALL_RESERVED_FOR_RENAME,
  findTokenAtPosition,
  findCodeTokenAtPosition,
  tokenRange,
  posCompare,
} = require('./analyzer');
const { identifySymbol, provideReferences } = require('./references');

class LspResponseError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const INVALID_PARAMS = -32602;

function validateRenameTarget(uri, analysis, position, workspaceAnalyses, stdlibCatalog) {
  if (!analysis || !position || !Number.isInteger(position.line) || !Number.isInteger(position.character) ||
      position.line < 0 || position.character < 0) {
    throw new LspResponseError(INVALID_PARAMS, 'Invalid cursor position for rename');
  }

  const rawHit = findTokenAtPosition(analysis.tokens, position);
  if (!rawHit) {
    throw new LspResponseError(INVALID_PARAMS, 'No renameable symbol at cursor position');
  }
  if (rawHit.token.kind !== 'ident') {
    throw new LspResponseError(INVALID_PARAMS, `Cannot rename ${rawHit.token.kind} token`);
  }

  const codeHit = findCodeTokenAtPosition(analysis.codeTokens, position);
  if (!codeHit) {
    throw new LspResponseError(INVALID_PARAMS, 'No renameable identifier at cursor position');
  }

  const target = identifySymbol(uri, analysis, position, workspaceAnalyses, stdlibCatalog);
  if (!target) {
    throw new LspResponseError(
      INVALID_PARAMS,
      `Cannot rename keyword, built-in, or non-symbol identifier '${codeHit.token.word}'`,
    );
  }

  if (target.isStdlib && !workspaceAnalyses?.has(target.uri)) {
    throw new LspResponseError(
      INVALID_PARAMS,
      `Cannot rename symbol '${target.name}' defined in read-only stdlib module '${target.moduleName}'`,
    );
  }

  return { target, hitToken: codeHit.token };
}

function providePrepareRename(uri, analysis, position, workspaceAnalyses, stdlibCatalog) {
  const { target, hitToken } = validateRenameTarget(uri, analysis, position, workspaceAnalyses, stdlibCatalog);
  return {
    range: tokenRange(hitToken),
    placeholder: target.name,
  };
}

function checkNameCollision(target, newName, ownerAnalysis) {
  if (!ownerAnalysis || newName === target.name) return;

  if (target.kind === 'parameter' || target.kind === 'local' || target.kind === 'matchBinding' || target.kind === 'tetherBinding') {
    const scope = target.scope;
    if (scope?.paramsByName?.has(newName)) {
      throw new LspResponseError(INVALID_PARAMS, `Name collision: parameter '${newName}' already exists in '${scope.name}'`);
    }
    if (scope?.bindingsByName?.has(newName)) {
      throw new LspResponseError(INVALID_PARAMS, `Name collision: binding '${newName}' already exists in '${scope.name}'`);
    }
    if (ownerAnalysis.constantsByName.has(newName) || ownerAnalysis.structsByName.has(newName) ||
        ownerAnalysis.enumsByName.has(newName) || ownerAnalysis.servicesByName?.has(newName) ||
        ownerAnalysis.collectionsByName.has(newName)) {
      throw new LspResponseError(INVALID_PARAMS, `Name collision: '${newName}' shadows a top-level declaration`);
    }
    return;
  }

  if (target.kind === 'field') {
    const st = ownerAnalysis.structsByName.get(target.parentStruct);
    if (st?.fieldsByName.has(newName)) {
      throw new LspResponseError(INVALID_PARAMS, `Name collision: field '${newName}' already exists on '${st.name}'`);
    }
    return;
  }

  if (target.kind === 'enumMember') {
    const en = ownerAnalysis.enumsByName.get(target.parentEnum);
    if (en?.variantsByName.has(newName)) {
      throw new LspResponseError(INVALID_PARAMS, `Name collision: variant '${newName}' already exists on '${en.name}'`);
    }
    return;
  }

  // Top-level declarations share a single namespace in Runelle
  if (
    ownerAnalysis.functionsByName.has(newName) ||
    ownerAnalysis.structsByName.has(newName) ||
    ownerAnalysis.enumsByName.has(newName) ||
    ownerAnalysis.servicesByName?.has(newName) ||
    ownerAnalysis.collectionsByName.has(newName) ||
    ownerAnalysis.traitsByName.has(newName) ||
    ownerAnalysis.constantsByName.has(newName) ||
    ownerAnalysis.importsByName.has(newName)
  ) {
    throw new LspResponseError(INVALID_PARAMS, `Name collision: '${newName}' is already declared in this unit`);
  }
}

function provideRename(uri, analysis, position, newName, workspaceAnalyses, stdlibCatalog) {
  if (typeof newName !== 'string' || !newName.length || !IDENT_RE.test(newName)) {
    throw new LspResponseError(INVALID_PARAMS, `Invalid Runelle identifier '${String(newName)}'`);
  }
  if (ALL_RESERVED_FOR_RENAME.has(newName)) {
    throw new LspResponseError(INVALID_PARAMS, `Cannot rename to reserved keyword or built-in '${newName}'`);
  }

  const { target } = validateRenameTarget(uri, analysis, position, workspaceAnalyses, stdlibCatalog);
  const ownerAnalysis = workspaceAnalyses?.get(target.uri) || (target.uri === uri ? analysis : null);
  checkNameCollision(target, newName, ownerAnalysis);

  const locations = provideReferences(uri, analysis, position, true, workspaceAnalyses, stdlibCatalog);
  if (!locations.length) {
    throw new LspResponseError(INVALID_PARAMS, `Could not resolve occurrences for '${target.name}'`);
  }

  // Check collisions in any importing document if renaming an exported function
  if (target.kind === 'function' && target.exported && workspaceAnalyses) {
    for (const loc of locations) {
      if (loc.uri === target.uri) continue;
      const depAnalysis = workspaceAnalyses.get(loc.uri);
      if (depAnalysis && newName !== target.name &&
          (depAnalysis.functionsByName.has(newName) || depAnalysis.importsByName.has(newName) ||
           depAnalysis.structsByName.has(newName) || depAnalysis.constantsByName.has(newName))) {
        throw new LspResponseError(INVALID_PARAMS, `Name collision: '${newName}' is already declared in '${loc.uri}'`);
      }
    }
  }

  const changes = {};
  for (const loc of locations) {
    if (!changes[loc.uri]) changes[loc.uri] = [];
    changes[loc.uri].push({ range: loc.range, newText: newName });
  }

  for (const docUri of Object.keys(changes)) {
    changes[docUri].sort((a, b) => posCompare(a.range.start, b.range.start));
  }

  return { changes };
}

module.exports = {
  LspResponseError,
  providePrepareRename,
  provideRename,
};
