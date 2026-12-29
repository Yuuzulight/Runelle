'use strict';

const { diagnoseDelimiters } = require('./index');
const { createDiagnosticReport } = require('../diagnostics');

async function main() {
  if (process.argv.length !== 2) {
    console.error('Usage: node tools/delimiters/stdin.js < source.runelle');
    process.exitCode = 2;
    return;
  }
  let source = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    source += chunk.slice(0, 8193 - source.length);
    if (source.length > 8192) break;
  }
  const findings = diagnoseDelimiters(source);
  console.log(createDiagnosticReport(findings));
  process.exitCode = findings.length ? 1 : 0;
}

main().catch(() => {
  console.error('Unable to check input.');
  process.exitCode = 2;
});
