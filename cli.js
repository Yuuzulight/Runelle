'use strict';

const fs = require('node:fs');
const { check } = require('./runelle/check');
const { createRunner } = require('./runelle');

async function main([mode, file, ...extra]) {
  if (!file || extra.length || !['native', 'check', 'run'].includes(mode))
    throw new Error('Usage: node cli.js check|run|native FILE');
  const fd = fs.openSync(file, 'r');
  const bytes = Buffer.alloc(32769);
  let n = 0;
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error('File');
    while (n < bytes.length) {
      const size = fs.readSync(fd, bytes, n, bytes.length - n);
      if (!size) break;
      n += size;
    }
  } finally { fs.closeSync(fd); }
  if (n === bytes.length) throw new Error('Source');
  const source = bytes.toString('utf8', 0, n);
  if (mode === 'native') return console.log(require('./compiler/native').native(source));
  if (/^[ \t\r\n]*program\b/.test(source)) {
    const pure = require("./runelle/pure");
    if (mode === "run") return console.log(pure.run(source));
    pure.parse(source);
    return console.log("OK");
  }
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
