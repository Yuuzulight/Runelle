'use strict';

const path = require('node:path');
const { makeRange, posCompare } = require('./analyzer');

const SymbolKind = Object.freeze({
  File: 1,
  Module: 2,
  Namespace: 3,
  Method: 6,
  Field: 8,
  Enum: 10,
  Interface: 11,
  Function: 12,
  Variable: 13,
  Constant: 14,
  Array: 18,
  EnumMember: 22,
  Struct: 23,
  Event: 24,
  Operator: 25,
});

function ensureContained(range, selectionRange) {
  const start = posCompare(selectionRange.start, range.start) < 0 ? selectionRange.start : range.start;
  const end = posCompare(selectionRange.end, range.end) > 0 ? selectionRange.end : range.end;
  return { range: { start, end }, selectionRange };
}

function docSymbol({ name, detail, kind, range, selectionRange, children }) {
  const fixed = ensureContained(range, selectionRange || range);
  return {
    name,
    ...(detail ? { detail } : {}),
    kind,
    range: fixed.range,
    selectionRange: fixed.selectionRange,
    ...(children && children.length > 0 ? { children } : {}),
  };
}

function wholeDocumentRange(text) {
  const lines = text.split(/\r?\n/);
  const lastLine = Math.max(0, lines.length - 1);
  return makeRange(0, 0, lastLine, (lines[lastLine] || '').length);
}

