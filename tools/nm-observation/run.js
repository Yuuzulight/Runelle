'use strict';

const {spawnSync} = require('node:child_process');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
if (process.platform !== 'linux' || process.arch !== 'x64' ||
    process.argv.length !== 2 || process.cwd() !== root) throw Error('Linux x64 checkout root required');

// Keep both original entry points, the serial runner and every selected
// assertion. Capture TAP privately so errors cannot print paths or buffers.
const result = spawnSync(process.execPath, [
  '--require', require.resolve('./observe'), '--test', '--test-reporter=tap', '--test-concurrency=1',
  '--test-name-pattern=^fixed (Forms1 private ABI, object and interpreter qualification|Choose1 selectors through private Slots1 calls)$',
  'compiler/experimental/form-native.test.js', 'compiler/experimental/linux-x64.test.js',
], { encoding:'utf8', timeout:150000, maxBuffer:256*1024 });
const expected = new Map([['form-native',44],['linux-x64',35]]);
let ok = !result.error && result.status === 0;
for (const line of (result.stdout || '').split('\n')) {
  const match = /^(?:# )?NM_SUMMARY (\{.{1,1800}\})$/.exec(line);
  if (!match) continue;
  const row = JSON.parse(match[1]);
  const count = expected.get(row.name);
  if (!count) throw Error('Unexpected observation');
  expected.delete(row.name);
  console.log('NM_SUMMARY',JSON.stringify(row));
  if (row.total !== count || row.zero !== count || row.deadlineMismatches || row.failures.length) ok = false;
}
console.log('NM_RUNNER',JSON.stringify({status:result.status,signal:result.signal,
  error:result.error?.code ?? null, missingSummaries:expected.size}));
if (!ok || expected.size) process.exitCode = 1;
