'use strict';

const {spawnSync} = require('node:child_process');
const path = require('node:path');
if (process.platform !== 'linux' || process.arch !== 'x64' || process.argv.length !== 2 ||
    process.cwd() !== path.resolve(__dirname,'../..')) throw Error('Run from the Linux x64 checkout root');
const result = spawnSync(process.execPath, [
  '--require',require.resolve('./pair'),'--test','--test-reporter=tap','--test-concurrency=1',
  '--test-name-pattern=^fixed Forms1 private ABI, object and interpreter qualification$',
  'compiler/experimental/form-native.test.js',
], {encoding:'utf8',timeout:120000,maxBuffer:256*1024});
const labels = ['scalar-object','linked-forms1'];
let ok = !result.error && result.status === 0;
for (const line of (result.stdout || '').split('\n')) {
  const match = /^(?:# )?NM_PAIR (\{.{1,512}\})$/.exec(line);
  if (!match) continue;
  const row = JSON.parse(match[1]);
  if (row.label !== labels.shift()) throw Error('Unexpected order');
  console.log('NM_PAIR',JSON.stringify(row));
  if (row.status !== 0 || row.error || row.deadlineMs !== 5000 || !row.readelfVerified || !row.nmMatches) ok = false;
}
console.log('NM_RUNNER',JSON.stringify({status:result.status,missing:labels.length}));
if (!ok || labels.length) process.exitCode = 1;