function fallbackUnitName(uri, unitKind) {
  if (typeof uri === 'string') {
    const base = path.basename(uri.replace(/^file:\/\//, ''), '.runelle');
    if (base) return base;
  }
  return unitKind;
}

function provideDocumentSymbols(analysis) {
  if (!analysis || !analysis.codeTokens.length) return [];

  const children = [];

  for (const c of analysis.constants) {
    children.push(docSymbol({
      name: c.name,
      detail: `${c.keyword}: ${c.type} = ${c.valueText}`,
      kind: SymbolKind.Constant,
      range: c.range,
      selectionRange: c.selectionRange,
    }));
  }

  for (const st of analysis.structs) {
    const fieldSymbols = st.fields.map(f => docSymbol({
      name: f.name,
      detail: f.type,
      kind: SymbolKind.Field,
      range: f.range,
      selectionRange: f.selectionRange,
    }));
    children.push(docSymbol({
      name: st.name,
      detail: `${st.keyword}(${st.fields.length} fields)`,
      kind: SymbolKind.Struct,
      range: st.range,
      selectionRange: st.selectionRange,
      children: fieldSymbols,
    }));
  }

  for (const en of analysis.enums) {
    const varSymbols = en.variants.map(v => docSymbol({
      name: v.name,
      detail: v.payloadType || undefined,
      kind: SymbolKind.EnumMember,
      range: v.range,
      selectionRange: v.selectionRange,
    }));
    children.push(docSymbol({
      name: en.name,
      detail: en.keyword,
      kind: SymbolKind.Enum,
      range: en.range,
      selectionRange: en.selectionRange,
      children: varSymbols,
    }));
  }

  for (const svc of analysis.services || []) {
    const svcChildren = (svc.methods || []).map(m => docSymbol({
      name: m.name,
      detail: m.signature,
      kind: SymbolKind.Method,
      range: m.range,
      selectionRange: m.selectionRange,
    }));
    children.push(docSymbol({
      name: svc.name,
      detail: svc.keyword,
      kind: SymbolKind.Interface,
      range: svc.range,
      selectionRange: svc.selectionRange,
      children: svcChildren,
    }));
  }

  for (const col of analysis.collections) {
    children.push(docSymbol({
      name: col.name,
      detail: `collection(${col.elementType}, ${col.capacity})`,
      kind: SymbolKind.Array,
      range: col.range,
      selectionRange: col.selectionRange,
    }));
  }

  for (const tr of analysis.traits) {
    const traitChildren = (tr.methods && tr.methods.length > 0)
      ? tr.methods.map(m => docSymbol({
          name: m.name,
          detail: m.signature,
          kind: SymbolKind.Method,
          range: m.range,
          selectionRange: m.selectionRange,
        }))
      : tr.methodToken
        ? [docSymbol({
            name: tr.methodName,
            detail: '(Self, Self) -> Bool',
            kind: SymbolKind.Method,
            range: {
              start: { line: tr.methodToken.line, character: tr.methodToken.character },
              end: { line: tr.methodToken.line, character: tr.methodToken.endCharacter },
            },
            selectionRange: {
              start: { line: tr.methodToken.line, character: tr.methodToken.character },
              end: { line: tr.methodToken.line, character: tr.methodToken.endCharacter },
            },
          })]
        : [];
    children.push(docSymbol({
      name: tr.name,
      detail: 'trait',
      kind: SymbolKind.Interface,
      range: tr.range,
      selectionRange: tr.selectionRange,
      children: traitChildren,
    }));
  }

  for (const imp of analysis.impls) {
    const impChildren = (imp.methods || []).map(m => docSymbol({
      name: m.name,
      detail: m.signature,
      kind: SymbolKind.Method,
      range: m.range,
      selectionRange: m.selectionRange,
    }));
    children.push(docSymbol({
      name: imp.traitName ? `${imp.traitName} for ${imp.targetType}` : imp.targetType,
      detail: imp.braced ? imp.keyword : `${imp.keyword} = ${imp.fnName}`,
      kind: SymbolKind.Operator,
      range: imp.range,
      selectionRange: imp.selectionRange,
      children: impChildren,
    }));
  }

  for (const ext of analysis.externs || []) {
    children.push(docSymbol({
      name: ext.name,
      detail: ext.signature,
      kind: SymbolKind.Function,
      range: ext.range,
      selectionRange: ext.selectionRange,
    }));
  }

  for (const fn of analysis.functions) {
    const fnChildren = [];
    for (const p of fn.params) {
      fnChildren.push(docSymbol({
        name: p.name,
        detail: p.type,
        kind: SymbolKind.Variable,
        range: p.range,
        selectionRange: p.selectionRange,
      }));
    }
    for (const b of fn.bindings || []) {
      fnChildren.push(docSymbol({
        name: b.name,
        detail: `${b.keyword}${b.mutable ? ' mut' : ''}: ${b.type}`,
        kind: SymbolKind.Variable,
        range: b.range,
        selectionRange: b.selectionRange,
      }));
    }
    for (const tb of fn.tetherBindings || []) {
      fnChildren.push(docSymbol({
        name: tb.name,
        detail: `${tb.keyword} ${tb.role}: ${tb.type}`,
        kind: SymbolKind.Variable,
        range: tb.range,
        selectionRange: tb.selectionRange,
      }));
    }
    for (const c of fn.contracts) {
      fnChildren.push(docSymbol({
        name: `${c.kind} ${c.exprText}`,
        detail: c.kind === 'ensures' ? 'postcondition' : 'precondition contract',
        kind: SymbolKind.Event,
        range: c.range,
        selectionRange: c.selectionRange,
      }));
    }
    const gen = fn.genericParams?.length
      ? `<${fn.genericParams.join(', ')}${fn.genericParams.length === 1 && fn.genericBound ? `: ${fn.genericBound}` : ''}>`
      : fn.genericParam ? `<${fn.genericParam}${fn.genericBound ? `: ${fn.genericBound}` : ''}>` : '';
    const prefix = fn.isKernel ? 'kernel ' : fn.exported ? 'export ' : '';
    const detail = `${prefix}${fn.keyword}${gen}(${fn.params.map(p => `${p.name}: ${p.type}`).join(', ')}) -> ${fn.returnType}`;
    children.push(docSymbol({
      name: fn.name,
      detail,
      kind: SymbolKind.Function,
      range: fn.range,
      selectionRange: fn.selectionRange,
      children: fnChildren,
    }));
  }

  for (const wv of analysis.weaves) {
    children.push(docSymbol({
      name: wv.name,
      detail: `weave = ${wv.stages.join(' -> ')}`,
      kind: SymbolKind.Function,
      range: wv.range,
      selectionRange: wv.selectionRange,
    }));
  }

  for (const job of analysis.jobs) {
    const jobChildren = [];
    for (const p of job.params) {
      jobChildren.push(docSymbol({
        name: p.name,
        detail: p.type,
        kind: SymbolKind.Variable,
        range: p.range,
        selectionRange: p.selectionRange,
      }));
    }
    for (const b of job.bindings) {
      jobChildren.push(docSymbol({
        name: b.name,
        detail: `${b.keyword}: ${b.type}`,
        kind: SymbolKind.Variable,
        range: b.range,
        selectionRange: b.selectionRange,
      }));
    }
    children.push(docSymbol({
      name: job.name,
      detail: `job -> ${job.returnType}`,
      kind: SymbolKind.Function,
      range: job.range,
      selectionRange: job.selectionRange,
      children: jobChildren,
    }));
  }

  // Sort children by source position
  children.sort((a, b) => posCompare(a.range.start, b.range.start));

  // Wrap in top-level unit container for program/system/spell/module/domain
  if (['program', 'system', 'spell', 'module', 'domain'].includes(analysis.unitKind)) {
    const rootName = analysis.unitName || fallbackUnitName(analysis.uri, analysis.unitKind);
    const selTok = analysis.unitNameToken || analysis.headerToken;
    const selRange = selTok
      ? makeRange(selTok.line, selTok.character, selTok.line, selTok.endCharacter)
      : makeRange(0, 0, 0, 0);
    return [docSymbol({
      name: rootName,
      detail: analysis.unitKind,
      kind: analysis.unitKind === 'domain' ? SymbolKind.Namespace : SymbolKind.Module,
      range: wholeDocumentRange(analysis.text),
      selectionRange: selRange,
      children,
    })];
  }

  return children;
}

function provideWorkspaceSymbols(query, workspaceAnalyses, stdlibCatalog) {
  const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
  const results = [];
  const openUris = new Set();

  const matches = name => !q || name.toLowerCase().includes(q);
  const push = (name, kind, containerName, uri, range) => {
    if (!matches(name)) return;
    results.push({
      name,
      kind,
      ...(containerName ? { containerName } : {}),
      location: { uri, range },
    });
  };

  if (workspaceAnalyses) {
    for (const [uri, a] of workspaceAnalyses.entries()) {
      openUris.add(uri);
      const container = a.unitName || fallbackUnitName(uri, a.unitKind);
      if ((a.unitKind === 'module' || a.unitKind === 'domain') && a.unitName && a.unitNameToken) {
        push(
          a.unitName,
          a.unitKind === 'domain' ? SymbolKind.Namespace : SymbolKind.Module,
          a.unitKind,
          uri,
          makeRange(a.unitNameToken.line, a.unitNameToken.character, a.unitNameToken.line, a.unitNameToken.endCharacter),
        );
      }
      for (const c of a.constants) push(c.name, SymbolKind.Constant, container, uri, c.selectionRange);
      for (const svc of a.services || []) {
        push(svc.name, SymbolKind.Interface, container, uri, svc.selectionRange);
        for (const m of svc.methods || []) push(m.name, SymbolKind.Method, svc.name, uri, m.selectionRange);
      }
      for (const st of a.structs) {
        push(st.name, SymbolKind.Struct, container, uri, st.selectionRange);
        for (const f of st.fields) push(f.name, SymbolKind.Field, st.name, uri, f.selectionRange);
      }
      for (const en of a.enums) {
        push(en.name, SymbolKind.Enum, container, uri, en.selectionRange);
        for (const v of en.variants) push(v.name, SymbolKind.EnumMember, en.name, uri, v.selectionRange);
      }
      for (const col of a.collections) push(col.name, SymbolKind.Array, container, uri, col.selectionRange);
      for (const tr of a.traits) push(tr.name, SymbolKind.Interface, container, uri, tr.selectionRange);
      for (const imp of a.impls || []) {
        for (const m of imp.methods || []) push(m.name, SymbolKind.Method, imp.targetType || container, uri, m.selectionRange);
      }
      for (const ext of a.externs || []) push(ext.name, SymbolKind.Function, container, uri, ext.selectionRange);
      for (const fn of a.functions) push(fn.name, SymbolKind.Function, container, uri, fn.selectionRange);
      for (const wv of a.weaves) push(wv.name, SymbolKind.Function, container, uri, wv.selectionRange);
      for (const job of a.jobs) push(job.name, SymbolKind.Function, container, uri, job.selectionRange);
    }
  }

  if (stdlibCatalog) {
    for (const mod of stdlibCatalog.values()) {
      if (openUris.has(mod.uri)) continue;
      push(mod.name, SymbolKind.Module, mod.file, mod.uri, makeRange(0, 0, 0, mod.name.length));
      for (const exp of mod.exports.values()) {
        push(
          exp.name,
          SymbolKind.Function,
          `stdlib/${mod.name}`,
          mod.uri,
          makeRange(exp.line, exp.character, exp.line, exp.endCharacter),
        );
      }
      for (const st of mod.structs.values()) {
        push(
          st.name,
          SymbolKind.Struct,
          `stdlib/${mod.name}`,
          mod.uri,
          makeRange(st.line, st.character, st.line, st.endCharacter),
        );
      }
      for (const c of mod.constants.values()) {
        push(
          c.name,
          SymbolKind.Constant,
          `stdlib/${mod.name}`,
          mod.uri,
          makeRange(c.line, c.character, c.line, c.endCharacter),
        );
      }
    }
  }

  return results.slice(0, 256);
}

module.exports = {
  SymbolKind,
  provideDocumentSymbols,
  provideWorkspaceSymbols,
};
