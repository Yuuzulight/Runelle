'use strict';

const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const triple = require('./app').target();
if (process.argv.length !== 3 || !process.argv[2])
  throw new Error('Usage: node tools/macos/setup.js NEW_DIRECTORY');
const prefix = path.resolve(process.argv[2]);
fs.mkdirSync(prefix, { mode:0o700 });
for (const folder of ['runelle','compiler','tools/macos'])
  fs.mkdirSync(path.join(prefix,folder), { recursive:true });
for (const file of [...fs.readdirSync(path.join(root,'runelle'))
    .filter(name => name.endsWith('.js')).map(name => 'runelle/' + name),
    'compiler/pure.js','tools/macos/app.js']) {
  fs.copyFileSync(path.join(root,file),path.join(prefix,file),fs.constants.COPYFILE_EXCL);
}
fs.writeFileSync(path.join(prefix,'runelle-cli'),
  '#!/usr/bin/env node\n' + fs.readFileSync(path.join(root,'cli.js'),'utf8'),
  { mode:0o755, flag:'wx' });
console.log(path.join(prefix,'runelle-cli'), triple);
