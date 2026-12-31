'use strict';

const {
  KEYWORD_DOCS,
  BUILTIN_DOCS,
  TYPE_DOCS,
} = require('./stdlib-catalog');
const {
  BUILTIN_OPS,
  COLLECTION_METHODS,
  findEnclosingScope,
  inferReceiverType,
} = require('./analyzer');

const CompletionItemKind = Object.freeze({
  Method: 2,
  Function: 3,
  Field: 5,
  Variable: 6,
  Class: 7,
  Interface: 8,
  Module: 9,
  Enum: 13,
  Keyword: 14,
  EnumMember: 20,
  Constant: 21,
  Struct: 22,
  TypeParameter: 25,
});

const HOST_OP_BY_TYPE = Object.freeze({
  'Host.Read<Text>': { name: 'read', detail: '(max = <Bytes>) -> Owned<PrivateText>' },
  'Host.Read<Snapshot>': { name: 'snapshot', detail: '(max = <Bytes>) -> Owned<PrivateText>' },
  'Host.Transform<Compare>': { name: 'compare', detail: '(&snap, &text, max = <tok>) -> Owned<PrivateText>' },
  'Host.Notify<Completion>': { name: 'cue', detail: '(Completion) -> void' },
});

const SPELL_PRIORITY_KEYWORDS = [
  'art', 'form', 'element', 'aspect', 'rune', 'bind', 'mut', 'set', 'grant', 'access', 'geis',
  'generate', 'invoke', 'ensures', 'release', 'export', 'extern', 'incantation', 'return', 'if',
  'else', 'while', 'break', 'continue', 'match', 'repeat', 'ward', 'weave', 'trait', 'collection',
  'for', 'authority', 'true', 'false', 'result',
];

const STANDARD_PRIORITY_KEYWORDS = [
  'fn', 'struct', 'enum', 'const', 'let', 'mut', 'set', 'export', 'extern', 'kernel', 'import', 'impl',
  'trait', 'requires', 'ensures', 'geis', 'collection', 'return', 'if',
  'else', 'while', 'break', 'continue', 'match', 'repeat', 'for', 'drop', 'true', 'false', 'result',
];

const EFFECT_PRAGMAS = Object.freeze([
  { label: '//@needs', detail: 'Declare allowed runtime capabilities' },
  { label: '//@pure', detail: 'Assert zero transitive runtime capabilities' },
  { label: '//@fails', detail: 'Declare allowed trap/fault classes' },
  { label: '//@invokes', detail: 'Spell alias for //@needs' },
  { label: '//@still', detail: 'Spell alias for //@pure' },
  { label: '//@faults', detail: 'Spell alias for //@fails' },
]);

const EFFECT_CAPABILITIES = Object.freeze([
  'clock', 'env', 'fs', 'heap', 'io', 'media', 'net', 'proc', 'thread',
]);

const EFFECT_FAULTS = Object.freeze([
  'abort', 'bounds', 'div0', 'geis', 'io', 'overflow',
]);

const HEADER_KEYWORDS = [
  'program', 'system', 'module', 'domain', 'job',
];

function mdDoc(value) {
  return { kind: 'markdown', value };
}

function getLineBeforeCursor(text, position) {
  const lines = text.split(/\r?\n/);
  const line = lines[position.line] ?? '';
  return line.slice(0, Math.min(position.character, line.length));
}

function findDotTokenBeforeOffset(codeTokens, dotOffset) {
  for (let i = codeTokens.length - 1; i >= 0; i--) {
    if (codeTokens[i].offset === dotOffset && codeTokens[i].word === '.') return i;
    if (codeTokens[i].offset < dotOffset) break;
  }
  return -1;
}

function filterByPrefix(items, prefix) {
  if (!prefix) return items;
  const lower = prefix.toLowerCase();
  return items.filter(item => {
    const label = item.label.toLowerCase();
    const filterText = (item.filterText || '').toLowerCase();
    return label.startsWith(lower) || label.includes(lower) || filterText.includes(lower);
  });
}

