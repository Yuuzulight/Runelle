'use strict';

// Test-only preload. Fail even if the server catches an execution error.
const assert = require('node:assert/strict');
assert.equal(process.permission.has('fs.write'),false);
assert.equal(process.permission.has('child'),false);
function forbidden() { process.exit(91); }
const pure = require('../../runelle/pure');
for (const name of ['run','runResult','runEnumResult','evaluate']) pure[name] = forbidden;
require('../../runelle').createRunner = forbidden;
