'use strict';

const {
  KEYWORD_DOCS,
  BUILTIN_DOCS,
  STAGE6_BUILTIN_DOCS,
  STAGE6_RUNTIME_DOCS,
  TYPE_DOCS,
  ensureStage4Effects,
  findStage4Export,
} = require('./stdlib-catalog');
const {
  findTokenAtPosition,
  findCodeTokenAtPosition,
  findEnclosingScope,
  inferReceiverType,
  tokenRange,
  stripGenericArgs,
} = require('./analyzer');

let cachedEffectCheck = null;
function getEffectCheck() {
  if (!cachedEffectCheck) {
    cachedEffectCheck = require('../verify/effect-check');
  }
  return cachedEffectCheck;
}

function markdownHover(md, range) {
  return {
    contents: {
      kind: 'markdown',
      value: md,
    },
    ...(range ? { range } : {}),
  };
}

function formatEffectsBlock(effects) {
  if (!effects) return null;
  const caps = Array.isArray(effects.inferredCapabilities) ? effects.inferredCapabilities : [];
  const faults = Array.isArray(effects.inferredFaults) ? effects.inferredFaults : [];
  const lines = [];
  if (effects.pure) {
    lines.push('Declared: `//@pure`');
  } else if (Array.isArray(effects.declaredCapabilities)) {
    lines.push(`Declared: \`//@needs ${effects.declaredCapabilities.join(', ') || 'none'}\``);
  }
  lines.push(`Capabilities: ${caps.length ? caps.map(c => `\`${c}\``).join(', ') : '_pure_'}`);
  if (faults.length) {
    lines.push(`Faults: ${faults.map(f => `\`${f}\``).join(', ')}`);
  }
  return '**Effects**\n' + lines.map(l => `- ${l}`).join('\n');
}

function formatFnHover(fn, { moduleName, moduleFile, extraDoc, effects } = {}) {
  const lines = ['```runelle'];
  if (fn.pragmas && fn.pragmas.length > 0) {
    for (const p of fn.pragmas) {
      lines.push(typeof p === 'string' ? p : p.raw);
    }
  }
  lines.push(fn.signature);
  if (fn.contracts && fn.contracts.length > 0) {
    for (const c of fn.contracts) {
      lines.push(`  ${c.kind} ${c.exprText}`);
    }
  }
  lines.push('```');
  const parts = [lines.join('\n')];

  const meta = [];
  if (moduleName) {
    meta.push(`Module: \`${moduleName}\`${moduleFile ? ` (\`${moduleFile}\`)` : ''}`);
  }
  if (fn.isKernel) meta.push('GPU kernel (`kernel` ↔ `incantation`)');
  if (fn.exported) meta.push('Exported');
  if (fn.keyword === 'art') meta.push('Spell dialect (`art` ↔ `fn`)');
  if (meta.length) parts.push(meta.join(' · '));

  if (extraDoc) parts.push(extraDoc);

  if (fn.params && fn.params.length > 0) {
    const paramLines = fn.params.map(p => `- \`${p.name}\`: \`${p.type}\``);
    parts.push('**Parameters**\n' + paramLines.join('\n'));
  }
  if (fn.returnType) {
    parts.push(`**Returns** \`${fn.returnType}\``);
  }
  const effBlock = formatEffectsBlock(effects || fn.effects);
  if (effBlock) parts.push(effBlock);
  if (fn.contracts && fn.contracts.length > 0) {
    const contractLines = fn.contracts.map(c => {
      const label = c.kind === 'geis' ? '`geis` (precondition guard)'
        : c.kind === 'requires' ? '`requires` (precondition guard)'
        : '`ensures` (postcondition)';
      return `- ${label}: \`${c.exprText}\``;
    });
    parts.push('**Contracts**\n' + contractLines.join('\n'));
  }
  return parts.join('\n\n');
}

function formatExternHover(ext) {
  let eff;
  try {
    eff = getEffectCheck().classifyExternSymbol(ext.name, null);
  } catch {
    eff = null;
  }
  const parts = [`\`\`\`runelle\n${ext.signature}\n\`\`\``];
  parts.push('External C runtime binding (`extern ' + ext.keyword + '`)');
  const rtDoc = STAGE6_RUNTIME_DOCS[ext.name];
  if (rtDoc) {
    parts.push(rtDoc.summary);
    if (rtDoc.detail) parts.push(rtDoc.detail);
  }
  if (eff) {
    const caps = eff.caps || [];
    const faults = eff.faults || [];
    parts.push(formatEffectsBlock({
      pure: false,
      declaredCapabilities: null,
      inferredCapabilities: caps,
      inferredFaults: faults,
    }));
  }
  return parts.join('\n\n');
}

