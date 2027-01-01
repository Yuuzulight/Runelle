'use strict';
// Paired observations only. The ordinary suite retains its original time gates.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const path = require('node:path');
const {createHash} = require('node:crypto');
assert.equal(process.argv.length, 3, 'pass a trusted reference checkout');
const roots = [path.resolve(process.argv[2]), path.resolve(__dirname, '../..')];
assert.notEqual(...roots);
for (const defs of [120, 500]) {
  let reference;
  for (let pair = 0; pair < 4; pair++) {
    for (const side of (pair % 2 ? [1, 0] : [0, 1])) {
      const data = JSON.parse(execFileSync(process.execPath,
        ['tools/incremental/runelle-fast.js', 'bench', '--defs', String(defs), '--json'],
        {cwd: roots[side], encoding: 'utf8', timeout: 30000}));
      assert.equal(data.ok, true);
      assert.equal(data.synthetic.actualDefs, defs);
      assert.equal(data.realStdlib.totalFiles, 60);
      const semantic = JSON.stringify(data, (key, value) =>
        ['elapsedMs', 'under100ms'].includes(key) ? undefined : value);
      reference ??= semantic;
      assert.equal(semantic, reference);
      const leaf = data.synthetic.leafEditCheck;
      const bounds = data.realStdlib.boundsLeafEditCheck;
      assert.equal(leaf.under100ms, leaf.elapsedMs < 100);
      console.log(JSON.stringify({pair, side: side ? 'candidate' : 'reference', defs,
        output: createHash('sha256').update(semantic).digest('hex'),
        leafMs: leaf.elapsedMs, leafUnder100: leaf.under100ms,
        boundsMs: bounds.elapsedMs, boundsUnder500: bounds.elapsedMs < 500,
        coldMs: data.realStdlib.coldCheck.elapsedMs,
        commentMs: data.realStdlib.commentEditCheck.elapsedMs}));
    }
  }
}
