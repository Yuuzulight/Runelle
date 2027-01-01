'use strict';

const {
  makeRange,
  tokenRange,
  posCompare,
  findCodeTokenAtPosition,
} = require('./analyzer');

const SPELL_TO_STANDARD = Object.freeze({
  system: 'program',
  spell: 'program',
  domain: 'module',
  art: 'fn',
  form: 'struct',
  element: 'enum',
  foundation: 'service',
  channel: 'provide',
  anchor: 'tether',
  manifest: 'export',
  rune: 'const',
  bind: 'let',
  access: 'import',
  grant: 'impl',
  geis: 'requires',
  ward: 'geis',
  release: 'drop',
});

const STANDARD_TO_SPELL = Object.freeze({
  program: 'system',
  module: 'domain',
  fn: 'art',
  struct: 'form',
  enum: 'element',
  service: 'foundation',
  provide: 'channel',
  tether: 'anchor',
  const: 'rune',
  let: 'bind',
  import: 'access',
  impl: 'grant',
  requires: 'geis',
  drop: 'release',
});

function rangesOverlap(a, b) {
  return posCompare(a.start, b.end) <= 0 && posCompare(b.start, a.end) <= 0;
}

function provideCodeActions(uri, analysis, range, context, workspaceAnalyses) {
  if (!analysis || !range) return [];
  const actions = [];
  const seenTitles = new Set();
  const addAction = action => {
    if (seenTitles.has(action.title)) return;
    seenTitles.add(action.title);
    actions.push(action);
  };

  const diagnostics = Array.isArray(context?.diagnostics) ? context.diagnostics : [];

  // 1. Diagnostic-driven quick fixes
  for (const diag of diagnostics) {
    const code = diag?.code;

    // 1a. PrivateExport -> add `export ` to target module declaration
    if (code === 'PrivateExport') {
      const refMatch = /([A-Za-z_]\w*)\.([A-Za-z_]\w*)/.exec(diag.message || '');
      let modName = refMatch?.[1];
      let symName = refMatch?.[2];
      if (!modName) {
        const imp = analysis.imports.find(im => rangesOverlap(im.range, diag.range || range));
        if (imp) { modName = imp.moduleName; symName = imp.symbolName; }
      }
      if (modName && symName && workspaceAnalyses) {
        for (const [modUri, modAnalysis] of workspaceAnalyses.entries()) {
          if ((modAnalysis.unitKind === 'module' || modAnalysis.unitKind === 'domain') && modAnalysis.unitName === modName) {
            const targetFn = modAnalysis.functionsByName.get(symName);
            if (targetFn && !targetFn.exported && targetFn.keywordToken) {
              const insPos = {
                line: targetFn.keywordToken.line,
                character: targetFn.keywordToken.character,
              };
              addAction({
                title: `Add 'export' to '${symName}' in ${modAnalysis.unitKind} '${modName}'`,
                kind: 'quickfix',
                diagnostics: [diag],
                isPreferred: true,
                edit: {
                  changes: {
                    [modUri]: [{ range: { start: insPos, end: insPos }, newText: 'export ' }],
                  },
                },
              });
            }
          }
        }
      }
    }

    // 1b. Spell dialect using `requires` (Reserved diagnostic) -> replace with `geis`
    if (analysis.dialect === 'spell' && (code === 'Reserved' || code === 'Syntax')) {
      for (const tok of analysis.codeTokens) {
        if (tok.word === 'requires' && rangesOverlap(tokenRange(tok), diag.range || range)) {
          addAction({
            title: "Replace 'requires' with spell contract keyword 'geis'",
            kind: 'quickfix',
            diagnostics: [diag],
            isPreferred: true,
            edit: {
              changes: {
                [uri]: [{ range: tokenRange(tok), newText: 'geis' }],
              },
            },
          });
        }
      }
    }

    // 1c. Standard dialect using spell keywords (Syntax diagnostic) -> convert keyword OR switch header
    if (analysis.dialect === 'standard' && code === 'Syntax') {
      for (const tok of analysis.codeTokens) {
        if (Object.hasOwn(SPELL_TO_STANDARD, tok.word) && rangesOverlap(tokenRange(tok), diag.range || range)) {
          const stdWord = SPELL_TO_STANDARD[tok.word];
          addAction({
            title: `Replace spell keyword '${tok.word}' with standard '${stdWord}'`,
            kind: 'quickfix',
            diagnostics: [diag],
            isPreferred: true,
            edit: {
              changes: {
                [uri]: [{ range: tokenRange(tok), newText: stdWord }],
              },
            },
          });
          if (analysis.headerToken && Object.hasOwn(STANDARD_TO_SPELL, analysis.headerToken.word)) {
            const spellHeader = STANDARD_TO_SPELL[analysis.headerToken.word];
            addAction({
              title: `Switch unit header '${analysis.headerToken.word}' to spell dialect '${spellHeader}'`,
              kind: 'quickfix',
              diagnostics: [diag],
              edit: {
                changes: {
                  [uri]: [{ range: tokenRange(analysis.headerToken), newText: spellHeader }],
                },
              },
            });
          }
        }
      }
    }

    // 1d. String literal present without `strings` header capability -> insert ` strings`
    if (code === 'Syntax' && !analysis.hasStrings &&
        ['program', 'system', 'module', 'domain'].includes(analysis.unitKind) &&
        analysis.codeTokens.some(t => t.kind === 'string')) {
      const anchor = analysis.unitNameToken || analysis.headerToken;
      if (anchor) {
        const insPos = { line: anchor.line, character: anchor.endCharacter };
        addAction({
          title: "Add 'strings' capability to unit header",
          kind: 'quickfix',
          diagnostics: [diag],
          edit: {
            changes: {
              [uri]: [{ range: { start: insPos, end: insPos }, newText: ' strings' }],
            },
          },
        });
      }
    }

    // 1e. Stage-4 effect verification Quick Fixes (`PureViolation`, `UndeclaredCapability`, `UndeclaredFault`)
    if (code === 'PureViolation' || code === 'UndeclaredCapability' || code === 'UndeclaredFault') {
      const lines = analysis.text.split(/\r?\n/);
      const data = diag.data || {};
      const fnName = data.functionName || /'([A-Za-z_]\w*)'/.exec(diag.message || '')?.[1] || '';
      const fnDecl = fnName ? analysis.functionsByName.get(fnName) : null;
      const declLine = Number.isInteger(data.declLine)
        ? data.declLine
        : fnDecl
          ? (fnDecl.kernelKeywordToken || fnDecl.keywordToken || fnDecl.token).line
          : (diag.range?.start?.line ?? 0);
      const lineText = lines[declLine] || '';
      const indent = (/^[ \t]*/.exec(lineText) || [''])[0];

      // Find contiguous comment/pragma lines immediately above declLine
      const findPragmaAbove = names => {
        for (let ln = declLine - 1; ln >= 0; ln--) {
          const raw = lines[ln] || '';
          const trimmed = raw.trim();
          if (!trimmed) continue;
          const m = /^([ \t]*)(\/\/@([a-z]+))\b(.*)$/.exec(raw);
          if (m && names.includes(m[3])) {
            return { line: ln, indent: m[1], tag: m[2], name: m[3], rest: m[4], raw };
          }
          if (!trimmed.startsWith('//')) break;
        }
        return null;
      };

      if (code === 'PureViolation' || code === 'UndeclaredCapability') {
        const cap = data.missingCapability ||
          /capability '([a-z]+)'/.exec(diag.message || '')?.[1];
        if (cap) {
          const needsPragma = findPragmaAbove(['needs', 'invokes']);
          const purePragma = findPragmaAbove(['pure', 'still']);
          if (needsPragma) {
            const existing = needsPragma.rest.split(/[,\s]+/).map(s => s.trim()).filter(Boolean);
            if (!existing.includes(cap)) {
              const sep = existing.length > 0 ? ', ' : ' ';
              const endChar = needsPragma.raw.length;
              addAction({
                title: `Add '${cap}' to ${needsPragma.tag} on '${fnName || 'function'}'`,
                kind: 'quickfix',
                diagnostics: [diag],
                isPreferred: true,
                edit: {
                  changes: {
                    [uri]: [{
                      range: makeRange(needsPragma.line, endChar, needsPragma.line, endChar),
                      newText: `${sep}${cap}`,
                    }],
                  },
                },
              });
            }
          } else if (purePragma && code === 'PureViolation') {
            const replacement = `${purePragma.indent}${purePragma.name === 'still' ? '//@invokes' : '//@needs'} ${cap}`;
            addAction({
              title: `Replace '${purePragma.tag}' with '//@needs ${cap}' on '${fnName || 'function'}'`,
              kind: 'quickfix',
              diagnostics: [diag],
              isPreferred: true,
              edit: {
                changes: {
                  [uri]: [{
                    range: makeRange(purePragma.line, 0, purePragma.line, purePragma.raw.length),
                    newText: replacement,
                  }],
                },
              },
            });
          } else {
            const pragmaTag = analysis.dialect === 'spell' ? '//@invokes' : '//@needs';
            addAction({
              title: `Insert '${pragmaTag} ${cap}' on '${fnName || 'function'}'`,
              kind: 'quickfix',
              diagnostics: [diag],
              isPreferred: true,
              edit: {
                changes: {
                  [uri]: [{
                    range: makeRange(declLine, 0, declLine, 0),
                    newText: `${indent}${pragmaTag} ${cap}\n`,
                  }],
                },
              },
            });
          }
        }
      } else if (code === 'UndeclaredFault') {
        const fault = data.missingFault ||
          /fault '([a-z0-9]+)'/.exec(diag.message || '')?.[1];
        if (fault) {
          const failsPragma = findPragmaAbove(['fails', 'faults']);
          if (failsPragma) {
            const existing = failsPragma.rest.split(/[,\s]+/).map(s => s.trim()).filter(Boolean);
            if (!existing.includes(fault)) {
              const sep = existing.length > 0 ? ', ' : ' ';
              const endChar = failsPragma.raw.length;
              addAction({
                title: `Add '${fault}' to ${failsPragma.tag} on '${fnName || 'function'}'`,
                kind: 'quickfix',
                diagnostics: [diag],
                isPreferred: true,
                edit: {
                  changes: {
                    [uri]: [{
                      range: makeRange(failsPragma.line, endChar, failsPragma.line, endChar),
                      newText: `${sep}${fault}`,
                    }],
                  },
                },
              });
            }
          } else {
            const pragmaTag = analysis.dialect === 'spell' ? '//@faults' : '//@fails';
            addAction({
              title: `Insert '${pragmaTag} ${fault}' on '${fnName || 'function'}'`,
              kind: 'quickfix',
              diagnostics: [diag],
              isPreferred: true,
              edit: {
                changes: {
                  [uri]: [{
                    range: makeRange(declLine, 0, declLine, 0),
                    newText: `${indent}${pragmaTag} ${fault}\n`,
                  }],
                },
              },
            });
          }
        }
      }
    }
  }

  // 2. Cursor-level proactive quick-fixes & dialect hints (even before diagnostics arrive)
  const hit = findCodeTokenAtPosition(analysis.codeTokens, range.start);
  if (hit) {
    const tok = hit.token;
    // Proactive spell `requires` -> `geis` fix
    if (analysis.dialect === 'spell' && tok.word === 'requires') {
      addAction({
        title: "Replace 'requires' with spell contract keyword 'geis'",
        kind: 'quickfix',
        edit: {
          changes: { [uri]: [{ range: tokenRange(tok), newText: 'geis' }] },
        },
      });
    }

    // Proactive export action on private fn/art in module/domain
    if (analysis.unitKind === 'module' || analysis.unitKind === 'domain') {
      const fn = analysis.functions.find(f => !f.exported && (f.token === tok || f.keywordToken === tok));
      if (fn && fn.keywordToken) {
        const insPos = { line: fn.keywordToken.line, character: fn.keywordToken.character };
        addAction({
          title: `Export '${fn.name}' from ${analysis.unitKind} '${analysis.unitName || ''}'`,
          kind: 'refactor.rewrite',
          edit: {
            changes: { [uri]: [{ range: { start: insPos, end: insPos }, newText: 'export ' }] },
          },
        });
      }
    }

    // Contextual dialect hint when cursor is on a dialect keyword
    if (analysis.dialect === 'spell' && Object.hasOwn(SPELL_TO_STANDARD, tok.word) &&
        tok !== analysis.headerToken) {
      // Only offer for spell keyword in keyword position
      const isDeclKw = analysis.functions.some(f => f.keywordToken === tok || f.contracts.some(c => c.keywordToken === tok)) ||
        analysis.structs.some(s => s.keywordToken === tok) ||
        analysis.enums.some(e => e.keywordToken === tok) ||
        analysis.constants.some(c => c.keywordToken === tok) ||
        analysis.imports.some(im => im.keywordToken === tok) ||
        analysis.impls.some(im => im.keywordToken === tok);
      if (isDeclKw) {
        const stdWord = SPELL_TO_STANDARD[tok.word];
        addAction({
          title: `Dialect hint: spell '${tok.word}' corresponds to standard '${stdWord}'`,
          kind: 'refactor.rewrite',
          edit: {
            changes: {
              [uri]: [{ range: tokenRange(tok), newText: stdWord }],
            },
          },
        });
      }
    } else if (analysis.dialect === 'standard' && Object.hasOwn(STANDARD_TO_SPELL, tok.word) &&
        tok !== analysis.headerToken) {
      const isDeclKw = analysis.functions.some(f => f.keywordToken === tok || f.contracts.some(c => c.keywordToken === tok)) ||
        analysis.structs.some(s => s.keywordToken === tok) ||
        analysis.enums.some(e => e.keywordToken === tok) ||
        analysis.constants.some(c => c.keywordToken === tok) ||
        analysis.imports.some(im => im.keywordToken === tok) ||
        analysis.impls.some(im => im.keywordToken === tok);
      if (isDeclKw) {
        const spellWord = STANDARD_TO_SPELL[tok.word];
        addAction({
          title: `Dialect hint: standard '${tok.word}' corresponds to spell '${spellWord}'`,
          kind: 'refactor.rewrite',
          edit: {
            changes: {
              [uri]: [{ range: tokenRange(tok), newText: spellWord }],
            },
          },
        });
      }
    }
  }

  return actions;
}

module.exports = { provideCodeActions };
