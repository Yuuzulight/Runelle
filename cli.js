'use strict';

const fs = require('node:fs');
const { check } = require('./runelle/check');
const { createRunner } = require('./runelle');

function read(file, limit, binary = false) {
  const fd = fs.openSync(file, 'r');
  const bytes = Buffer.alloc(limit + 1);
  let n = 0;
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error('File');
    while (n < bytes.length) {
      const size = fs.readSync(fd, bytes, n, bytes.length - n);
      if (!size) break;
      n += size;
    }
  } finally { fs.closeSync(fd); }
  if (n === bytes.length) throw new Error(binary ? 'InputLimit' : 'Source');
  if (binary) return bytes.subarray(0,n);
  if (!require('node:buffer').isUtf8(bytes.subarray(0,n))) throw new Error('InvalidUtf8');
  return bytes.toString('utf8', 0, n);
}

async function main([mode, file, ...extra]) {
  if (mode === 'invoke') mode = 'run';
  if (mode === 'inspect') mode = 'check';
  if (mode === 'build' || (mode === 'native' && process.platform === 'darwin')) {
    if (!file || (mode === 'build' ? extra.length !== 1 || !extra[0] : extra.length !== 0))
      throw new Error('Usage: build FILE NEW_OUTPUT or native FILE');
    const app = require('./tools/macos/app');
    const source = read(file,32768);
    if (mode === 'build') return app.build(source,extra[0]);
    return console.log(app.native(source));
  }
  if (mode === 'run-modules' || mode === 'check-modules') {
    const { MAX_MODULES } = require('./runelle/modules');
    let inputPath;
    if (mode === 'run-modules' && extra[0] === '--input') {
      extra.shift();
      inputPath = extra.shift();
      if (!inputPath) throw new Error('Usage: run-modules ENTRY --input INPUT LIBRARY ...');
    }
    if (!file || !extra.length || extra.length > MAX_MODULES)
      throw new Error('Usage: node cli.js run-modules|check-modules ENTRY LIBRARY ... (1-16 libraries)');
    const pure = require('./runelle/pure');
    const source = read(file,32768);
    const sources = extra.map(path => read(path,32768));
    if (mode === 'run-modules') {
      if (inputPath && !pure.parse(source,sources).hasInput) throw new Error('UnexpectedInput');
      const input = inputPath ? read(inputPath,pure.MAX_BYTES,true) : undefined;
      return console.log(pure.run(source,input,sources));
    }
    pure.parse(source,sources);
    return console.log('OK');
  }
  if (!file || (mode === 'run' ? extra.length > 1 : extra.length !== Number(mode === 'replay')) ||
      !['native','check','run','verify','replay'].includes(mode))
    throw new Error('Usage: node cli.js check|verify|native FILE or run FILE [INPUT] or replay FILE EVIDENCE');
  const source = read(file,32768);
  if (mode === 'native') return console.log(require('./compiler/native').native(source));
  if (mode === 'verify' || mode === 'replay') {
    if (/^[ \t\r\n]*(?:module|domain)\b/.test(source)) throw new Error('UnsupportedModules');
    if (!/^[ \t\r\n]*(?:program|system)\b/.test(source)) throw new Error('UnsupportedJob');
    const report = mode === 'verify' ? require('./runelle/verify').verify(source)
      : require('./runelle/replay').replayReport(source, JSON.parse(read(extra[0],262144).replace(/^\uFEFF/, '')));
    console.log(JSON.stringify(report));
    if (report.some(item => item.status !== 'proved')) process.exitCode = 1;
    return;
  }
  if (/^[ \t\r\n]*(?:program|system)\b/.test(source)) {
    const pure = require("./runelle/pure");
    if (mode === 'run') {
      if (!extra.length) return console.log(pure.run(source));
      if (!pure.parse(source).hasInput) throw new Error('UnexpectedInput');
      return console.log(pure.run(source,read(extra[0],pure.MAX_BYTES,true)));
    }
    pure.parse(source);
    return console.log("OK");
  }
  if (extra.length) throw new Error('UnexpectedInput');
  check(source);
  if (mode === 'check') return console.log('OK');
  const runner = createRunner({
    note: { read: () => 'Hello, Runelle!' },
    authorize: op => op === 'read',
  });
  const out = await runner.run(source);
  if (out.error) throw new Error(out.error.code);
  console.log(out.value);
}

main(process.argv.slice(2)).catch(error => {
  const d = error.detail;
  if (d?.module || d?.reference)
    console.error(d.code, d.module ?? '<entry>', 'line', d.line, ...(d.reference ? [d.reference] : []));
  else if (d?.code.startsWith('Constant')) console.error(d.code, 'line', d.line);
  else console.error(error.code || error.message);
  process.exitCode = 1;
});
