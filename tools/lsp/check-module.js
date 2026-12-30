'use strict';

const { parse, parseForEditor } = require('../../runelle/pure');

const MOD_HEADER_RE = /^[ \t\r\n]*(?:module|domain)\s+([A-Za-z_]\w*)/;

function extractModuleName(text) {
  if (typeof text !== 'string') return null;
  const match = MOD_HEADER_RE.exec(text);
  return match ? match[1] : null;
}

// The linker checks every declaration before resolving the requested
// export. Only the missing synthetic export means this module passed.
function checkModule(name, source, deps, uses) {
  let probe = '__lsp_probe';
  while (source.includes(probe)) probe += '_';
  const ref = name + '.' + probe;
  try {
    const entry = 'program import ' + ref + ' return 0';
    const sources = [source, ...deps.map(doc => doc.text)];
    if (uses) parseForEditor(entry, sources, name, uses);
    else parse(entry, sources);
  } catch (error) {
    if (error?.detail?.code !== 'MissingExport' || error.detail.reference !== ref) throw error;
  }
}

module.exports = { checkModule, extractModuleName };
