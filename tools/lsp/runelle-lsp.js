#!/usr/bin/env node
'use strict';

const { MAX_MODULES } = require('../../runelle/modules');
const { encodeMessage, createMessageParser, MAX_MESSAGE_BYTES } = require('./protocol');
const { MAX_DOCUMENTS, diagnoseDocument } = require('./server');
const { extractModuleName } = require('./check-module');
const { definition } = require('./definition');
const { loadStdlibCatalog, collectStdlibDependencies, getStage4ExportIndex } = require('./stdlib-catalog');
const { analyzeDocument } = require('./analyzer');
const { parseFileDefinitions } = require('../incremental/store');
const effectCheck = require('../verify/effect-check');
const { provideHover } = require('./hover');
const { provideCompletion } = require('./completion');
const { provideDocumentSymbols, provideWorkspaceSymbols } = require('./symbols');
const { resolveEnhancedDefinition, provideReferences } = require('./references');
const { LspResponseError, providePrepareRename, provideRename } = require('./rename');
const { provideFormatting } = require('./formatting');
const { SEMANTIC_LEGEND, provideSemanticTokensFull } = require('./semantic-tokens');
const { provideCodeActions } = require('./code-actions');

const SERVER_NAME = 'runelle-lsp';
const SERVER_VERSION = '2.0.0';

const HEADER_START_RE = /^[ \t\r\n]*(?:(program|system|spell)\b(?:\s+(?:wards|weaves)\b)?(?:\s+input\s+Bytes\b)?|(module|domain)\s+[A-Za-z_]\w*)(?:\s+strings\b)?/;

function extractImportedModules(text) {
  if (typeof text !== 'string') return [];
  const header = HEADER_START_RE.exec(text);
  if (!header) return [];
  const themed = header[1] === 'system' || header[1] === 'spell' || header[2] === 'domain';
  const importClauseRe = themed
    ? /^[ \t\r\n]*(?:import|access)\s+([A-Za-z_]\w*)\s*\.\s*[A-Za-z_]\w*\b/
    : /^[ \t\r\n]*import\s+([A-Za-z_]\w*)\s*\.\s*[A-Za-z_]\w*\b/;
  const mods = [];
  const seen = new Set();
  let pos = header[0].length;
  while (pos < text.length) {
    const match = importClauseRe.exec(text.slice(pos));
    if (!match) break;
    const name = match[1];
    if (!seen.has(name)) {
      seen.add(name);
      mods.push(name);
    }
    pos += match[0].length;
  }
  return mods;
}

function uriDir(uri) {
  if (typeof uri !== 'string') return '';
  const idx = uri.lastIndexOf('/');
  return idx >= 0 ? uri.slice(0, idx) : '';
}

function truncateUtf8(str, maxBytes) {
  if (Buffer.byteLength(str, 'utf8') <= maxBytes) return str;
  const buf = Buffer.from(str, 'utf8');
  let end = Math.max(0, maxBytes - 3);
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString('utf8') + '...';
}

function fitNotificationPayload(method, params) {
  const full = { jsonrpc: '2.0', method, params };
  if (Buffer.byteLength(JSON.stringify(full), 'utf8') <= MAX_MESSAGE_BYTES) return full;
  const compactDiags = Array.isArray(params?.diagnostics)
    ? params.diagnostics.map(d => ({
        range: d.range,
        severity: d.severity,
        code: d.code,
        source: d.source,
        message: typeof d.message === 'string' ? truncateUtf8(d.message, 256) : 'Diagnostic',
      }))
    : [];
  const compact = { jsonrpc: '2.0', method, params: { ...params, diagnostics: compactDiags } };
  if (Buffer.byteLength(JSON.stringify(compact), 'utf8') <= MAX_MESSAGE_BYTES) return compact;
  return { jsonrpc: '2.0', method, params: { uri: params?.uri, diagnostics: compactDiags.slice(0, 1) } };
}

function applyContentChanges(prevText, changes) {
  let text = typeof prevText === 'string' ? prevText : '';
  for (const change of changes) {
    if (typeof change?.text !== 'string') continue;
    if (!change.range) {
      text = change.text;
      continue;
    }
    const lines = text.split('\n');
    const offsetOf = pos => {
      let off = 0;
      const maxLine = Math.min(pos.line, lines.length - 1);
      for (let i = 0; i < maxLine; i++) off += lines[i].length + 1;
      return off + Math.min(pos.character, (lines[maxLine] || '').length);
    };
    const startOff = offsetOf(change.range.start);
    const endOff = offsetOf(change.range.end);
    text = text.slice(0, startOff) + change.text + text.slice(endOff);
  }
  return text;
}

function lineSpanRange(text, line0, col0 = 0, spanName = null) {
  const lines = text.split(/\r?\n/);
  const clampedLine = Math.max(0, Math.min(line0, Math.max(0, lines.length - 1)));
  const lineStr = lines[clampedLine] || '';
  if (spanName) {
    const idx = lineStr.indexOf(spanName, Math.max(0, col0));
    const found = idx >= 0 ? idx : lineStr.indexOf(spanName);
    if (found >= 0) {
      return {
        start: { line: clampedLine, character: found },
        end: { line: clampedLine, character: found + spanName.length },
      };
    }
  }
  const startChar = Math.max(0, Math.min(col0, lineStr.length));
  const endChar = Math.max(startChar + 1, lineStr.length > startChar ? lineStr.length : startChar);
  return {
    start: { line: clampedLine, character: startChar },
    end: { line: clampedLine, character: Math.min(endChar, lineStr.length || startChar) },
  };
}

