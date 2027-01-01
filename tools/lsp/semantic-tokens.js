'use strict';

const {
  BUILTIN_OPS,
  BUILTIN_TYPES,
  STAGE6_INTRINSICS,
  BYTE_BUILTINS,
  COLLECTION_METHODS,
  STANDARD_KEYWORDS,
  SPELL_KEYWORDS,
  findEnclosingScope,
  inferReceiverType,
} = require('./analyzer');

const SEMANTIC_LEGEND = Object.freeze({
  tokenTypes: [
    'keyword',     // 0
    'function',    // 1
    'type',        // 2
    'struct',      // 3
    'parameter',   // 4
    'variable',    // 5
    'number',      // 6
    'string',      // 7
    'comment',     // 8
    'operator',    // 9
    'macro',       // 10 (geis, requires, ensures contract clauses)
    'property',    // 11 (struct/form fields)
    'enum',        // 12
    'enumMember',  // 13
    'namespace',   // 14 (module/domain names)
  ],
  tokenModifiers: [
    'declaration',    // bit 0 (1)
    'definition',     // bit 1 (2)
    'readonly',       // bit 2 (4)
    'defaultLibrary', // bit 3 (8)
  ],
});

const TYPE_INDEX = Object.fromEntries(SEMANTIC_LEGEND.tokenTypes.map((t, i) => [t, i]));
const MOD_DECLARATION = 1 << 0;
const MOD_DEFINITION = 1 << 1;
const MOD_READONLY = 1 << 2;
const MOD_DEFAULT_LIB = 1 << 3;

const JOB_TYPES = new Set(['Host', 'Result', 'Owned', 'PrivateText', 'Fault', 'Ok', 'Err', 'Completion']);

