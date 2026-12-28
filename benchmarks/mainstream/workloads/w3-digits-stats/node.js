'use strict';

const fs = require('node:fs');

const MAX_BYTES = 256;

function readBounded(filePath) {
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.alloc(MAX_BYTES + 1);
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
  if (n > MAX_BYTES) throw new Error('InputLimit');
  return buf.subarray(0, n);
}

function scan(bytes) {
  let digits = 0;
  let digitSum = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b >= 48 && b <= 57) {
      digits++;
      digitSum += b - 48;
    }
  }
  return `bytes=${bytes.length} digits=${digits} digitSum=${digitSum}`;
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
  let last = '';
  for (let i = 0; i < repeat; i++) {
    last = scan(bytes);
  }
  console.log(last);
}

try {
  main();
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