function createProductionLspServer({ send, onExit } = {}) {
  if (typeof send !== 'function') {
    throw new TypeError('send callback is required');
  }

  const documents = new Map();
  const analyses = new Map();
  const stdlibCatalog = loadStdlibCatalog();

  let initialized = false;
  let shutdownRequested = false;
  let delimiterHints = true;
  let repeatDefinitions = true;
  let autoResolveStdlib = true;
  let enableEffectDiagnostics = true;

  function reply(id, result) {
    send({ jsonrpc: '2.0', id, result });
  }

  function replyError(id, code, message) {
    send({ jsonrpc: '2.0', id, error: { code, message } });
  }

  function getAnalysis(uri) {
    const existing = analyses.get(uri);
    if (existing) return existing;
    const text = documents.get(uri);
    if (typeof text !== 'string') return null;
    const built = analyzeDocument(uri, text);
    analyses.set(uri, built);
    return built;
  }

  function setDocument(uri, text) {
    if (!documents.has(uri) && documents.size >= MAX_DOCUMENTS) {
      const oldest = documents.keys().next().value;
      documents.delete(oldest);
      analyses.delete(oldest);
    }
    documents.set(uri, text);
    analyses.set(uri, analyzeDocument(uri, text));
  }

  function collectDependencies(uri, text, { excludeModule = null, limit = MAX_MODULES, includeStdlib = autoResolveStdlib } = {}) {
    const targetDir = uriDir(uri);
    const byName = new Map();
    for (const [docUri, docText] of documents.entries()) {
      if (docUri === uri || typeof docText !== 'string') continue;
      const modName = extractModuleName(docText);
      if (!modName || modName === excludeModule) continue;
      const isSibling = uriDir(docUri) === targetDir;
      const existing = byName.get(modName);
      if (!existing || (!existing.isSibling && isSibling)) {
        byName.set(modName, { uri: docUri, text: docText, isSibling });
      }
    }

    const deps = [];
    const visited = new Set();
    if (excludeModule) visited.add(excludeModule);
    const missingFromOpen = [];
    const queue = extractImportedModules(text);

    while (queue.length > 0 && deps.length < limit) {
      const modName = queue.shift();
      if (visited.has(modName)) continue;
      visited.add(modName);
      const found = byName.get(modName);
      if (found) {
        deps.push({ name: modName, uri: found.uri, text: found.text });
        for (const nextMod of extractImportedModules(found.text)) {
          if (!visited.has(nextMod)) queue.push(nextMod);
        }
      } else if (includeStdlib) {
        missingFromOpen.push(modName);
      }
    }

    if (includeStdlib && missingFromOpen.length > 0 && deps.length < limit) {
      const alreadyPresent = new Set([...byName.keys(), ...(excludeModule ? [excludeModule] : [])]);
      const stdDeps = collectStdlibDependencies(missingFromOpen, alreadyPresent);
      for (const sd of stdDeps) {
        if (deps.length >= limit) break;
        deps.push(sd);
      }
    }

    return deps;
  }

  function buildDiagnosticDocs(uri, text) {
    if (!autoResolveStdlib) return documents;
    const openModNames = new Set();
    for (const [docUri, docText] of documents.entries()) {
      if (docUri === uri) continue;
      const m = extractModuleName(docText);
      if (m) openModNames.add(m);
    }
    const selfMod = extractModuleName(text);
    if (selfMod) openModNames.add(selfMod);

    const missing = [];
    const seen = new Set();
    const queue = extractImportedModules(text);
    while (queue.length > 0) {
      const modName = queue.shift();
      if (seen.has(modName)) continue;
      seen.add(modName);
      if (openModNames.has(modName)) {
        for (const [docUri, docText] of documents.entries()) {
          if (docUri !== uri && extractModuleName(docText) === modName) {
            for (const sub of extractImportedModules(docText)) {
              if (!seen.has(sub)) queue.push(sub);
            }
            break;
          }
        }
      } else {
        missing.push(modName);
      }
    }

    if (!missing.length) return documents;
    const stdDeps = collectStdlibDependencies(missing, openModNames);
    if (!stdDeps.length) return documents;

    const merged = new Map(documents);
    for (const d of stdDeps) {
      if (!merged.has(d.uri)) merged.set(d.uri, d.text);
    }
    return merged;
  }

  function diagnoseStage4Document(uri, text, analysis) {
    const diagnostics = [];
    const seenKeys = new Set();
    const addDiag = d => {
      const key = `${d.code}:${d.range.start.line}:${d.range.start.character}:${d.message}`;
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      diagnostics.push(d);
    };

    // 1. Fast incremental Stage-4 syntax & definition check via tools/incremental/store.js
    const parsed = parseFileDefinitions(uri, text);
    for (const err of parsed.parseErrors || []) {
      const line0 = Math.max(0, (err.line || 1) - 1);
      const col0 = Math.max(0, (err.col || 1) - 1);
      if (err.code === 'Syntax' &&
          (err.message === "Unexpected top-level token 'kernel'" || err.message === "Unexpected top-level token 'incantation'") &&
          analysis.functions.some(f => f.isKernel && f.kernelKeywordToken?.line === line0)) {
        continue;
      }
      addDiag({
        range: lineSpanRange(text, line0, col0),
        severity: 1,
        code: err.code || 'Syntax',
        source: 'runelle-stage4',
        message: err.message || 'Syntax error',
      });
    }

    // 2. Explicit import / access resolution against open docs + stdlib catalog
    for (const imp of analysis.imports) {
      let modFound = false;
      let symFound = false;
      let symExported = false;
      for (const [docUri, docAnalysis] of analyses.entries()) {
        if (docUri !== uri && (docAnalysis.unitKind === 'module' || docAnalysis.unitKind === 'domain') && docAnalysis.unitName === imp.moduleName) {
          modFound = true;
          const targetFn = docAnalysis.functionsByName.get(imp.symbolName);
          if (targetFn) {
            symFound = true;
            symExported = Boolean(targetFn.exported);
          }
          break;
        }
      }
      if (!modFound && autoResolveStdlib) {
        const stdMod = stdlibCatalog.get(imp.moduleName);
        if (stdMod) {
          modFound = true;
          if (stdMod.exports.has(imp.symbolName)) {
            symFound = true;
            symExported = true;
          } else if (stdMod.internals.has(imp.symbolName)) {
            symFound = true;
            symExported = false;
          }
        }
      }
      if (!modFound) {
        addDiag({
          range: { start: { line: imp.moduleToken.line, character: imp.moduleToken.character }, end: { line: imp.moduleToken.line, character: imp.moduleToken.endCharacter } },
          severity: 1,
          code: 'MissingModule',
          source: 'runelle-stage4',
          message: `Cannot resolve module '${imp.moduleName}'`,
        });
      } else if (!symFound) {
        addDiag({
          range: { start: { line: imp.symbolToken.line, character: imp.symbolToken.character }, end: { line: imp.symbolToken.line, character: imp.symbolToken.endCharacter } },
          severity: 1,
          code: 'MissingExport',
          source: 'runelle-stage4',
          message: `Module '${imp.moduleName}' has no symbol '${imp.symbolName}'`,
        });
      } else if (!symExported) {
        addDiag({
          range: { start: { line: imp.symbolToken.line, character: imp.symbolToken.character }, end: { line: imp.symbolToken.line, character: imp.symbolToken.endCharacter } },
          severity: 1,
          code: 'PrivateExport',
          source: 'runelle-stage4',
          message: `Symbol '${imp.moduleName}.${imp.symbolName}' is not exported`,
        });
      }
    }

    // 3. Live transitive capability & fault verification via tools/verify/effect-check.js
    const sourceEntries = [{ file: uri, source: text }];
    const addedFiles = new Set([uri]);
    for (const [docUri, docText] of documents.entries()) {
      if (addedFiles.has(docUri)) continue;
      const docA = analyses.get(docUri);
      if (docA?.isStage4 || docA?.imports.some(im => im.moduleName === analysis.unitName)) {
        sourceEntries.push({ file: docUri, source: docText });
        addedFiles.add(docUri);
      }
    }
    if (autoResolveStdlib) {
      const neededStdMods = new Set();
      for (const imp of analysis.imports) {
        if (stdlibCatalog.get(imp.moduleName)?.tier === 'stage4') neededStdMods.add(imp.moduleName);
      }
      const expIdx = getStage4ExportIndex();
      for (const tok of analysis.codeTokens) {
        if (tok.kind === 'ident' && expIdx?.has(tok.word)) {
          neededStdMods.add(expIdx.get(tok.word));
        }
      }
      if (neededStdMods.size > 0) {
        const stdDeps = collectStdlibDependencies([...neededStdMods], new Set());
        for (const sd of stdDeps) {
          if (sd.tier === 'stage4' && !addedFiles.has(sd.uri)) {
            sourceEntries.push({ file: sd.uri, source: sd.text });
            addedFiles.add(sd.uri);
          }
        }
      }
    }

    try {
      const report = effectCheck.analyzeSources(sourceEntries);
      const effMap = new Map();
      for (const fnRep of report.functions || []) {
        if (fnRep.file === uri) {
          effMap.set(fnRep.name, {
            pure: fnRep.pure,
            declaredCapabilities: fnRep.declaredCapabilities,
            inferredCapabilities: fnRep.inferredCapabilities,
            declaredFaults: fnRep.declaredFaults,
            inferredFaults: fnRep.inferredFaults,
            calls: fnRep.calls,
          });
        }
      }
      analysis.effectInfo = effMap;

      if (enableEffectDiagnostics) {
        for (const pe of report.parseErrors || []) {
          if (pe.file !== uri) continue;
          const line0 = Math.max(0, (pe.line || 1) - 1);
          const col0 = Math.max(0, (pe.col || 1) - 1);
          if ((/kernel|incantation/.test(pe.message || '')) &&
              analysis.functions.some(f => f.isKernel && f.kernelKeywordToken?.line === line0)) {
            continue;
          }
          addDiag({
            range: lineSpanRange(text, line0, col0),
            severity: 1,
            code: 'Syntax',
            source: 'runelle-effect',
            message: pe.message || 'Effect analysis parse error',
          });
        }
        for (const v of report.violations || []) {
          if (v.file !== uri) continue;
          const line0 = Math.max(0, (v.line || 1) - 1);
          const col0 = Math.max(0, (v.col || 1) - 1);
          const code = v.kind === 'pure_violation'
            ? 'PureViolation'
            : v.kind === 'undeclared_fault'
              ? 'UndeclaredFault'
              : 'UndeclaredCapability';
          const range = lineSpanRange(text, line0, col0, v.function);
          const diag = {
            range,
            severity: 1,
            code,
            source: 'runelle-effect',
            message: v.message,
            data: {
              kind: v.kind,
              functionName: v.function,
              missingCapability: v.missingCapability || null,
              missingFault: v.missingFault || null,
              declared: v.declared || [],
              inferred: v.inferred || [],
              declLine: line0,
              leafLine: v.leafLine ? Math.max(0, v.leafLine - 1) : null,
              callChainText: v.callChainText || null,
            },
          };
          if (v.leafFile === uri && v.leafLine && v.leafLine !== v.line) {
            const leafLine0 = Math.max(0, v.leafLine - 1);
            diag.relatedInformation = [{
              location: {
                uri,
                range: lineSpanRange(text, leafLine0, 0, v.symbol),
              },
              message: `Triggered by ${v.symbol || v.callChainText || 'call'}`,
            }];
          }
          addDiag(diag);
        }
      }
    } catch {
      // Never crash LSP diagnostics on malformed in-progress edits
    }

    return diagnostics;
  }

  function diagnoseStage6Document(uri, text, analysis) {
    const diagnostics = [];
    const seenKeys = new Set();
    const addDiag = d => {
      const key = `${d.code}:${d.range.start.line}:${d.range.start.character}:${d.message}`;
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      diagnostics.push(d);
    };

    const tokRange = tok => ({
      start: { line: tok.line, character: tok.character },
      end: { line: tok.endLine ?? tok.line, character: tok.endCharacter },
    });

    // 1. Lexical diagnostics: unterminated strings, block comments, char literals
    for (const tok of analysis.tokens) {
      if (tok.kind === 'string' && tok.closed === false) {
        addDiag({
          range: tokRange(tok),
          severity: 1,
          code: 'StringEnd',
          source: 'runelle-stage6',
          message: 'Unterminated string literal',
        });
      } else if (tok.kind === 'comment' && tok.isBlock && tok.closed === false) {
        addDiag({
          range: tokRange(tok),
          severity: 1,
          code: 'Syntax',
          source: 'runelle-stage6',
          message: 'Unterminated block comment',
        });
      } else if (tok.kind === 'number' && tok.isChar && tok.closed === false) {
        addDiag({
          range: tokRange(tok),
          severity: 1,
          code: 'Syntax',
          source: 'runelle-stage6',
          message: 'Unterminated character literal',
        });
      }
    }

    // 2. Balanced delimiter check (`{}`, `()`, `[]`) across code tokens
    const codeTokens = analysis.codeTokens;
    const delimStack = [];
    const openToClose = { '{': '}', '(': ')', '[': ']' };
    const closeToOpen = { '}': '{', ')': '(', ']': '[' };
    for (let i = 0; i < codeTokens.length; i++) {
      const tok = codeTokens[i];
      const w = tok.word;
      if (openToClose[w]) {
        delimStack.push(tok);
      } else if (closeToOpen[w]) {
        const expectedOpen = closeToOpen[w];
        if (!delimStack.length) {
          addDiag({
            range: tokRange(tok),
            severity: 1,
            code: 'Syntax',
            source: 'runelle-stage6',
            message: `Unexpected closing '${w}' without matching '${expectedOpen}'`,
          });
        } else if (delimStack[delimStack.length - 1].word !== expectedOpen) {
          const top = delimStack[delimStack.length - 1];
          addDiag({
            range: tokRange(tok),
            severity: 1,
            code: 'Syntax',
            source: 'runelle-stage6',
            message: `Mismatched closing '${w}': expected '${openToClose[top.word]}' to close '${top.word}' at line ${top.line + 1}`,
          });
          // Pop matching opener if present further down stack to reduce cascading noise
          for (let s = delimStack.length - 1; s >= 0; s--) {
            if (delimStack[s].word === expectedOpen) {
              delimStack.splice(s);
              break;
            }
          }
        } else {
          delimStack.pop();
        }
      }
    }
    for (const unclosed of delimStack) {
      addDiag({
        range: tokRange(unclosed),
        severity: 1,
        code: 'Syntax',
        source: 'runelle-stage6',
        message: `Unclosed '${unclosed.word}': expected matching '${openToClose[unclosed.word]}'`,
      });
    }

    // 3. Stage-6 structural checks: fn/art param lists, tether/anchor, provide/channel, and local enum match exhaustiveness
    const S6_TOP_START = new Set([
      'program', 'spell', 'system', 'module', 'domain',
      'import', 'access', 'export', 'pub', 'grant', 'manifest',
      'extern', 'fn', 'art', 'struct', 'form', 'enum', 'element', 'aspect',
      'service', 'foundation', 'trait', 'impl', 'const', 'rune',
      'kernel', 'incantation', 'collection', 'weave', 'return',
    ]);
    let braceDepth = 0;
    let parenDepth = 0;
    let bracketDepth = 0;
    let expectTopDecl = true;
    for (let i = 0; i < codeTokens.length; i++) {
      const tok = codeTokens[i];
      const w = tok.word;
      const prev = codeTokens[i - 1];
      const next = codeTokens[i + 1];

      if (braceDepth === 0 && parenDepth === 0 && bracketDepth === 0) {
        if ((w === 'fn' || w === 'art') && next?.kind === 'ident') {
          let p = i + 2;
          if (codeTokens[p]?.word === '<') {
            let ad = 0;
            while (p < codeTokens.length) {
              if (codeTokens[p].word === '<') ad++;
              else if (codeTokens[p].word === '>') { ad--; if (ad === 0) { p++; break; } }
              p++;
            }
          }
          if (codeTokens[p]?.word !== '(') {
            addDiag({
              range: tokRange(codeTokens[p] || next),
              severity: 1,
              code: 'Syntax',
              source: 'runelle-stage6',
              message: `Expected '(' parameter list after '${w} ${next.word}'`,
            });
          } else {
            // Check that `(` closes before `{` or `->` at depth 1 (unless inside `fn(...) -> R` param type)
            let d = 0;
            let k = p;
            let closedOnValid = false;
            while (k < codeTokens.length) {
              const kw = codeTokens[k].word;
              if (kw === '(') d++;
              else if (kw === ')') {
                d--;
                if (d === 0) { closedOnValid = true; break; }
              } else if (d === 1 && kw === '{') {
                addDiag({
                  range: tokRange(codeTokens[k]),
                  severity: 1,
                  code: 'Syntax',
                  source: 'runelle-stage6',
                  message: `Missing ')' before '{' in parameter list of '${next.word}'`,
                });
                break;
              }
              k++;
            }
            if (!closedOnValid && k >= codeTokens.length) {
              addDiag({
                range: tokRange(codeTokens[p]),
                severity: 1,
                code: 'Syntax',
                source: 'runelle-stage6',
                message: `Unterminated parameter list for '${next.word}'`,
              });
            }
          }
        }
        if (expectTopDecl && i === 0 && tok.kind === 'ident' && !S6_TOP_START.has(w)) {
          addDiag({
            range: tokRange(tok),
            severity: 1,
            code: 'Syntax',
            source: 'runelle-stage6',
            message: `Unexpected top-level token '${w}'`,
          });
        }
        expectTopDecl = false;
      }

      // Inside function/method bodies: check tether/anchor, provide/channel, and local enum match exhaustiveness
      if (braceDepth > 0 && prev?.word !== '.' && prev?.word !== '::' && next?.word !== ':') {
        if ((w === 'tether' || w === 'anchor') && next && next.word !== '(') {
          let k = i + 1;
          let foundAs = false;
          let foundBrace = false;
          while (k < codeTokens.length && codeTokens[k].line === tok.line) {
            if (codeTokens[k].word === 'as') foundAs = true;
            if (codeTokens[k].word === '{') { foundBrace = true; break; }
            k++;
          }
          if (!foundAs) {
            addDiag({
              range: tokRange(tok),
              severity: 1,
              code: 'Syntax',
              source: 'runelle-stage6',
              message: `Expected 'as <ptr>, <len> { ... }' in '${w}' statement`,
            });
          } else if (!foundBrace && codeTokens[k]?.word !== '{') {
            addDiag({
              range: tokRange(tok),
              severity: 1,
              code: 'Syntax',
              source: 'runelle-stage6',
              message: `Expected '{ ... }' body for '${w}' block`,
            });
          }
        }

        if ((w === 'provide' || w === 'channel') && next?.kind === 'ident' && codeTokens[i + 2]?.word === '{') {
          const svcName = next.word;
          const svc = analysis.servicesByName?.get(svcName);
          if (svc) {
            let k = i + 3;
            let md = 1;
            while (k < codeTokens.length && md > 0) {
              if (codeTokens[k].word === '{') md++;
              else if (codeTokens[k].word === '}') { md--; if (md === 0) break; }
              else if (md === 1 && codeTokens[k].kind === 'ident' && codeTokens[k + 1]?.word === ':') {
                const opName = codeTokens[k].word;
                if (!svc.methodsByName?.has(opName)) {
                  addDiag({
                    range: tokRange(codeTokens[k]),
                    severity: 1,
                    code: 'UnknownServiceOp',
                    source: 'runelle-stage6',
                    message: `Service '${svcName}' has no operation '${opName}'`,
                  });
                }
              }
              k++;
            }
          }
        }

        if (w === 'match' && next?.kind === 'ident' && codeTokens[i + 2]?.word === '{') {
          const subjName = next.word;
          const scope = analysis.functions.find(f => i >= f.bodyStartIdx && i <= f.bodyEndIdx) ||
            analysis.impls.flatMap(im => im.methods || []).find(m => i >= m.bodyStartIdx && i <= m.bodyEndIdx);
          const subjType = scope?.paramsByName?.get(subjName)?.type || scope?.bindingsByName?.get(subjName)?.type || null;
          const en = subjType ? analysis.enumsByName.get(subjType) : null;
          if (en && en.variants.length > 0) {
            const matched = new Set();
            let hasWildcard = false;
            let k = i + 3;
            let md = 1;
            let atArmStart = true;
            while (k < codeTokens.length && md > 0) {
              const kw = codeTokens[k].word;
              if (kw === '{') { md++; atArmStart = false; }
              else if (kw === '}') { md--; if (md === 0) break; }
              else if (md === 1) {
                if (atArmStart) {
                  if (kw === '_') {
                    hasWildcard = true;
                    atArmStart = false;
                  } else if (codeTokens[k].kind === 'ident') {
                    if (kw === en.name && codeTokens[k + 1]?.word === '::' && codeTokens[k + 2]?.kind === 'ident') {
                      matched.add(codeTokens[k + 2].word);
                      k += 2;
                      atArmStart = false;
                    } else if (en.variantsByName.has(kw)) {
                      matched.add(kw);
                      atArmStart = false;
                    }
                  }
                } else if (kw === ',') {
                  // Only reset atArmStart when not nested inside parens/brackets
                  let pd = 0;
                  let back = k - 1;
                  while (back > i + 2 && codeTokens[back].word !== '=>' && codeTokens[back].word !== '->') {
                    if (codeTokens[back].word === ')') pd++;
                    else if (codeTokens[back].word === '(') pd--;
                    back--;
                  }
                  if (pd === 0 && (codeTokens[back]?.word === '=>' || codeTokens[back]?.word === '->')) {
                    atArmStart = true;
                  }
                }
              }
              k++;
            }
            if (!hasWildcard) {
              const missing = en.variants.map(v => v.name).filter(v => !matched.has(v));
              if (missing.length > 0) {
                addDiag({
                  range: tokRange(tok),
                  severity: 1,
                  code: 'NonExhaustiveMatch',
                  source: 'runelle-stage6',
                  message: `Non-exhaustive match on '${en.name}': missing variant(s) ${missing.map(v => `'${v}'`).join(', ')}`,
                });
              }
            }
          }
        }
      }

      if (w === '{') braceDepth++;
      else if (w === '}') braceDepth = Math.max(0, braceDepth - 1);
      else if (w === '(') parenDepth++;
      else if (w === ')') parenDepth = Math.max(0, parenDepth - 1);
      else if (w === '[') bracketDepth++;
      else if (w === ']') bracketDepth = Math.max(0, bracketDepth - 1);
    }

    // 4. Explicit `import mod.sym` / `access mod.sym` checks against open docs + stdlib catalog
    for (const imp of analysis.imports) {
      let modFound = false;
      let symFound = false;
      let symExported = false;
      for (const [docUri, docAnalysis] of analyses.entries()) {
        if (docUri !== uri && (docAnalysis.unitKind === 'module' || docAnalysis.unitKind === 'domain') && docAnalysis.unitName === imp.moduleName) {
          modFound = true;
          const targetFn = docAnalysis.functionsByName.get(imp.symbolName);
          if (targetFn) {
            symFound = true;
            symExported = Boolean(targetFn.exported);
          }
          break;
        }
      }
      if (!modFound && autoResolveStdlib) {
        const stdMod = stdlibCatalog.get(imp.moduleName);
        if (stdMod) {
          modFound = true;
          if (stdMod.exports.has(imp.symbolName)) {
            symFound = true;
            symExported = true;
          } else if (stdMod.internals.has(imp.symbolName)) {
            symFound = true;
            symExported = false;
          }
        }
      }
      if (!modFound) {
        addDiag({
          range: tokRange(imp.moduleToken),
          severity: 1,
          code: 'MissingModule',
          source: 'runelle-stage6',
          message: `Cannot resolve module '${imp.moduleName}'`,
        });
      } else if (!symFound) {
        addDiag({
          range: tokRange(imp.symbolToken),
          severity: 1,
          code: 'MissingExport',
          source: 'runelle-stage6',
          message: `Module '${imp.moduleName}' has no symbol '${imp.symbolName}'`,
        });
      } else if (!symExported) {
        addDiag({
          range: tokRange(imp.symbolToken),
          severity: 1,
          code: 'PrivateExport',
          source: 'runelle-stage6',
          message: `Symbol '${imp.moduleName}.${imp.symbolName}' is not exported`,
        });
      }
    }

    // 5. Stage-6 transitive capability & fault analysis for `r6_*` / intrinsics + `//@pure`/`//@needs`/`//@fails`
    const allFns = [
      ...analysis.functions,
      ...analysis.impls.flatMap(im => im.methods || []),
    ];
    const directInfo = new Map();
    for (const fn of allFns) {
      const caps = new Set();
      const faults = new Set();
      const calls = new Set();
      const capOrigins = new Map();
      const faultOrigins = new Map();
      const recordCap = (cap, sym, line) => {
        caps.add(cap);
        if (!capOrigins.has(cap)) capOrigins.set(cap, { sym, line });
      };
      const recordFault = (fault, sym, line) => {
        faults.add(fault);
        if (!faultOrigins.has(fault)) faultOrigins.set(fault, { sym, line });
      };
      for (let k = fn.bodyStartIdx; k <= fn.bodyEndIdx && k < codeTokens.length; k++) {
        const t = codeTokens[k];
        const w = t.word;
        const nxt = codeTokens[k + 1];
        if (t.kind === 'ident' && (nxt?.word === '(' || nxt?.word === '<')) {
          if (w.startsWith('r6_') || analysis.externsByName?.has(w)) {
            const eff = effectCheck.classifyExternSymbol(w, null);
            if (eff?.known) {
              for (const c of eff.caps || []) recordCap(c, w, t.line);
              for (const fl of eff.faults || []) recordFault(fl, w, t.line);
            }
          } else if (w === 'write_byte') {
            recordCap('io', w, t.line);
            recordFault('io', w, t.line);
          } else if (w === 'geis' || w === 'ward') {
            recordFault('geis', w, t.line);
          } else if (w.startsWith('ptr_')) {
            recordFault('bounds', w, t.line);
          } else if (analysis.functionsByName.has(w)) {
            calls.add(w);
          }
        } else if (t.kind === 'operator') {
          if (w === '/' || w === '%') recordFault('div0', w, t.line);
          else if (w === '+' || w === '-' || w === '*') recordFault('overflow', w, t.line);
        }
      }
      let pure = false;
      let declaredCapabilities = null;
      let declaredFaults = null;
      for (const pr of fn.pragmas || []) {
        if (pr.name === 'pure' || pr.name === 'still') pure = true;
        else if (pr.name === 'needs' || pr.name === 'invokes') {
          declaredCapabilities = [...(declaredCapabilities || []), ...pr.args];
        } else if (pr.name === 'fails' || pr.name === 'faults') {
          declaredFaults = [...(declaredFaults || []), ...pr.args];
        }
      }
      directInfo.set(fn.name, { fn, pure, declaredCapabilities, declaredFaults, caps, faults, calls, capOrigins, faultOrigins });
    }

    // Fixed-point transitive closure over local calls
    let changed = true;
    let iter = 0;
    while (changed && iter < 32) {
      changed = false;
      iter++;
      for (const info of directInfo.values()) {
        for (const calleeName of info.calls) {
          const callee = directInfo.get(calleeName);
          if (!callee) continue;
          for (const c of callee.caps) {
            if (!info.caps.has(c)) {
              info.caps.add(c);
              if (!info.capOrigins.has(c)) info.capOrigins.set(c, callee.capOrigins.get(c) || { sym: calleeName, line: info.fn.token.line });
              changed = true;
            }
          }
          for (const fl of callee.faults) {
            if (!info.faults.has(fl)) {
              info.faults.add(fl);
              if (!info.faultOrigins.has(fl)) info.faultOrigins.set(fl, callee.faultOrigins.get(fl) || { sym: calleeName, line: info.fn.token.line });
              changed = true;
            }
          }
        }
      }
    }

    const effMap = new Map();
    for (const [name, info] of directInfo.entries()) {
      const inferredCaps = [...info.caps].sort();
      const inferredFaults = [...info.faults].sort();
      effMap.set(name, {
        pure: info.pure,
        declaredCapabilities: info.declaredCapabilities,
        inferredCapabilities: inferredCaps,
        declaredFaults: info.declaredFaults,
        inferredFaults,
        calls: [...info.calls],
      });

      if (!enableEffectDiagnostics) continue;
      const declLine = (info.fn.kernelKeywordToken || info.fn.keywordToken || info.fn.token).line;
      const declRange = tokRange(info.fn.token);

      if (info.pure) {
        for (const cap of inferredCaps) {
          const orig = info.capOrigins.get(cap);
          const diag = {
            range: declRange,
            severity: 1,
            code: 'PureViolation',
            source: 'runelle-effect',
            message: `Function '${name}' is declared //@pure but invokes capability '${cap}' via '${orig?.sym || cap}'`,
            data: {
              kind: 'pure_violation',
              functionName: name,
              missingCapability: cap,
              missingFault: null,
              declared: [],
              inferred: inferredCaps,
              declLine,
              leafLine: orig ? orig.line : null,
              callChainText: orig?.sym || null,
            },
          };
          if (orig && orig.line !== declLine) {
            diag.relatedInformation = [{
              location: { uri, range: lineSpanRange(text, orig.line, 0, orig.sym) },
              message: `Triggered by ${orig.sym}`,
            }];
          }
          addDiag(diag);
        }
      } else if (info.declaredCapabilities !== null) {
        const allowed = new Set(info.declaredCapabilities);
        for (const cap of inferredCaps) {
          if (!allowed.has(cap)) {
            const orig = info.capOrigins.get(cap);
            const diag = {
              range: declRange,
              severity: 1,
              code: 'UndeclaredCapability',
              source: 'runelle-effect',
              message: `Function '${name}' invokes undeclared capability '${cap}' via '${orig?.sym || cap}'`,
              data: {
                kind: 'undeclared_capability',
                functionName: name,
                missingCapability: cap,
                missingFault: null,
                declared: info.declaredCapabilities,
                inferred: inferredCaps,
                declLine,
                leafLine: orig ? orig.line : null,
                callChainText: orig?.sym || null,
              },
            };
            if (orig && orig.line !== declLine) {
              diag.relatedInformation = [{
                location: { uri, range: lineSpanRange(text, orig.line, 0, orig.sym) },
                message: `Triggered by ${orig.sym}`,
              }];
            }
            addDiag(diag);
          }
        }
      }

      if (info.declaredFaults !== null) {
        const allowedF = new Set(info.declaredFaults);
        for (const fl of inferredFaults) {
          if (!allowedF.has(fl)) {
            const orig = info.faultOrigins.get(fl);
            addDiag({
              range: declRange,
              severity: 1,
              code: 'UndeclaredFault',
              source: 'runelle-effect',
              message: `Function '${name}' may trigger undeclared fault '${fl}'`,
              data: {
                kind: 'undeclared_fault',
                functionName: name,
                missingCapability: null,
                missingFault: fl,
                declared: info.declaredFaults,
                inferred: inferredFaults,
                declLine,
                leafLine: orig ? orig.line : null,
                callChainText: orig?.sym || null,
              },
            });
          }
        }
      }
    }
    analysis.effectInfo = effMap;

    return diagnostics;
  }

  function publishDiagnostics(uri, text) {
    let diagnostics = [];
    if (text !== null) {
      const analysis = getAnalysis(uri);
      if (analysis?.isStage6) {
        diagnostics = diagnoseStage6Document(uri, text, analysis);
      } else if (analysis?.isStage4) {
        diagnostics = diagnoseStage4Document(uri, text, analysis);
      } else {
        diagnostics = diagnoseDocument(uri, text, buildDiagnosticDocs(uri, text), delimiterHints);
      }
    }
    const bounded = fitNotificationPayload('textDocument/publishDiagnostics', { uri, diagnostics });
    send(bounded);
  }

  function republishDependents(changedUri, affectedModules) {
    if (!affectedModules.size) return;
    const dirty = new Set(affectedModules);
    let grew = true;
    while (grew) {
      grew = false;
      for (const [docUri, docText] of documents.entries()) {
        if (docUri === changedUri) continue;
        const docMod = extractModuleName(docText);
        if (!docMod || dirty.has(docMod)) continue;
        if (extractImportedModules(docText).some(m => dirty.has(m))) {
          dirty.add(docMod);
          grew = true;
        }
      }
    }
    for (const [docUri, docText] of documents.entries()) {
      if (docUri === changedUri) continue;
      if (extractImportedModules(docText).some(m => dirty.has(m))) {
        publishDiagnostics(docUri, docText);
      }
    }
  }

  function checkedDefinition(uri, position) {
    const text = documents.get(uri);
    if (!text || text.length > 8192) return null;
    const name = extractModuleName(text);
    const deps = name
      ? collectDependencies(uri, text, { excludeModule: name, limit: MAX_MODULES - 1 })
      : collectDependencies(uri, text, { limit: MAX_MODULES });
    return definition(uri, text, position, deps, repeatDefinitions);
  }

  function handleMessage(msg) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      if (msg && Object.hasOwn(msg, 'id')) {
        replyError(msg.id, -32600, 'Invalid Request');
      }
      return;
    }

    const isRequest = Object.hasOwn(msg, 'id');
    const { id, method, params } = msg;

    if (method === 'exit') {
      onExit?.(shutdownRequested ? 0 : 1);
      return;
    }

    if (shutdownRequested) {
      if (isRequest) replyError(id, -32600, 'Server is shutting down');
      return;
    }

    if (method === 'initialize') {
      if (initialized) {
        if (isRequest) replyError(id, -32600, 'Server already initialized');
        return;
      }
      initialized = true;
      const opts = params?.initializationOptions || {};
      if (typeof opts.delimiterHints === 'boolean') delimiterHints = opts.delimiterHints;
      if (typeof opts.repeatDefinitions === 'boolean') repeatDefinitions = opts.repeatDefinitions;
      if (typeof opts.autoResolveStdlib === 'boolean') autoResolveStdlib = opts.autoResolveStdlib;
      if (typeof opts.enableEffectDiagnostics === 'boolean') enableEffectDiagnostics = opts.enableEffectDiagnostics;

      reply(id, {
        capabilities: {
          textDocumentSync: {
            openClose: true,
            change: 1,
            save: { includeText: false },
          },
          hoverProvider: true,
          completionProvider: {
            triggerCharacters: ['.', ':'],
            resolveProvider: false,
          },
          definitionProvider: true,
          referencesProvider: true,
          documentSymbolProvider: true,
          workspaceSymbolProvider: true,
          renameProvider: {
            prepareProvider: true,
          },
          documentFormattingProvider: true,
          semanticTokensProvider: {
            legend: SEMANTIC_LEGEND,
            full: true,
          },
          codeActionProvider: {
            codeActionKinds: ['quickfix', 'refactor.rewrite'],
          },
        },
        serverInfo: {
          name: SERVER_NAME,
          version: SERVER_VERSION,
        },
      });
      return;
    }

    if (!initialized) {
      if (isRequest) replyError(id, -32002, 'ServerNotInitialized');
      return;
    }

    switch (method) {
      case 'initialized':
      case '$/cancelRequest':
      case '$/setTrace':
        return;

      case 'workspace/didChangeConfiguration': {
        const cfg = params?.settings?.runelle?.lsp;
        if (cfg && typeof cfg === 'object') {
          if (typeof cfg.delimiterHints === 'boolean') delimiterHints = cfg.delimiterHints;
          if (typeof cfg.repeatDefinitions === 'boolean') repeatDefinitions = cfg.repeatDefinitions;
          if (typeof cfg.autoResolveStdlib === 'boolean') autoResolveStdlib = cfg.autoResolveStdlib;
          if (typeof cfg.enableEffectDiagnostics === 'boolean') enableEffectDiagnostics = cfg.enableEffectDiagnostics;
          for (const [docUri, docText] of documents.entries()) {
            publishDiagnostics(docUri, docText);
          }
        }
        return;
      }

      case 'shutdown':
        shutdownRequested = true;
        reply(id, null);
        return;

      case 'textDocument/didOpen': {
        const doc = params?.textDocument;
        if (typeof doc?.uri !== 'string' || typeof doc.text !== 'string') return;
        const prevMod = extractModuleName(documents.get(doc.uri));
        setDocument(doc.uri, doc.text);
        publishDiagnostics(doc.uri, doc.text);
        const affected = new Set();
        if (prevMod) affected.add(prevMod);
        const nextMod = extractModuleName(doc.text);
        if (nextMod) affected.add(nextMod);
        republishDependents(doc.uri, affected);
        return;
      }

      case 'textDocument/didChange': {
        const uri = params?.textDocument?.uri;
        const changes = params?.contentChanges;
        if (typeof uri !== 'string' || !Array.isArray(changes) || !changes.length) return;
        const prevText = documents.get(uri);
        const prevMod = extractModuleName(prevText);
        const nextText = applyContentChanges(prevText, changes);
        setDocument(uri, nextText);
        publishDiagnostics(uri, nextText);
        const affected = new Set();
        if (prevMod) affected.add(prevMod);
        const nextMod = extractModuleName(nextText);
        if (nextMod) affected.add(nextMod);
        republishDependents(uri, affected);
        return;
      }

      case 'textDocument/didSave': {
        const uri = params?.textDocument?.uri;
        if (typeof uri !== 'string') return;
        if (typeof params?.text === 'string') {
          setDocument(uri, params.text);
        }
        if (documents.has(uri)) {
          publishDiagnostics(uri, documents.get(uri));
        }
        return;
      }

      case 'textDocument/didClose': {
        const uri = params?.textDocument?.uri;
        if (typeof uri !== 'string') return;
        const prevMod = extractModuleName(documents.get(uri));
        documents.delete(uri);
        analyses.delete(uri);
        publishDiagnostics(uri, null);
        if (prevMod) republishDependents(uri, new Set([prevMod]));
        return;
      }

      case 'textDocument/definition': {
        if (!isRequest) return;
        const uri = params?.textDocument?.uri;
        const analysis = getAnalysis(uri);
        if (!analysis) return reply(id, null);
        const loc = resolveEnhancedDefinition(
          uri, analysis, params?.position, analyses, stdlibCatalog, checkedDefinition,
        );
        return reply(id, loc);
      }

      case 'textDocument/hover': {
        if (!isRequest) return;
        const uri = params?.textDocument?.uri;
        const analysis = getAnalysis(uri);
        if (!analysis) return reply(id, null);
        return reply(id, provideHover(analysis, params?.position, analyses, stdlibCatalog));
      }

      case 'textDocument/completion': {
        if (!isRequest) return;
        const uri = params?.textDocument?.uri;
        const analysis = getAnalysis(uri);
        if (!analysis) return reply(id, { isIncomplete: false, items: [] });
        return reply(id, provideCompletion(analysis, params?.position, analyses, stdlibCatalog));
      }

      case 'textDocument/documentSymbol': {
        if (!isRequest) return;
        const uri = params?.textDocument?.uri;
        const analysis = getAnalysis(uri);
        if (!analysis) return reply(id, []);
        return reply(id, provideDocumentSymbols(analysis));
      }

      case 'workspace/symbol': {
        if (!isRequest) return;
        return reply(id, provideWorkspaceSymbols(params?.query ?? '', analyses, stdlibCatalog));
      }

      case 'textDocument/references': {
        if (!isRequest) return;
        const uri = params?.textDocument?.uri;
        const analysis = getAnalysis(uri);
        if (!analysis) return reply(id, []);
        const includeDeclaration = params?.context?.includeDeclaration !== false;
        return reply(
          id,
          provideReferences(uri, analysis, params?.position, includeDeclaration, analyses, stdlibCatalog),
        );
      }

      case 'textDocument/prepareRename': {
        if (!isRequest) return;
        const uri = params?.textDocument?.uri;
        const analysis = getAnalysis(uri);
        if (!analysis) return replyError(id, -32602, 'Document not open');
        try {
          return reply(id, providePrepareRename(uri, analysis, params?.position, analyses, stdlibCatalog));
        } catch (err) {
          if (err instanceof LspResponseError) return replyError(id, err.code, err.message);
          throw err;
        }
      }

      case 'textDocument/rename': {
        if (!isRequest) return;
        const uri = params?.textDocument?.uri;
        const analysis = getAnalysis(uri);
        if (!analysis) return replyError(id, -32602, 'Document not open');
        try {
          return reply(id, provideRename(uri, analysis, params?.position, params?.newName, analyses, stdlibCatalog));
        } catch (err) {
          if (err instanceof LspResponseError) return replyError(id, err.code, err.message);
          throw err;
        }
      }

      case 'textDocument/formatting': {
        if (!isRequest) return;
        const uri = params?.textDocument?.uri;
        const text = documents.get(uri);
        if (typeof text !== 'string') return reply(id, []);
        return reply(id, provideFormatting(uri, text, collectDependencies, documents));
      }

      case 'textDocument/semanticTokens/full': {
        if (!isRequest) return;
        const uri = params?.textDocument?.uri;
        const analysis = getAnalysis(uri);
        if (!analysis) return reply(id, { data: [] });
        return reply(id, provideSemanticTokensFull(analysis));
      }

      case 'textDocument/codeAction': {
        if (!isRequest) return;
        const uri = params?.textDocument?.uri;
        const analysis = getAnalysis(uri);
        if (!analysis) return reply(id, []);
        return reply(id, provideCodeActions(uri, analysis, params?.range, params?.context, analyses));
      }

      default:
        if (isRequest) replyError(id, -32601, 'Method not found: ' + method);
    }
  }

  return {
    handleMessage,
    getState: () => ({
      initialized,
      shutdownRequested,
      openDocuments: documents.size,
      stdlibModules: stdlibCatalog.size,
    }),
  };
}

