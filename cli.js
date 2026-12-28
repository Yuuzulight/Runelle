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
  return bytes.toString('utf8', 0, n);
}

async function main([mode, file, ...extra]) {
  if (!file || (mode === 'run' ? extra.length > 1 : extra.length !== Number(mode === 'replay')) ||
      !['check','run','verify','replay'].includes(mode))
    throw new Error('Usage: node cli.js check|verify FILE or run FILE [INPUT] or replay FILE EVIDENCE');
  const source = read(file,32768);
  if (mode === 'verify' || mode === 'replay') {
    if (!/^[ \t\r\n]*program\b/.test(source)) throw new Error('UnsupportedJob');
    const report = mode === 'verify' ? require('./runelle/verify').verify(source)
      : require('./runelle/replay').replayReport(source, JSON.parse(read(extra[0],262144).replace(/^\uFEFF/, '')));
    console.log(JSON.stringify(report));
    if (report.some(item => item.status !== 'proved')) process.exitCode = 1;
    return;
  }
  if (/^[ \t\r\n]*program\b/.test(source)) {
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
  console.error(error.code || error.message);
  process.exitCode = 1;
});