function provideSemanticTokensFull(analysis) {
  if (!analysis || !analysis.tokens.length) return { data: [] };

  // Build quick lookup sets of exact token object references for unambiguous roles
  const tokenRoles = new Map();
  const mark = (tok, type, mod = 0) => {
    if (tok && !tokenRoles.has(tok)) {
      tokenRoles.set(tok, { type, mod });
    }
  };

  const markTypeTok = tok => {
    if (!tok) return;
    const kind = analysis.structsByName.has(tok.word) ? 'struct'
      : analysis.enumsByName.has(tok.word) ? 'enum' : 'type';
    mark(tok, kind, BUILTIN_TYPES.has(tok.word) ? MOD_DEFAULT_LIB : 0);
  };

  // Header & unit name
  if (analysis.headerToken) mark(analysis.headerToken, 'keyword');
  if (analysis.unitNameToken) {
    mark(
      analysis.unitNameToken,
      analysis.unitKind === 'job' ? 'function' : 'namespace',
      MOD_DECLARATION | MOD_DEFINITION,
    );
  }

  // Header capability flags (`wards`, `weaves`, `input`, `Bytes`, `strings`)
  for (let i = 1; i < Math.min(6, analysis.codeTokens.length); i++) {
    const t = analysis.codeTokens[i];
    if (t === analysis.unitNameToken) continue;
    if (t.word === 'wards' || t.word === 'weaves' || t.word === 'input' || t.word === 'strings') {
      mark(t, 'keyword');
    } else if (t.word === 'Bytes' && analysis.codeTokens[i - 1]?.word === 'input') {
      mark(t, 'type', MOD_DEFAULT_LIB);
    } else {
      break;
    }
  }

  // Imports / access
  for (const imp of analysis.imports) {
    mark(imp.keywordToken, 'keyword');
    mark(imp.moduleToken, 'namespace');
    mark(imp.symbolToken, 'function');
  }

  // Constants / runes
  for (const c of analysis.constants) {
    mark(c.keywordToken, 'keyword');
    mark(c.token, 'variable', MOD_DECLARATION | MOD_READONLY);
    markTypeTok(c.typeToken);
  }

  // Structs / forms & fields
  for (const st of analysis.structs) {
    mark(st.keywordToken, 'keyword');
    mark(st.token, 'struct', MOD_DECLARATION | MOD_DEFINITION);
    for (const gpt of st.genericParamTokens || []) mark(gpt, 'type', MOD_DECLARATION);
    for (const f of st.fields) {
      mark(f.token, 'property', MOD_DECLARATION);
      markTypeTok(f.typeToken);
    }
  }

  // Enums / elements & variants
  for (const en of analysis.enums) {
    mark(en.keywordToken, 'keyword');
    mark(en.token, 'enum', MOD_DECLARATION | MOD_DEFINITION);
    for (const gpt of en.genericParamTokens || []) mark(gpt, 'type', MOD_DECLARATION);
    for (const v of en.variants) {
      mark(v.token, 'enumMember', MOD_DECLARATION);
      markTypeTok(v.typeToken);
    }
  }

  // Stage-6 lexical services / foundations & operations
  for (const svc of analysis.services || []) {
    mark(svc.keywordToken, 'keyword');
    mark(svc.token, 'type', MOD_DECLARATION | MOD_DEFINITION);
    for (const m of svc.methods || []) {
      mark(m.keywordToken, 'keyword');
      mark(m.token, 'function', MOD_DECLARATION);
      for (const p of m.params || []) {
        mark(p.token, 'parameter', MOD_DECLARATION);
        markTypeTok(p.typeToken);
      }
      markTypeTok(m.returnTypeToken);
    }
  }

  // Collections
  for (const col of analysis.collections) {
    mark(col.keywordToken, 'keyword');
    mark(col.token, 'type', MOD_DECLARATION | MOD_DEFINITION);
    markTypeTok(col.elementTypeToken);
  }

  // Traits
  for (const tr of analysis.traits) {
    mark(tr.keywordToken, 'keyword');
    mark(tr.token, 'type', MOD_DECLARATION | MOD_DEFINITION);
    if (tr.methods && tr.methods.length > 0) {
      for (const m of tr.methods) {
        mark(m.keywordToken, 'keyword');
        mark(m.token, 'function', MOD_DECLARATION);
        for (const p of m.params || []) {
          mark(p.token, 'parameter', MOD_DECLARATION);
          markTypeTok(p.typeToken);
        }
        markTypeTok(m.returnTypeToken);
      }
    } else if (tr.methodToken) {
      mark(tr.methodToken, 'function', MOD_DECLARATION);
    }
  }

  // Impls / grants
  for (const imp of analysis.impls) {
    mark(imp.keywordToken, 'keyword');
    mark(imp.traitToken, 'type');
    if (imp.targetTypeToken) {
      const tKind = analysis.structsByName.has(imp.targetTypeToken.word) ? 'struct' : 'type';
      mark(imp.targetTypeToken, tKind);
    }
    if (imp.methods && imp.methods.length > 0) {
      for (const m of imp.methods) {
        mark(m.keywordToken, 'keyword');
        mark(m.token, 'function', MOD_DECLARATION | MOD_DEFINITION);
        for (const p of m.params || []) {
          mark(p.token, 'parameter', MOD_DECLARATION);
          markTypeTok(p.typeToken);
        }
        markTypeTok(m.returnTypeToken);
        for (const b of m.bindings || []) {
          mark(b.keywordToken, 'keyword');
          if (b.mutToken) mark(b.mutToken, 'keyword');
          mark(b.token, 'variable', MOD_DECLARATION | (b.mutable ? 0 : MOD_READONLY));
          markTypeTok(b.typeToken);
        }
        for (const tb of m.tetherBindings || []) {
          mark(tb.keywordToken, 'keyword');
          mark(tb.asToken, 'keyword');
          mark(tb.token, 'variable', MOD_DECLARATION | MOD_READONLY);
        }
        for (const mb of m.matchBindings || []) {
          mark(mb.token, 'variable', MOD_DECLARATION);
        }
      }
    } else {
      mark(imp.fnToken, 'function');
    }
  }

  // Externs
  for (const ext of analysis.externs || []) {
    mark(ext.externKeywordToken, 'keyword');
    mark(ext.keywordToken, 'keyword');
    mark(ext.token, 'function', MOD_DECLARATION);
    for (const p of ext.params) {
      mark(p.token, 'parameter', MOD_DECLARATION);
      markTypeTok(p.typeToken);
    }
    markTypeTok(ext.returnTypeToken);
  }

  // Functions / arts / kernels / incantations & contracts (`geis` / `requires` / `ensures` -> `macro`!)
  for (const fn of analysis.functions) {
    if (fn.kernelKeywordToken) mark(fn.kernelKeywordToken, 'keyword');
    mark(fn.keywordToken, 'keyword');
    mark(fn.token, 'function', MOD_DECLARATION | MOD_DEFINITION);
    for (const gpt of fn.genericParamTokens || []) mark(gpt, 'type', MOD_DECLARATION);
    if (!fn.genericParamTokens?.length && fn.genericParamToken) mark(fn.genericParamToken, 'type', MOD_DECLARATION);
    for (const p of fn.params) {
      mark(p.token, 'parameter', MOD_DECLARATION);
      markTypeTok(p.typeToken);
    }
    markTypeTok(fn.returnTypeToken);
    for (const c of fn.contracts) {
      mark(c.keywordToken, 'macro');
    }
    for (const b of fn.bindings || []) {
      mark(b.keywordToken, 'keyword');
      if (b.mutToken) mark(b.mutToken, 'keyword');
      mark(b.token, 'variable', MOD_DECLARATION | (b.mutable ? 0 : MOD_READONLY));
      markTypeTok(b.typeToken);
    }
    for (const tb of fn.tetherBindings || []) {
      mark(tb.keywordToken, 'keyword');
      mark(tb.asToken, 'keyword');
      mark(tb.token, 'variable', MOD_DECLARATION | MOD_READONLY);
    }
    for (const mb of fn.matchBindings || []) {
      mark(mb.token, 'variable', MOD_DECLARATION);
    }
  }

  // Weaves
  for (const wv of analysis.weaves) {
    mark(wv.keywordToken, 'keyword');
    mark(wv.token, 'function', MOD_DECLARATION | MOD_DEFINITION);
    for (const p of wv.params) {
      mark(p.token, 'parameter', MOD_DECLARATION);
      if (p.typeToken) mark(p.typeToken, 'type');
    }
    for (const s of wv.stageTokens || []) mark(s, 'function');
  }

  // Jobs
  for (const job of analysis.jobs) {
    mark(job.keywordToken, 'keyword');
    mark(job.token, 'function', MOD_DECLARATION | MOD_DEFINITION);
    for (const p of job.params) {
      if (p.authorityToken) mark(p.authorityToken, 'keyword');
      mark(p.token, 'parameter', MOD_DECLARATION);
    }
    for (const b of job.bindings) {
      mark(b.keywordToken, 'keyword');
      mark(b.token, 'variable', MOD_DECLARATION);
    }
  }

  // Walk all tokens (including comments/pragmas, strings, numbers, operators, and remaining idents)
  const { tokens, codeTokens } = analysis;
  const activeKeywords = analysis.dialect === 'spell' ? SPELL_KEYWORDS : STANDARD_KEYWORDS;
  const data = [];
  let prevLine = 0;
  let prevChar = 0;

  function emit(line, char, length, typeName, modBits = 0) {
    if (length <= 0) return;
    const typeIdx = TYPE_INDEX[typeName];
    if (typeIdx === undefined) return;
    const deltaLine = line - prevLine;
    const deltaChar = deltaLine === 0 ? char - prevChar : char;
    data.push(deltaLine, deltaChar, length, typeIdx, modBits);
    prevLine = line;
    prevChar = char;
  }

  for (const tok of tokens) {
    if (tok.kind === 'comment') {
      emit(tok.line, tok.character, tok.endCharacter - tok.character, tok.pragma ? 'macro' : 'comment');
      continue;
    }
    if (tok.kind === 'string') {
      emit(tok.line, tok.character, tok.endCharacter - tok.character, 'string');
      continue;
    }
    if (tok.kind === 'number') {
      emit(tok.line, tok.character, tok.endCharacter - tok.character, 'number');
      continue;
    }
    if (tok.kind === 'operator') {
      emit(tok.line, tok.character, tok.endCharacter - tok.character, 'operator');
      continue;
    }
    if (tok.kind !== 'ident') continue;

    const assigned = tokenRoles.get(tok);
    if (assigned) {
      emit(tok.line, tok.character, tok.word.length, assigned.type, assigned.mod);
      continue;
    }

    const idx = tok.codeIndex;
    const word = tok.word;
    const prev = codeTokens[idx - 1];
    const next = codeTokens[idx + 1];
    const scope = findEnclosingScope(analysis, { line: tok.line, character: tok.character });

    // Path-qualified member: `Service::op`, `Enum::Variant`, `Type::method`
    if (prev?.word === '::' && codeTokens[idx - 2]?.kind === 'ident') {
      const qual = codeTokens[idx - 2].word;
      if (analysis.enumsByName.has(qual)) {
        emit(tok.line, tok.character, word.length, 'enumMember');
        continue;
      }
      if (analysis.servicesByName?.has(qual) || next?.word === '(') {
        emit(tok.line, tok.character, word.length, 'function');
        continue;
      }
    }

    // Dot-projected member
    if (prev?.word === '.') {
      const recvType = inferReceiverType(analysis, codeTokens, idx - 1, scope);
      if (recvType?.startsWith('enum:')) {
        emit(tok.line, tok.character, word.length, 'enumMember');
        continue;
      }
      if (recvType?.startsWith('trait:')) {
        emit(tok.line, tok.character, word.length, 'function');
        continue;
      }
      if (recvType && analysis.collectionsByName.has(recvType) && COLLECTION_METHODS.has(word)) {
        emit(tok.line, tok.character, word.length, 'function', MOD_DEFAULT_LIB);
        continue;
      }
      if (next?.word === '(') {
        emit(tok.line, tok.character, word.length, 'function');
        continue;
      }
      emit(tok.line, tok.character, word.length, 'property');
      continue;
    }

    // Scope parameter / local binding / tether binding / match binding
    if (scope) {
      if ((scope.genericParams && scope.genericParams.includes(word)) || (scope.genericParam && word === scope.genericParam)) {
        emit(tok.line, tok.character, word.length, 'type');
        continue;
      }
      if ((scope.tetherBindings || []).some(tb => tb.name === word && idx >= tb.scopeStartIdx && idx <= tb.scopeEndIdx)) {
        emit(tok.line, tok.character, word.length, 'variable', MOD_READONLY);
        continue;
      }
      if ((scope.matchBindings || []).some(mb => mb.name === word && idx >= mb.scopeStartIdx && idx <= mb.scopeEndIdx)) {
        emit(tok.line, tok.character, word.length, 'variable');
        continue;
      }
      if (scope.paramsByName?.has(word) && next?.word !== '(' && next?.word !== '<') {
        emit(tok.line, tok.character, word.length, 'parameter');
        continue;
      }
      if (scope.bindingsByName?.has(word)) {
        emit(tok.line, tok.character, word.length, 'variable');
        continue;
      }
    }

    // Inline ward / geis runtime guard
    if ((analysis.hasWards && word === 'ward' && next?.word === '[') ||
        (analysis.isStage6 && (word === 'ward' || word === 'geis') && next?.word === '(')) {
      emit(tok.line, tok.character, word.length, 'macro');
      continue;
    }

    // Contextual invoke marker
    if (analysis.dialect === 'spell' && word === 'invoke' &&
        next?.kind === 'ident' && (codeTokens[idx + 2]?.word === '(' || codeTokens[idx + 2]?.word === '<')) {
      emit(tok.line, tok.character, word.length, 'keyword');
      continue;
    }

    // Match arm variant tag: `Variant(x) ->` or `Variant(x) =>` or `Variant =>`
    if ((next?.word === '(' && isArrowAfterParen(codeTokens, idx + 1)) || next?.word === '=>') {
      emit(tok.line, tok.character, word.length, 'enumMember');
      continue;
    }

    // Stage-6 intrinsics (`ptr_*`, `v2f64_*`, `v4f32_*`, scalar casts) & `r6_*` runtime calls
    if (STAGE6_INTRINSICS.has(word) || word.startsWith('r6_')) {
      emit(tok.line, tok.character, word.length, 'function', MOD_DEFAULT_LIB);
      continue;
    }

    // Built-in types & job types
    if (BUILTIN_TYPES.has(word) || JOB_TYPES.has(word)) {
      emit(tok.line, tok.character, word.length, 'type', MOD_DEFAULT_LIB);
      continue;
    }

    // Local user types & services
    if (analysis.servicesByName?.has(word)) {
      emit(tok.line, tok.character, word.length, 'type');
      continue;
    }
    if (analysis.structsByName.has(word)) {
      emit(tok.line, tok.character, word.length, 'struct');
      continue;
    }
    if (analysis.enumsByName.has(word)) {
      emit(tok.line, tok.character, word.length, 'enum');
      continue;
    }
    if (analysis.collectionsByName.has(word) || analysis.traitsByName.has(word)) {
      emit(tok.line, tok.character, word.length, 'type');
      continue;
    }

    // Constants / runes
    if (analysis.constantsByName.has(word)) {
      emit(tok.line, tok.character, word.length, 'variable', MOD_READONLY);
      continue;
    }

    // Implicit contract result
    if (word === 'result') {
      emit(tok.line, tok.character, word.length, 'variable', MOD_READONLY);
      continue;
    }

    // Local or imported functions
    if (analysis.functionsByName.has(word) || analysis.importsByName.has(word)) {
      emit(tok.line, tok.character, word.length, 'function');
      continue;
    }

    // Built-in scalar / byte operators
    if (BUILTIN_OPS.has(word) || (analysis.hasInput && BYTE_BUILTINS.has(word))) {
      emit(tok.line, tok.character, word.length, 'function', MOD_DEFAULT_LIB);
      continue;
    }

    // Keywords (both active dialect and shared)
    if (activeKeywords.has(word) || STANDARD_KEYWORDS.has(word) || SPELL_KEYWORDS.has(word)) {
      const kwType = (word === 'geis' || word === 'requires' || word === 'ensures' || word === 'ward') ? 'macro' : 'keyword';
      emit(tok.line, tok.character, word.length, kwType);
      continue;
    }

    // Any remaining call-like identifier
    if (next?.word === '(' || next?.word === '<') {
      emit(tok.line, tok.character, word.length, 'function');
      continue;
    }

    emit(tok.line, tok.character, word.length, 'variable');
  }

  return { data };
}

function isArrowAfterParen(codeTokens, openParenIdx) {
  let depth = 0;
  for (let i = openParenIdx; i < codeTokens.length; i++) {
    const w = codeTokens[i].word;
    if (w === '(') depth++;
    else if (w === ')') {
      depth--;
      if (depth === 0) {
        const after = codeTokens[i + 1]?.word;
        return after === '->' || after === '=>';
      }
    }
  }
  return false;
}

module.exports = {
  SEMANTIC_LEGEND,
  provideSemanticTokensFull,
};