function formatServiceHover(svc, moduleName) {
  const code = ['```runelle', svc.signature, '```'].join('\n');
  const dialectNote = svc.keyword === 'foundation'
    ? 'Spell dialect lexical service `foundation` ↔ `service`'
    : 'Stage-6 lexical service `service` ↔ `foundation`';
  const parts = [code, moduleName ? `${dialectNote} · Module \`${moduleName}\`` : dialectNote];
  if (svc.methods && svc.methods.length > 0) {
    parts.push('**Operations**\n' + svc.methods.map(m => `- \`${m.signature}\``).join('\n'));
  }
  return parts.join('\n\n');
}

function formatStructHover(st, moduleName) {
  const code = ['```runelle', st.signature, '```'].join('\n');
  const parts = [code];
  const dialectNote = st.keyword === 'form' ? 'Spell dialect `form` ↔ `struct`' : 'Nominal `struct` ↔ `form`';
  parts.push(moduleName ? `${dialectNote} · Module \`${moduleName}\`` : dialectNote);
  if (st.fields && st.fields.length > 0) {
    parts.push('**Fields**\n' + st.fields.map(f => `- \`${f.name}\`: \`${f.type}\``).join('\n'));
  }
  return parts.join('\n\n');
}

function formatEnumHover(en) {
  const code = ['```runelle', en.signature, '```'].join('\n');
  const dialectNote = (en.keyword === 'element' || en.keyword === 'aspect')
    ? `Spell dialect \`${en.keyword}\` ↔ \`enum\``
    : 'Tagged sum type `enum` ↔ `element`/`aspect`';
  const variants = en.variants.map(v => v.payloadType ? `- \`${v.name}(${v.payloadType})\`` : `- \`${v.name}\``);
  return [code, dialectNote, '**Variants**\n' + variants.join('\n')].join('\n\n');
}

function formatConstHover(c, moduleName) {
  const code = ['```runelle', c.signature, '```'].join('\n');
  const dialectNote = c.keyword === 'rune' ? 'Compile-time constant (`rune` ↔ `const`)' : 'Compile-time constant (`const` ↔ `rune`)';
  const meta = moduleName ? `${dialectNote} · Module \`${moduleName}\`` : dialectNote;
  return [code, meta, `Evaluated type: \`${c.type}\` · Initializer: \`${c.valueText || c.value || ''}\``].join('\n\n');
}

function formatKeywordHover(word) {
  const doc = KEYWORD_DOCS[word];
  if (!doc) return null;
  const header = `\`\`\`runelle\n(${doc.category}) ${word}\n\`\`\``;
  const parts = [header];
  if (doc.counterpart) {
    const label = doc.dialect === 'spell'
      ? `**Spell dialect** (\`${word}\`) ↔ **standard dialect** (\`${doc.counterpart}\`)`
      : `**Standard dialect** (\`${word}\`) ↔ **spell dialect** (\`${doc.counterpart}\`)`;
    parts.push(label);
  } else if (doc.dialect === 'spell') {
    parts.push('**Spell dialect keyword**');
  } else if (doc.dialect === 'standard') {
    parts.push('**Standard dialect keyword**');
  }
  parts.push(doc.summary);
  if (doc.detail) parts.push(doc.detail);
  return parts.join('\n\n');
}

function findWorkspaceModule(moduleName, workspaceAnalyses) {
  if (!workspaceAnalyses) return null;
  for (const a of workspaceAnalyses.values()) {
    if ((a.unitKind === 'module' || a.unitKind === 'domain') && a.unitName === moduleName) {
      return a;
    }
  }
  return null;
}

