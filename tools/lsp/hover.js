'use strict';

const {
  KEYWORD_DOCS,
  BUILTIN_DOCS,
  TYPE_DOCS,
} = require('./stdlib-catalog');
const {
  findTokenAtPosition,
  findCodeTokenAtPosition,
  findEnclosingScope,
  inferReceiverType,
  tokenRange,
} = require('./analyzer');

function markdownHover(md, range) {
  return {
    contents: {
      kind: 'markdown',
      value: md,
    },
    ...(range ? { range } : {}),
  };
}

function formatFnHover(fn, { moduleName, moduleFile, extraDoc } = {}) {
  const lines = ['```runelle', fn.signature];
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
  const dialectNote = en.keyword === 'element' ? 'Spell dialect `element` ↔ `enum`' : 'Tagged sum type `enum` ↔ `element`';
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
  if (wsMod) {
    const exported = wsMod.functions.filter(f => f.exported);
    const lines = [
      `\`\`\`runelle\n${wsMod.unitKind} ${wsMod.unitName}\n\`\`\``,
      stdMod ? `${stdMod.summary}\n\nSource: \`${stdMod.file}\`` : `Workspace ${wsMod.unitKind} \`${wsMod.unitName}\``,
    ];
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
  const stdExport = stdMod?.exports.get(symbolName);
  if (wsMod) {
    const fn = wsMod.functionsByName.get(symbolName);
    if (fn) {
      return formatFnHover(fn, {
        moduleName,
        moduleFile: stdMod?.file,
        extraDoc: stdExport?.doc,
      });
    }
  }
  if (stdExport) {
    return formatFnHover(stdExport, {
      moduleName: stdMod.name,
      moduleFile: stdMod.file,
      extraDoc: stdExport.doc,
    });
  }
  return null;
}

function provideHover(analysis, position, workspaceAnalyses, stdlibCatalog) {
  if (!analysis || !position) return null;

  // Ignore comments/strings/numbers
  const rawHit = findTokenAtPosition(analysis.tokens, position);
  if (!rawHit) return null;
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
  for (const fn of analysis.functions) {
    if (fn.keywordToken === token) return markdownHover(formatKeywordHover(word), range);
    for (const c of fn.contracts) {
      if (c.keywordToken === token) return markdownHover(formatKeywordHover(word), range);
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
  for (const c of analysis.constants) {
    if (c.keywordToken === token) return markdownHover(formatKeywordHover(word), range);
  }
  for (const imp of analysis.impls) {
    if (imp.keywordToken === token) return markdownHover(formatKeywordHover(word), range);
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

  // 4. Dot-member access (.field, .variant, .method)
  const scope = findEnclosingScope(analysis, position);
  if (prev?.word === '.') {
    const recvType = inferReceiverType(analysis, codeTokens, index - 1, scope);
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
      } else if (analysis.collectionsByName.has(recvType) && BUILTIN_DOCS[word]) {
        const b = BUILTIN_DOCS[word];
        return markdownHover(`\`\`\`runelle\n${b.signature}\n\`\`\`\n\n${b.summary}\n\n${b.detail}`, range);
      } else if (recvType.startsWith('Host.')) {
        return markdownHover(`\`\`\`runelle\n(host capability) ${recvType}.${word}\n\`\`\`\n\nGranted host operation on capability \`${recvType}\`.`, range);
      }
    }
    // Fallback: check if any struct has this field name
    if (BUILTIN_DOCS[word]) {
      const b = BUILTIN_DOCS[word];
      return markdownHover(`\`\`\`runelle\n${b.signature}\n\`\`\`\n\n${b.summary}\n\n${b.detail}`, range);
    }
  }

  // 5. Enclosing scope parameters, local bindings, match bindings, generic param
  if (scope) {
    if (scope.genericParam && word === scope.genericParam) {
      const bound = scope.genericBound ? `: ${scope.genericBound}` : '';
      return markdownHover(`\`\`\`runelle\n(type parameter) ${word}${bound}\n\`\`\`\n\nGeneric type parameter of \`${scope.name}\`.`, range);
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
      return markdownHover(`\`\`\`runelle\n(${binding.keyword}) ${binding.name}: ${binding.type}\n\`\`\`\n\nLinear owned binding in job \`${scope.name}\`.`, range);
    }
  }

  // 6. Local declarations (functions, structs, enums, collections, traits, constants, jobs)
  // For functions: match declaration token OR call/callback/weave-stage/impl-rhs usage
  const localFn = analysis.functionsByName.get(word);
  if (localFn) {
    const isDeclTok = localFn.token === token;
    const isCallOrRef = isDeclTok || next?.word === '(' || next?.word === '<' ||
      prev?.word === ',' || prev?.word === '=' || prev?.word === '->' || next?.word === '->' || next?.word === ';';
    if (isCallOrRef) {
      const stdMod = analysis.unitName ? stdlibCatalog?.get(analysis.unitName) : null;
      const stdExport = stdMod?.exports.get(word);
      return markdownHover(
        formatFnHover(localFn, {
          moduleName: analysis.unitKind === 'module' || analysis.unitKind === 'domain' ? analysis.unitName : null,
          moduleFile: stdMod?.file,
          extraDoc: stdExport?.doc,
        }),
        range,
      );
    }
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
    return markdownHover(`\`\`\`runelle\n${localTrait.signature}\n\`\`\`\n\nComparison trait defining \`${localTrait.methodName}(Self, Self) -> Bool\`.`, range);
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

  // 8. Built-in types
  if (TYPE_DOCS[word]) {
    return markdownHover(`\`\`\`runelle\n(type) ${word}\n\`\`\`\n\n${TYPE_DOCS[word]}`, range);
  }

  // 9. Built-in operators & scalar/byte primitives
  if (BUILTIN_DOCS[word]) {
    const b = BUILTIN_DOCS[word];
    return markdownHover(`\`\`\`runelle\n${b.signature}\n\`\`\`\n\n${b.summary}\n\n${b.detail}`, range);
  }

  // 10. Language keywords (standard <-> spell cross-references)
  if (KEYWORD_DOCS[word]) {
    return markdownHover(formatKeywordHover(word), range);
  }

  return null;
}

module.exports = { provideHover };
