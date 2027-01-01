'use strict';
const {spawnSync} = require('node:child_process');
const path = require('node:path');
const assert = require('node:assert/strict');
let bad = false, digest;
const roots = process.argv.slice(2);
assert.equal(roots.length, 2);
console.log(process.version, process.platform, process.arch, 'phases = wall ms, process CPU ms, involuntary switches');
for (let trial = 0; trial < 6; trial++) {
  for (const i of [trial % 2, 1 - trial % 2]) {
    const r = spawnSync(process.execPath, ['--require',path.join(__dirname,'probe.cjs'),
      '--test','--test-concurrency=1','--test-reporter=tap','--test-name-pattern=^1[.] Real Runelle stdlib',
      'tools/incremental/incremental.test.js'], {cwd:roots[i], encoding:'utf8', timeout:30000});
    const records = [...(r.stdout || '').matchAll(/^# SCC_RESULT (.+)$/gm)];
    console.log('trial',trial,'R'+(11+i),'exit',r.status,records[0]?.[1]);
    if (records.length !== 1 || r.status !== 0 || !r.stdout.includes('ok 1 - 1. Real Runelle stdlib')) {
      bad = true;
      console.log(r.stdout?.slice(0,1800), r.stderr?.slice(0,500));
    }
    if (records.length === 1) {
      const row = JSON.parse(records[0][1]);
      digest ??= row.digest;
      if (row.digest !== digest || !(row.elapsedMs < 500)) bad = true;
    }
  }
}
if (bad) process.exitCode = 1;
