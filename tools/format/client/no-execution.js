'use strict';

// Preloaded only in the fixture's child. Fail even if formatting catches
// an exception thrown by an accidentally invoked evaluator or host runner.
const assert = require('node:assert/strict');
assert.equal(process.permission.has('fs.write'),false);
assert.equal(process.permission.has('child'),false);
function forbidden() {
  process.stderr.write('Unexpected Runelle execution');
  process.exit(91);
}
const pure = require('../../../runelle/pure');
for (const name of ['run','runResult','runEnumResult','evaluate']) pure[name] = forbidden;
require('../../../runelle').createRunner = forbidden;