function provideCompletion(analysis, position, workspaceAnalyses, stdlibCatalog) {
  if (!analysis || !position || !Number.isInteger(position.line) || !Number.isInteger(position.character)) {
    return { isIncomplete: false, items: [] };
  }

  const lineBefore = getLineBeforeCursor(analysis.text, position);

  // 0. Effect pragma completion inside `//@...` comments
  const pragmaCapMatch = /^\s*\/\/@(needs|invokes)\s+(?:[a-z,\s]*?[,\s])?([a-z]*)$/.exec(lineBefore);
  if (pragmaCapMatch) {
    const prefix = pragmaCapMatch[2] || '';
    const items = EFFECT_CAPABILITIES.map(cap => ({
      label: cap,
      kind: CompletionItemKind.Constant,
      detail: `capability (${pragmaCapMatch[1]})`,
      sortText: '0_' + cap,
    }));
    return { isIncomplete: false, items: filterByPrefix(items, prefix) };
  }
  const pragmaFaultMatch = /^\s*\/\/@(fails|faults)\s+(?:[a-z0-9,\s]*?[,\s])?([a-z0-9]*)$/.exec(lineBefore);
  if (pragmaFaultMatch) {
    const prefix = pragmaFaultMatch[2] || '';
    const items = EFFECT_FAULTS.map(fault => ({
      label: fault,
      kind: CompletionItemKind.Constant,
      detail: `fault class (${pragmaFaultMatch[1]})`,
      sortText: '0_' + fault,
    }));
    return { isIncomplete: false, items: filterByPrefix(items, prefix) };
  }
  const pragmaNameMatch = /^\s*(\/\/@[a-z]*)$/.exec(lineBefore);
  if (pragmaNameMatch) {
    const prefix = pragmaNameMatch[1];
    const items = EFFECT_PRAGMAS.map(p => ({
      label: p.label,
      kind: CompletionItemKind.Keyword,
      detail: p.detail,
      documentation: KEYWORD_DOCS[p.label] ? mdDoc(`${KEYWORD_DOCS[p.label].summary}\n\n${KEYWORD_DOCS[p.label].detail}`) : undefined,
      sortText: '0_' + p.label,
    }));
    return { isIncomplete: false, items: filterByPrefix(items, prefix) };
  }

  // Do not complete inside ordinary line comments
  if (/\/\//.test(lineBefore)) {
    const commentIdx = lineBefore.indexOf('//');
    const quoteCount = (lineBefore.slice(0, commentIdx).match(/"/g) || []).length;
    if (quoteCount % 2 === 0) {
      return { isIncomplete: false, items: [] };
    }
  }

  // 1. Import / access symbol completion: `import mod.` or `access mod.pref`
  const importSymMatch = /^\s*(?:import|access)\s+([A-Za-z_]\w*)\s*\.\s*([A-Za-z_]\w*)?$/.exec(lineBefore);
  if (importSymMatch) {
    const modName = importSymMatch[1];
    const prefix = importSymMatch[2] || '';
    const items = [];
    const seen = new Set();

    // Workspace open module takes precedence
    if (workspaceAnalyses) {
      for (const a of workspaceAnalyses.values()) {
        if ((a.unitKind === 'module' || a.unitKind === 'domain') && a.unitName === modName) {
          for (const fn of a.functions) {
            if (!fn.exported || seen.has(fn.name)) continue;
            seen.add(fn.name);
            items.push({
              label: fn.name,
              kind: CompletionItemKind.Function,
              detail: fn.signature,
              documentation: mdDoc(`Exported from workspace ${a.unitKind} \`${modName}\`.`),
              sortText: '0_' + fn.name,
            });
          }
        }
      }
    }

    // Stdlib module exports (both 9 core and 20 stdlib/stage4/*)
    const stdMod = stdlibCatalog?.get(modName);
    if (stdMod) {
      for (const exp of stdMod.exports.values()) {
        if (seen.has(exp.name)) continue;
        seen.add(exp.name);
        const capTag = exp.effects?.inferredCapabilities?.length
          ? ` [needs: ${exp.effects.inferredCapabilities.join(', ')}]`
          : '';
        items.push({
          label: exp.name,
          kind: CompletionItemKind.Function,
          detail: `${exp.signature} (${stdMod.file})${capTag}`,
          documentation: mdDoc(`\`\`\`runelle\n${exp.signature}\n\`\`\`\n\n${exp.doc}`),
          sortText: '0_' + exp.name,
        });
      }
    }

    return { isIncomplete: false, items: filterByPrefix(items, prefix) };
  }

  // 2. Import / access module completion: `import ` or `access std...`
  const importModMatch = /^\s*(?:import|access)\s+([A-Za-z0-9_./-]*)?$/.exec(lineBefore);
  if (importModMatch) {
    const prefix = importModMatch[1] || '';
    const items = [];
    const seen = new Set();

    if (workspaceAnalyses) {
      for (const a of workspaceAnalyses.values()) {
        if ((a.unitKind === 'module' || a.unitKind === 'domain') && a.unitName && a.uri !== analysis.uri && !seen.has(a.unitName)) {
          seen.add(a.unitName);
          const expNames = a.functions.filter(f => f.exported).map(f => f.name);
          items.push({
            label: a.unitName,
            kind: CompletionItemKind.Module,
            detail: `workspace ${a.unitKind} (${expNames.length} exports)`,
            documentation: mdDoc(`Workspace ${a.unitKind} \`${a.unitName}\`\n\nExports: ${expNames.map(n => `\`${n}\``).join(', ') || '_none_'}`),
            sortText: '0_' + a.unitName,
          });
        }
      }
    }

    if (stdlibCatalog) {
      for (const mod of stdlibCatalog.values()) {
        if (seen.has(mod.name)) continue;
        seen.add(mod.name);
        const expNames = [...mod.exports.keys()];
        const capLine = mod.capabilities?.length
          ? `\n\nCapabilities: ${mod.capabilities.map(c => `\`${c}\``).join(', ')}`
          : '';
        items.push({
          label: mod.name,
          kind: CompletionItemKind.Module,
          detail: mod.file,
          filterText: `${mod.name} ${mod.file}`,
          documentation: mdDoc(`**\`${mod.file}\`**\n\n${mod.summary}${capLine}\n\nExports (${expNames.length}): ${expNames.slice(0, 8).map(n => `\`${n}\``).join(', ')}${expNames.length > 8 ? ', …' : ''}`),
          sortText: '1_' + mod.name,
        });
      }
    }

    return { isIncomplete: false, items: filterByPrefix(items, prefix) };
  }

  // 3. Dot member completion: `hero.` or `wand.core.` or `Kind.` or `items.`
  const dotMatch = /\.([A-Za-z_]\w*)?$/.exec(lineBefore);
  if (dotMatch) {
    const prefix = dotMatch[1] || '';
    const lineStart = analysis.lineStarts[position.line] ?? 0;
    const dotChar = lineBefore.length - dotMatch[0].length;
    const dotOffset = lineStart + dotChar;
    const dotIdx = findDotTokenBeforeOffset(analysis.codeTokens, dotOffset);
    const scope = findEnclosingScope(analysis, position);
    const recvType = dotIdx >= 0 ? inferReceiverType(analysis, analysis.codeTokens, dotIdx, scope) : null;

    if (recvType) {
      const items = [];
      if (recvType.startsWith('enum:')) {
        const en = analysis.enumsByName.get(recvType.slice(5));
        if (en) {
          for (const v of en.variants) {
            items.push({
              label: v.name,
              kind: CompletionItemKind.EnumMember,
              detail: v.payloadType ? `${en.name}.${v.name}(${v.payloadType})` : `${en.name}.${v.name}`,
              sortText: '0_' + v.name,
            });
          }
        }
        return { isIncomplete: false, items: filterByPrefix(items, prefix) };
      }

      if (recvType.startsWith('trait:')) {
        const tr = analysis.traitsByName.get(recvType.slice(6));
        if (tr && tr.methodName) {
          items.push({
            label: tr.methodName,
            kind: CompletionItemKind.Method,
            detail: `(Self, Self) -> Bool`,
            documentation: mdDoc(`Trait method of \`${tr.name}\`.`),
            sortText: '0_' + tr.methodName,
          });
        }
        return { isIncomplete: false, items: filterByPrefix(items, prefix) };
      }

      const st = analysis.structsByName.get(recvType);
      if (st) {
        for (const f of st.fields) {
          items.push({
            label: f.name,
            kind: CompletionItemKind.Field,
            detail: `${f.type} (field of ${st.name})`,
            documentation: mdDoc(`\`\`\`runelle\n${st.name}.${f.name}: ${f.type}\n\`\`\``),
            sortText: '0_' + f.name,
          });
        }
        return { isIncomplete: false, items: filterByPrefix(items, prefix) };
      }

      const col = analysis.collectionsByName.get(recvType);
      if (col) {
        for (const m of COLLECTION_METHODS) {
          const doc = BUILTIN_DOCS[m];
          items.push({
            label: m,
            kind: CompletionItemKind.Method,
            detail: doc?.signature || m,
            documentation: doc ? mdDoc(`${doc.summary}\n\n${doc.detail}`) : undefined,
            sortText: '0_' + m,
          });
        }
        return { isIncomplete: false, items: filterByPrefix(items, prefix) };
      }

      const hostOp = HOST_OP_BY_TYPE[recvType];
      if (hostOp) {
        items.push({
          label: hostOp.name,
          kind: CompletionItemKind.Method,
          detail: hostOp.detail,
          documentation: mdDoc(`Host capability operation on \`${recvType}\`.`),
          sortText: '0_' + hostOp.name,
        });
        return { isIncomplete: false, items: filterByPrefix(items, prefix) };
      }
    }
    return { isIncomplete: false, items: [] };
  }

  // 4. Type position after `:` or `->`
  const typePosMatch = /(?::|->)\s*([A-Za-z_]\w*)?$/.exec(lineBefore);
  if (typePosMatch) {
    const prefix = typePosMatch[1] || '';
    const items = [];
    const scope = findEnclosingScope(analysis, position);

    if (scope?.genericParams?.length) {
      for (const gp of scope.genericParams) {
        items.push({
          label: gp,
          kind: CompletionItemKind.TypeParameter,
          detail: `type parameter of ${scope.name}`,
          sortText: '0_' + gp,
        });
      }
    } else if (scope?.genericParam) {
      items.push({
        label: scope.genericParam,
        kind: CompletionItemKind.TypeParameter,
        detail: `type parameter of ${scope.name}`,
        sortText: '0_' + scope.genericParam,
      });
    }
    for (const st of analysis.structs) {
      items.push({
        label: st.name,
        kind: CompletionItemKind.Struct,
        detail: st.signature,
        sortText: '0_' + st.name,
      });
    }
    for (const en of analysis.enums) {
      items.push({
        label: en.name,
        kind: CompletionItemKind.Enum,
        detail: en.signature,
        sortText: '0_' + en.name,
      });
    }
    for (const col of analysis.collections) {
      items.push({
        label: col.name,
        kind: CompletionItemKind.Class,
        detail: col.signature,
        sortText: '0_' + col.name,
      });
    }
    for (const tr of analysis.traits) {
      items.push({
        label: tr.name,
        kind: CompletionItemKind.Interface,
        detail: tr.signature,
        sortText: '1_' + tr.name,
      });
    }
    const coreTypes = ['Int', 'Bool'];
    if (analysis.hasInput) coreTypes.push('Bytes');
    if (analysis.hasStrings) coreTypes.push('String');
    if (analysis.isStage4) coreTypes.push('Option', 'Result', 'Fn', 'i32', 'u32', 'f32', 'LaneI32', 'LaneF32');
    if (analysis.unitKind === 'job') coreTypes.push('Owned', 'PrivateText', 'Result', 'Fault', 'Host');
    for (const t of coreTypes) {
      items.push({
        label: t,
        kind: CompletionItemKind.Class,
        detail: 'built-in type',
        documentation: TYPE_DOCS[t] ? mdDoc(TYPE_DOCS[t]) : undefined,
        sortText: '1_' + t,
      });
    }
    return { isIncomplete: false, items: filterByPrefix(items, prefix) };
  }

  // 5. General completion: in-scope symbols + dialect-prioritized keywords + builtins (+ stage4 exports)
  const prefixMatch = /([A-Za-z_]\w*)$/.exec(lineBefore);
  const prefix = prefixMatch ? prefixMatch[1] : '';
  const items = [];
  const seen = new Set();
  const add = item => {
    if (seen.has(item.label)) return;
    seen.add(item.label);
    items.push(item);
  };

  // Empty/header line: prioritize unit headers
  if (analysis.unitKind === 'unknown' && position.line === 0) {
    for (const kw of HEADER_KEYWORDS) {
      const doc = KEYWORD_DOCS[kw];
      add({
        label: kw,
        kind: CompletionItemKind.Keyword,
        detail: doc ? `${doc.dialect} ${doc.category}` : 'keyword',
        documentation: doc ? mdDoc(`${doc.summary}\n\n${doc.detail}`) : undefined,
        sortText: '0_' + kw,
      });
    }
  }

  // 5a. Enclosing scope parameters, locals, match bindings
  const scope = findEnclosingScope(analysis, position);
  if (scope) {
    if (scope.params) {
      for (const p of scope.params) {
        add({
          label: p.name,
          kind: CompletionItemKind.Variable,
          detail: `(parameter) ${p.name}: ${p.type}`,
          sortText: '0_0_' + p.name,
        });
      }
    }
    if (scope.bindings) {
      for (const b of scope.bindings) {
        add({
          label: b.name,
          kind: CompletionItemKind.Variable,
          detail: `(${b.keyword}${b.mutable ? ' mut' : ''}) ${b.name}: ${b.type}`,
          sortText: '0_0_' + b.name,
        });
      }
    }
    if (scope.matchBindings) {
      for (const mb of scope.matchBindings) {
        add({
          label: mb.name,
          kind: CompletionItemKind.Variable,
          detail: `(match binding) ${mb.name}: ${mb.type}`,
          sortText: '0_0_' + mb.name,
        });
      }
    }
  }

  // 5b. Constants / runes
  for (const c of analysis.constants) {
    add({
      label: c.name,
      kind: CompletionItemKind.Constant,
      detail: `${c.type} = ${c.valueText}`,
      documentation: mdDoc(`\`\`\`runelle\n${c.signature}\n\`\`\``),
      sortText: '0_1_' + c.name,
    });
  }

  // 5c. Local functions / arts / weaves / externs
  for (const fn of [...analysis.functions, ...analysis.weaves, ...(analysis.externs || [])]) {
    add({
      label: fn.name,
      kind: CompletionItemKind.Function,
      detail: fn.signature,
      documentation: mdDoc(`\`\`\`runelle\n${fn.signature}\n\`\`\``),
      sortText: '0_2_' + fn.name,
    });
  }

  // 5d. Imported functions
  for (const imp of analysis.imports) {
    const stdExp = stdlibCatalog?.get(imp.moduleName)?.exports.get(imp.symbolName);
    add({
      label: imp.symbolName,
      kind: CompletionItemKind.Function,
      detail: stdExp ? stdExp.signature : `imported from ${imp.moduleName}`,
      documentation: stdExp ? mdDoc(`\`\`\`runelle\n${stdExp.signature}\n\`\`\`\n\n${stdExp.doc}`) : undefined,
      sortText: '0_2_' + imp.symbolName,
    });
  }

  // 5e. Structs / forms, enums / elements / aspects, collections, traits
  for (const st of analysis.structs) {
    add({
      label: st.name,
      kind: CompletionItemKind.Struct,
      detail: st.signature,
      sortText: '0_3_' + st.name,
    });
  }
  for (const en of analysis.enums) {
    add({
      label: en.name,
      kind: CompletionItemKind.Enum,
      detail: en.signature,
      sortText: '0_3_' + en.name,
    });
  }
  for (const col of analysis.collections) {
    add({
      label: col.name,
      kind: CompletionItemKind.Class,
      detail: col.signature,
      sortText: '0_3_' + col.name,
    });
  }
  for (const tr of analysis.traits) {
    add({
      label: tr.name,
      kind: CompletionItemKind.Interface,
      detail: tr.signature,
      sortText: '0_3_' + tr.name,
    });
  }

  // 5f. Dialect-prioritized keywords
  const primaryKeywords = analysis.dialect === 'spell' ? SPELL_PRIORITY_KEYWORDS : STANDARD_PRIORITY_KEYWORDS;
  for (let idx = 0; idx < primaryKeywords.length; idx++) {
    const kw = primaryKeywords[idx];
    const doc = KEYWORD_DOCS[kw];
    const xRef = doc?.counterpart ? ` (↔ ${doc.counterpart})` : '';
    add({
      label: kw,
      kind: CompletionItemKind.Keyword,
      detail: `${doc ? doc.category : 'keyword'}${xRef}`,
      documentation: doc ? mdDoc(`${doc.summary}\n\n${doc.detail}`) : undefined,
      sortText: `1_${String(idx).padStart(2, '0')}_${kw}`,
    });
  }

  // 5g. Stage-4 stdlib exports (direct call convention without explicit `import`)
  if (analysis.isStage4 && stdlibCatalog) {
    for (const mod of stdlibCatalog.values()) {
      if (mod.tier !== 'stage4') continue;
      const capTag = mod.capabilities?.length ? ` [${mod.capabilities.join(', ')}]` : '';
      for (const exp of mod.exports.values()) {
        add({
          label: exp.name,
          kind: CompletionItemKind.Function,
          detail: `${exp.signature} (${mod.file})${capTag}`,
          filterText: `${exp.name} ${mod.name}`,
          documentation: mdDoc(`\`\`\`runelle\n${exp.signature}\n\`\`\`\n\n${exp.doc}`),
          sortText: '1_s4_' + exp.name,
        });
      }
    }
  }

  // 5h. Built-in operators & byte primitives
  const builtins = [...BUILTIN_OPS];
  if (analysis.hasInput) builtins.push('input', 'length', 'byte');
  for (const op of builtins) {
    const doc = BUILTIN_DOCS[op];
    add({
      label: op,
      kind: CompletionItemKind.Function,
      detail: doc?.signature || op,
      documentation: doc ? mdDoc(`${doc.summary}\n\n${doc.detail}`) : undefined,
      sortText: '2_' + op,
    });
  }

  return { isIncomplete: false, items: filterByPrefix(items, prefix) };
}

module.exports = { CompletionItemKind, provideCompletion };
