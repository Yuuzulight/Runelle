'use strict';
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {createHash} = require('node:crypto');
const wire = readFileSync(require.resolve('./replay-v1.json'),'utf8').replaceAll('\r\n','\n');
assert.equal(createHash('sha256').update(wire).digest('hex'),
  'd19b9cda1d39fe9c2748327ba79666b60aaebaf6c09d25bb36bdf77f5ea40cc3','Conformance manifest drift');
const manifest = JSON.parse(wire);
assert.equal(manifest.version,1);
assert.deepEqual(require('./generate').seeds,manifest.seeds.map(s=>parseInt(s,16)));
module.exports = manifest;