function startProductionStdioServer(stdin = process.stdin, stdout = process.stdout, { onExit } = {}) {
  const safeWrite = payload => {
    try {
      stdout.write(encodeMessage(payload));
    } catch {
      const fallback = {
        jsonrpc: '2.0',
        id: Object.hasOwn(payload ?? {}, 'id') ? payload.id : null,
        error: { code: -32603, message: 'Response exceeded protocol frame limit' },
      };
      stdout.write(encodeMessage(fallback));
    }
  };

  const server = createProductionLspServer({
    send: safeWrite,
    onExit(code) {
      if (onExit) {
        onExit(code);
        return;
      }
      stdin.pause();
      if (typeof stdout.end === 'function') {
        stdout.end(() => process.exit(code));
      } else {
        process.exit(code);
      }
    },
  });

  const parser = createMessageParser(
    msg => {
      try {
        server.handleMessage(msg);
      } catch {
        safeWrite({
          jsonrpc: '2.0',
          id: Object.hasOwn(msg ?? {}, 'id') ? msg.id : null,
          error: { code: -32603, message: 'Internal server error' },
        });
      }
    },
    err => {
      safeWrite({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: ' + err.message },
      });
    },
  );

  stdin.on('data', chunk => parser.feed(chunk));
  return server;
}

if (require.main === module) {
  startProductionStdioServer(process.stdin, process.stdout);
}

module.exports = {
  SERVER_NAME,
  SERVER_VERSION,
  SEMANTIC_LEGEND,
  createProductionLspServer,
  startProductionStdioServer,
};