function formatModuleHover(moduleName, workspaceAnalyses, stdlibCatalog) {
  const wsMod = findWorkspaceModule(moduleName, workspaceAnalyses);
  const stdMod = stdlibCatalog?.get(moduleName);
  if (stdMod?.tier === 'stage4') {
    ensureStage4Effects();
  }
  if (wsMod) {
    const exported = wsMod.functions.filter(f => f.exported);
    const lines = [
      `\`\`\`runelle\n${wsMod.unitKind} ${wsMod.unitName}\n\`\`\``,
      stdMod ? `${stdMod.summary}\n\nSource: \`${stdMod.file}\`` : `Workspace ${wsMod.unitKind} \`${wsMod.unitName}\``,
    ];
    if (stdMod?.capabilities?.length) {
      lines.push(`**Capabilities:** ${stdMod.capabilities.map(c => `\`${c}\``).join(', ')}`);
    }
    if (exported.length > 0) {
      lines.push('**Exports**\n' + exported.map(f => `- \`${f.signature}\``).join('\n'));
    }
    return lines.join('\n\n');
  }
  if (stdMod) {
    const exported = [...stdMod.exports.values()];
    const lines = [
      `\`\`\`runelle\nmodule ${stdMod.name}  // ${stdMod.file}\n\`\`\``,
      stdMod.summary,
    ];
    if (stdMod.capabilities?.length) {
      lines.push(`**Capabilities:** ${stdMod.capabilities.map(c => `\`${c}\``).join(', ')}`);
    }
    if (exported.length > 0) {
      lines.push('**Exported Functions**\n' + exported.slice(0, 12).map(e => `- \`${e.signature}\``).join('\n') +
        (exported.length > 12 ? `\n- _…and ${exported.length - 12} more_` : ''));
    }
    return lines.join('\n\n');
  }
  return null;
}

function resolveImportedFunctionHover(moduleName, symbolName, workspaceAnalyses, stdlibCatalog) {
  const wsMod = findWorkspaceModule(moduleName, workspaceAnalyses);
  const stdMod = stdlibCatalog?.get(moduleName);
  if (stdMod?.tier === 'stage4') ensureStage4Effects();
  const stdExport = stdMod?.exports.get(symbolName);
  if (wsMod) {
    const fn = wsMod.functionsByName.get(symbolName);
    if (fn) {
      return formatFnHover(fn, {
        moduleName,
        moduleFile: stdMod?.file,
        extraDoc: stdExport?.doc,
        effects: wsMod.effectInfo?.get(symbolName) || stdExport?.effects,
      });
    }
  }
  if (stdExport) {
    return formatFnHover(stdExport, {
      moduleName: stdMod.name,
      moduleFile: stdMod.file,
      extraDoc: stdExport.doc,
      effects: stdExport.effects,
    });
  }
  return null;
}

