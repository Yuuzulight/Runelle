'use strict';

const { parse } = require('../../runelle/pure');

const MOD_HEADER_RE = /^[ \t\r\n]*(?:module|domain)\s+([A-Za-z_]\w*)/;

function extractModuleName(text) {
  if (typeof text !== 'string') return null;
  const match = MOD_HEADER_RE.exec(text);
  return match ? match[1] : null;
}

// The linker checks every declaration before resolving the requested
// export. Only the missing synthetic export means this module passed.
function checkModule(name, source, deps) {
  let probe = '__lsp_probe';
  while (source.includes(probe)) probe += '_';
  const ref = name + '.' + probe;
  try {
    parse('program import ' + ref + ' return 0', [source, ...deps.map(doc => doc.text)]);
  } catch (error) {
    if (error?.detail?.code !== 'MissingExport' || error.detail.reference !== ref) throw error;
  }
}

module.exports = { checkModule, extractModuleName };
