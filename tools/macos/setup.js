'use strict';

const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const triple = require('./app').target();
if (process.argv.length !== 3 || !process.argv[2])
  throw new Error('Usage: node tools/macos/setup.js NEW_DIRECTORY');
const prefix = path.resolve(process.argv[2]);
fs.mkdirSync(prefix, { mode:0o700 });

const requiredDirs = ['runelle', 'compiler', 'tools/macos'];
const optionalDirs = ['bootstrap', 'pkg', 'stdlib', 'tools/diagnostics', 'tools/lsp', 'tools/profiler'];
for (const folder of requiredDirs)
  fs.mkdirSync(path.join(prefix, folder), { recursive:true });

const files = [
  ...fs.readdirSync(path.join(root, 'runelle'))
    .filter(name => name.endsWith('.js') && !name.endsWith('.test.js'))
    .map(name => 'runelle/' + name),
  'compiler/pure.js',
  'tools/macos/app.js',
];

for (const rel of ['bootstrap/prelink-validate.js', 'bootstrap/provenance.js']) {
  if (fs.existsSync(path.join(root, rel))) files.push(rel);
}
for (const dir of ['pkg', 'stdlib', 'tools/diagnostics', 'tools/lsp', 'tools/profiler']) {
  const fullDir = path.join(root, dir);
  if (!fs.existsSync(fullDir)) continue;
  for (const name of fs.readdirSync(fullDir)) {
    if (name.endsWith('.js') && !name.endsWith('.test.js')) {
      files.push(dir + '/' + name);
    }
  }
}

for (const folder of optionalDirs) {
  if (files.some(file => file.startsWith(folder + '/'))) {
    fs.mkdirSync(path.join(prefix, folder), { recursive:true });
  }
}
for (const file of files) {
  fs.copyFileSync(path.join(root, file), path.join(prefix, file), fs.constants.COPYFILE_EXCL);
}
fs.writeFileSync(path.join(prefix, 'runelle-cli'),
  '#!/usr/bin/env node\n' + fs.readFileSync(path.join(root, 'cli.js'), 'utf8'),
  { mode:0o755, flag:'wx' });
console.log(path.join(prefix, 'runelle-cli'), triple);