function provideHover(analysis, position, workspaceAnalyses, stdlibCatalog) {
  if (!analysis || !position) return null;

  const rawHit = findTokenAtPosition(analysis.tokens, position);
  if (!rawHit) return null;

  // Hover on effect pragmas (`//@needs`, `//@pure`, `//@fails`, etc.)
  if (rawHit.token.kind === 'comment' && rawHit.token.pragma) {
    const pr = rawHit.token.pragma;
    const key = `//@${pr.name}`;
    const doc = formatKeywordHover(key);
    if (doc) {
      const argsNote = pr.args.length ? `\n\nDeclared: ${pr.args.map(a => `\`${a}\``).join(', ')}` : '';
      return markdownHover(doc + argsNote, tokenRange(rawHit.token));
    }
  }

  // Ignore regular comments/strings/numbers
  if (rawHit.token.kind === 'comment' || rawHit.token.kind === 'string' || rawHit.token.kind === 'number') {
    return null;
  }

  const hit = findCodeTokenAtPosition(analysis.codeTokens, position);
  if (!hit || hit.token.kind !== 'ident') return null;

  const { token, index } = hit;
  const word = token.word;
  const range = tokenRange(token);
  const codeTokens = analysis.codeTokens;
  const prev = codeTokens[index - 1];
  const next = codeTokens[index + 1];

  // 1. Check import / access clauses directly
  for (const imp of analysis.imports) {
    if (imp.moduleToken === token) {
      const md = formatModuleHover(imp.moduleName, workspaceAnalyses, stdlibCatalog);
      if (md) return markdownHover(md, range);
    }
    if (imp.symbolToken === token) {
      const md = resolveImportedFunctionHover(imp.moduleName, imp.symbolName, workspaceAnalyses, stdlibCatalog);
      if (md) return markdownHover(md, range);
    }
    if (imp.keywordToken === token) {
      return markdownHover(formatKeywordHover(word), range);
    }
  }

  // 2. Module/domain header name
  if (analysis.unitNameToken === token && (analysis.unitKind === 'module' || analysis.unitKind === 'domain')) {
    const md = formatModuleHover(analysis.unitName, workspaceAnalyses, stdlibCatalog);
    if (md) return markdownHover(md, range);
  }

  // 3. Explicit declaration keyword positions (always keyword hover!)
  if (analysis.headerToken === token && KEYWORD_DOCS[word]) {
    return markdownHover(formatKeywordHover(word), range);
  }
  for (const ext of analysis.externs || []) {
    if (ext.externKeywordToken === token || ext.keywordToken === token) {
      return markdownHover(formatKeywordHover(word), range);
    }
    if (ext.token === token) {
      return markdownHover(formatExternHover(ext), range);
    }
  }
  for (const fn of analysis.functions) {
    if (fn.kernelKeywordToken === token || fn.keywordToken === token) {
      return markdownHover(formatKeywordHover(word), range);
    }
    for (const c of fn.contracts) {
      if (c.keywordToken === token) return markdownHover(formatKeywordHover(word), range);
    }
    for (const b of fn.bindings || []) {
      if (b.keywordToken === token || b.mutToken === token) {
        return markdownHover(formatKeywordHover(word), range);
      }
    }
  }
  for (const st of analysis.structs) {
    if (st.keywordToken === token) return markdownHover(formatKeywordHover(word), range);
    for (const f of st.fields) {
      if (f.token === token) {
        return markdownHover(
          `\`\`\`runelle\n(field) ${st.name}.${f.name}: ${f.type}\n\`\`\`\n\nField of \`${st.signature}\`.`,
          range,
        );
      }
    }
  }
  for (const en of analysis.enums) {
    if (en.keywordToken === token) return markdownHover(formatKeywordHover(word), range);
    for (const v of en.variants) {
      if (v.token === token) {
        const sig = v.payloadType ? `${en.name}.${v.name}(${v.payloadType})` : `${en.name}.${v.name}`;
        return markdownHover(
          `\`\`\`runelle\n(variant) ${sig}\n\`\`\`\n\nVariant of \`${en.signature}\`.`,
          range,
        );
      }
    }
  }
  for (const svc of analysis.services || []) {
    if (svc.keywordToken === token) return markdownHover(formatKeywordHover(word), range);
    for (const m of svc.methods || []) {
      if (m.keywordToken === token) return markdownHover(formatKeywordHover(word), range);
      if (m.token === token) {
        return markdownHover(
          `\`\`\`runelle\n${m.signature}\n\`\`\`\n\nOperation of lexical ${svc.keyword} \`${svc.name}\` (\`${svc.name}::${m.name}\`).`,
          range,
        );
      }
    }
  }
  for (const c of analysis.constants) {
    if (c.keywordToken === token) return markdownHover(formatKeywordHover(word), range);
  }
  for (const imp of analysis.impls) {
    if (imp.keywordToken === token) return markdownHover(formatKeywordHover(word), range);
    for (const m of imp.methods || []) {
      if (m.keywordToken === token) return markdownHover(formatKeywordHover(word), range);
      if (m.token === token) {
        const ctx = imp.traitName ? `Trait \`${imp.traitName}\` method on \`${imp.targetType}\`` : `Inherent method on \`${imp.targetType}\``;
        return markdownHover(`\`\`\`runelle\n${m.signature}\n\`\`\`\n\n${ctx}.`, range);
      }
    }
  }
  for (const job of analysis.jobs) {
    if (job.keywordToken === token) return markdownHover(formatKeywordHover(word), range);
    for (const b of job.bindings) {
      if (b.keywordToken === token) return markdownHover(formatKeywordHover(word), range);
    }
    for (const p of job.params) {
      if (p.authorityToken === token) return markdownHover(formatKeywordHover(word), range);
    }
  }

  // 4. Path (`::`), provide/channel handler key, and Dot (`.`) member access
  const scope = findEnclosingScope(analysis, position);
  if (next?.word === ':') {
    let d = 0;
    let openB = index - 1;
    while (openB >= 0) {
      const w = codeTokens[openB].word;
      if (w === '}') d++;
      else if (w === '{') {
        if (d === 0) break;
        d--;
      }
      openB--;
    }
    const svcNameTok = codeTokens[openB - 1];
    const provTok = codeTokens[openB - 2];
    if ((provTok?.word === 'provide' || provTok?.word === 'channel') && svcNameTok?.kind === 'ident') {
      const svc = analysis.servicesByName?.get(svcNameTok.word);
      const m = svc?.methodsByName?.get(word);
      if (m) {
        return markdownHover(
          `\`\`\`runelle\n${m.signature}\n\`\`\`\n\nHandler binding for lexical ${svc.keyword} operation \`${svc.name}::${m.name}\`.`,
          range,
        );
      }
    }
  }
  if (prev?.word === '::' && codeTokens[index - 2]?.kind === 'ident') {
    const qual = codeTokens[index - 2].word;
    const svc = analysis.servicesByName?.get(qual);
    if (svc) {
      const m = svc.methodsByName?.get(word);
      if (m) {
        return markdownHover(
          `\`\`\`runelle\n${m.signature}\n\`\`\`\n\nOperation of lexical ${svc.keyword} \`${svc.name}\` (\`${svc.name}::${m.name}\`).`,
          range,
        );
      }
    }
    const en = analysis.enumsByName.get(qual);
    if (en) {
      const variant = en.variantsByName.get(word);
      if (variant) {
        const sig = variant.payloadType ? `${en.name}::${variant.name}(${variant.payloadType})` : `${en.name}::${variant.name}`;
        return markdownHover(`\`\`\`runelle\n(variant) ${sig}\n\`\`\`\n\nVariant of \`${en.signature}\`.`, range);
      }
    }
    for (const imp of analysis.impls || []) {
      if (imp.targetType === qual && imp.methodsByName?.has(word)) {
        const m = imp.methodsByName.get(word);
        const ctx = imp.traitName ? `Trait \`${imp.traitName}\` method on \`${qual}\`` : `Associated method on \`${qual}\``;
        return markdownHover(`\`\`\`runelle\n${m.signature}\n\`\`\`\n\n${ctx}.`, range);
      }
    }
  }

  if (prev?.word === '.') {
    const recvTypeRaw = inferReceiverType(analysis, codeTokens, index - 1, scope);
    const recvType = recvTypeRaw && !recvTypeRaw.includes(':') ? stripGenericArgs(recvTypeRaw) : recvTypeRaw;
    if (recvType) {
      if (recvType.startsWith('enum:')) {
        const en = analysis.enumsByName.get(recvType.slice(5));
        const variant = en?.variantsByName.get(word);
        if (variant) {
          const sig = variant.payloadType ? `${en.name}.${variant.name}(${variant.payloadType})` : `${en.name}.${variant.name}`;
          return markdownHover(`\`\`\`runelle\n(variant) ${sig}\n\`\`\`\n\nVariant of \`${en.signature}\`.`, range);
        }
      } else if (recvType.startsWith('trait:')) {
        const tr = analysis.traitsByName.get(recvType.slice(6));
        if (tr && tr.methodName === word) {
          return markdownHover(`\`\`\`runelle\n(trait method) ${tr.name}.${tr.methodName}(Self, Self) -> Bool\n\`\`\`\n\nDefined in \`${tr.signature}\`.`, range);
        }
      } else if (analysis.structsByName.has(recvType)) {
        const st = analysis.structsByName.get(recvType);
        const field = st.fieldsByName.get(word);
        if (field) {
          return markdownHover(
            `\`\`\`runelle\n(field) ${st.name}.${field.name}: ${field.type}\n\`\`\`\n\nField of \`${st.signature}\`.`,
            range,
          );
        }
        for (const imp of analysis.impls || []) {
          if (imp.targetType === recvType && imp.methodsByName?.has(word)) {
            const m = imp.methodsByName.get(word);
            const ctx = imp.traitName ? `Trait \`${imp.traitName}\` method on \`${recvType}\`` : `Method on \`${recvType}\``;
            return markdownHover(`\`\`\`runelle\n${m.signature}\n\`\`\`\n\n${ctx}.`, range);
          }
        }
      } else if (analysis.collectionsByName.has(recvType) && BUILTIN_DOCS[word]) {
        const b = BUILTIN_DOCS[word];
        return markdownHover(`\`\`\`runelle\n${b.signature}\n\`\`\`\n\n${b.summary}\n\n${b.detail}`, range);
      } else if (recvType.startsWith('Host.')) {
        return markdownHover(`\`\`\`runelle\n(host capability) ${recvType}.${word}\n\`\`\`\n\nGranted host operation on capability \`${recvType}\`.`, range);
      }
    }
    if (BUILTIN_DOCS[word]) {
      const b = BUILTIN_DOCS[word];
      return markdownHover(`\`\`\`runelle\n${b.signature}\n\`\`\`\n\n${b.summary}\n\n${b.detail}`, range);
    }
  }

  // 5. Enclosing scope parameters, local bindings, tether bindings, match bindings, generic param
  if (scope) {
    if ((scope.genericParams && scope.genericParams.includes(word)) || (scope.genericParam && word === scope.genericParam)) {
      const bound = scope.genericBound ? `: ${scope.genericBound}` : '';
      return markdownHover(`\`\`\`runelle\n(type parameter) ${word}${bound}\n\`\`\`\n\nGeneric type parameter of \`${scope.name}\`.`, range);
    }
    if (scope.tetherBindings) {
      for (const tb of scope.tetherBindings) {
        if (tb.name === word && index >= tb.scopeStartIdx && index <= tb.scopeEndIdx) {
          const roleDesc = tb.role === 'ptr' ? 'Pinned raw buffer address (`u64`)' : 'Pinned buffer byte length (`u64`)';
          return markdownHover(
            `\`\`\`runelle\n(${tb.keyword} ${tb.role}) ${tb.name}: ${tb.type}\n\`\`\`\n\n${roleDesc} bound by \`${tb.keyword} ... as ...\`.`,
            range,
          );
        }
      }
    }
    if (scope.matchBindings) {
      for (const mb of scope.matchBindings) {
        if (mb.name === word && index >= mb.scopeStartIdx && index <= mb.scopeEndIdx) {
          return markdownHover(`\`\`\`runelle\n(match binding) ${mb.name}: ${mb.type}\n\`\`\`\n\nPayload bound from variant \`${mb.variantName}\`.`, range);
        }
      }
    }
    const param = scope.paramsByName?.get(word);
    if (param && next?.word !== '(' && next?.word !== '<') {
      const authNote = param.authority ? ' (authority grant)' : '';
      return markdownHover(`\`\`\`runelle\n(parameter) ${param.name}: ${param.type}\n\`\`\`\n\nParameter of \`${scope.name}\`${authNote}.`, range);
    }
    const binding = scope.bindingsByName?.get(word);
    if (binding) {
      const mutNote = binding.mutable ? ' mut' : '';
      const ownerNote = scope.kind === 'job'
        ? `Linear owned binding in job \`${scope.name}\`.`
        : `Local binding in \`${scope.name}\`.`;
      return markdownHover(`\`\`\`runelle\n(${binding.keyword}${mutNote}) ${binding.name}: ${binding.type}\n\`\`\`\n\n${ownerNote}`, range);
    }
  }

  // 6. Local declarations (externs, functions, services, structs, enums, collections, traits, constants, jobs)
  const localExtern = analysis.externsByName?.get(word);
  if (localExtern && (localExtern.token === token || next?.word === '(')) {
    return markdownHover(formatExternHover(localExtern), range);
  }

  const localFn = analysis.functionsByName.get(word);
  if (localFn) {
    const isDeclTok = localFn.token === token;
    const isCallOrRef = isDeclTok || next?.word === '(' || next?.word === '<' ||
      prev?.word === ',' || prev?.word === '=' || prev?.word === '->' || next?.word === '->' || next?.word === ';' ||
      prev?.word === ':';
    if (isCallOrRef) {
      const stdMod = analysis.unitName ? stdlibCatalog?.get(analysis.unitName) : null;
      const stdExport = stdMod?.exports.get(word);
      return markdownHover(
        formatFnHover(localFn, {
          moduleName: analysis.unitKind === 'module' || analysis.unitKind === 'domain' ? analysis.unitName : null,
          moduleFile: stdMod?.file,
          extraDoc: stdExport?.doc,
          effects: analysis.effectInfo?.get(word) || stdExport?.effects,
        }),
        range,
      );
    }
  }

  const localSvc = analysis.servicesByName?.get(word);
  if (localSvc) {
    return markdownHover(formatServiceHover(localSvc, analysis.unitName), range);
  }

  const localStruct = analysis.structsByName.get(word);
  if (localStruct) {
    return markdownHover(formatStructHover(localStruct, analysis.unitName), range);
  }

  const localEnum = analysis.enumsByName.get(word);
  if (localEnum) {
    return markdownHover(formatEnumHover(localEnum), range);
  }

  const localCol = analysis.collectionsByName.get(word);
  if (localCol) {
    return markdownHover(
      `\`\`\`runelle\n${localCol.signature}\n\`\`\`\n\nFixed-capacity collection holding up to \`${localCol.capacity}\` values of type \`${localCol.elementType}\`.`,
      range,
    );
  }

  const localTrait = analysis.traitsByName.get(word);
  if (localTrait) {
    const methodList = (localTrait.methods && localTrait.methods.length > 0)
      ? localTrait.methods.map(m => `- \`${m.signature}\``).join('\n')
      : `- \`${localTrait.methodName}(Self, Self) -> Bool\``;
    return markdownHover(`\`\`\`runelle\n${localTrait.signature}\n\`\`\`\n\nTrait interface:\n${methodList}`, range);
  }

  const localConst = analysis.constantsByName.get(word);
  if (localConst) {
    return markdownHover(formatConstHover(localConst, analysis.unitName), range);
  }

  for (const job of analysis.jobs) {
    if (job.token === token) {
      return markdownHover(`\`\`\`runelle\n${job.signature}\n${job.limitsText}\n\`\`\`\n\nResource-bounded Runelle host job.`, range);
    }
  }

  // 7. Imported functions used in expressions
  const imp = analysis.importsByName.get(word);
  if (imp) {
    const md = resolveImportedFunctionHover(imp.moduleName, imp.symbolName, workspaceAnalyses, stdlibCatalog);
    if (md) return markdownHover(md, range);
    return markdownHover(`\`\`\`runelle\n${imp.keyword} ${imp.moduleName}.${imp.symbolName}\n\`\`\`\n\nImported function from module \`${imp.moduleName}\`.`, range);
  }

  // 7b. Direct stdlib/stage4/* export call (Stage-4 concatenated --lib convention)
  if ((analysis.isStage4 && !analysis.isStage6) || (next?.word === '(' && !STAGE6_BUILTIN_DOCS[word])) {
    const s4Exp = findStage4Export(word);
    if (s4Exp) {
      ensureStage4Effects();
      return markdownHover(
        formatFnHover(s4Exp, {
          moduleName: s4Exp.moduleName,
          moduleFile: s4Exp.moduleFile,
          extraDoc: s4Exp.doc,
          effects: s4Exp.effects,
        }),
        range,
      );
    }
  }

  // 8. Stage-6 intrinsics (`ptr_*`, `v2f64_*`, `v4f32_*`, scalar casts) & `r6_*` runtime functions
  if (STAGE6_BUILTIN_DOCS[word]) {
    const b = STAGE6_BUILTIN_DOCS[word];
    const parts = [`\`\`\`runelle\n${b.signature}\n\`\`\``, b.summary];
    if (b.detail) parts.push(b.detail);
    if (word.startsWith('r6_')) {
      try {
        const eff = getEffectCheck().classifyExternSymbol(word, null);
        if (eff && eff.known) {
          parts.push(formatEffectsBlock({
            pure: false,
            declaredCapabilities: null,
            inferredCapabilities: eff.caps || [],
            inferredFaults: eff.faults || [],
          }));
        }
      } catch {
        // Ignore effect classifier error in hover
      }
    }
    return markdownHover(parts.join('\n\n'), range);
  }

  // 9. Built-in types
  if (TYPE_DOCS[word]) {
    return markdownHover(`\`\`\`runelle\n(type) ${word}\n\`\`\`\n\n${TYPE_DOCS[word]}`, range);
  }

  // 10. Built-in operators & scalar/byte primitives
  if (BUILTIN_DOCS[word]) {
    const b = BUILTIN_DOCS[word];
    return markdownHover(`\`\`\`runelle\n${b.signature}\n\`\`\`\n\n${b.summary}\n\n${b.detail}`, range);
  }

  // 11. Language keywords (standard <-> spell cross-references)
  if (KEYWORD_DOCS[word]) {
    return markdownHover(formatKeywordHover(word), range);
  }

  return null;
}

module.exports = { provideHover };
