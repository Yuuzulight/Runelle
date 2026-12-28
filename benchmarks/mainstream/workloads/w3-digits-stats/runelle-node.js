'use strict';

const fs = require('node:fs');
const path = require('node:path');
const pure = require('../../../../runelle/pure');

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const ENTRY_SOURCE = fs.readFileSync(
  path.join(REPO_ROOT, 'examples/statistics/digits.runelle'),
  'utf8'
);
const LIB_SOURCES = [
  fs.readFileSync(path.join(REPO_ROOT, 'stdlib/ascii.runelle'), 'utf8'),
  fs.readFileSync(path.join(REPO_ROOT, 'stdlib/bounds.runelle'), 'utf8'),
];

function readBounded(filePath) {
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.alloc(pure.MAX_BYTES + 1);
  let n = 0;
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error('File');
    while (n < buf.length) {
      const read = fs.readSync(fd, buf, n, buf.length - n);
      if (!read) break;
      n += read;
    }
  } finally {
    fs.closeSync(fd);
  }
  if (n > pure.MAX_BYTES) throw new Error('InputLimit');
  return new Uint8Array(buf.subarray(0, n));
}

function parseArgs(argv) {
  let input = null;
  let repeat = 1;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--input') input = argv[++i];
    else if (arg === '--repeat') repeat = Number(argv[++i]);
    else throw new Error('Unknown argument: ' + arg);
  }
  if (!input) throw new Error('Missing --input FILE');
  if (!Number.isInteger(repeat) || repeat < 1) throw new Error('Invalid --repeat');
  return { input, repeat };
}

function main() {
  const { input, repeat } = parseArgs(process.argv.slice(2));
  const bytes = readBounded(input);
  if (repeat === 1) {
    console.log(pure.run(ENTRY_SOURCE, bytes, LIB_SOURCES));
    return;
  }
  const parsed = pure.parse(ENTRY_SOURCE, LIB_SOURCES);
  let last = '';
  for (let i = 0; i < repeat; i++) {
    last = pure.evaluate(parsed.root, [], bytes);
  }
  console.log(last);
}

try {
  main();
} catch (err) {
  console.error(err.detail?.code || err.message);
  process.exitCode = 1;
}
