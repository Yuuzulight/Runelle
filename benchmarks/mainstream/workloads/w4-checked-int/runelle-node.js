'use strict';

const fs = require('node:fs');
const pure = require('../../../../runelle/pure');
const { CASES } = require('./cases');

function parseArgs(argv) {
  let caseName = 'valid';
  let repeat = 1;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--case') caseName = argv[++i];
    else if (arg === '--repeat') repeat = Number(argv[++i]);
    else throw new Error('Unknown argument: ' + arg);
  }
  if (!Number.isInteger(repeat) || repeat < 1) throw new Error('Invalid --repeat');
  return { caseName, repeat };
}

function main() {
  const { caseName, repeat } = parseArgs(process.argv.slice(2));
  const entry = CASES.find(c => c.id === caseName);
  if (!entry) throw new Error('Unknown case: ' + caseName);
  const source = fs.readFileSync(entry.programPath, 'utf8');
  if (repeat === 1) {
    console.log(String(pure.run(source)));
    return;
  }
  const parsed = pure.parse(source);
  let last = 0;
  for (let i = 0; i < repeat; i++) {
    last = pure.evaluate(parsed.root, []);
  }
  console.log(String(last));
}

try {
  main();
} catch (err) {
  console.error(err.detail?.code || err.message);
  process.exitCode = 1;
}
