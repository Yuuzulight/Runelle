'use strict';
// Private child of repeated.py. Each byte requests another compile of the
// fixed file. No file names, compiler options or source cross the pipe.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { compile } = require('../linux-x64');
assert.equal(process.argv.length, 2);
const command = Buffer.alloc(1);
function reply(status) {
  fs.writeSync(1, status + ' ' + process.resourceUsage().maxRSS + '\n');
}
reply('ready');
while (fs.readSync(0,command,0,1,null)) {
  assert.equal(command[0], 1);
  const source = fs.readFileSync('fold.runelle','utf8');
  let result;
  try {
    result = compile(source,'linux-x64');
  } catch (e) {
    if (e.detail?.code !== 'Type') throw e;
    reply('Type');
    continue;
  }
  assert.equal(result.type,'Int');
  fs.writeFileSync('fold.o',result.object,{flag:'wx'});
  reply('ok');
}
