'use strict';

// Trusted checkout. Build two independently validated images in private
// directories. Do not execute either image or accept external inputs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { build } = require('./statistics-linux-cli');
const { statistics, ascii, bounds } = require('./form-module-cases');

test('Linux statistics links identical images for different runtime frames', {
  skip: process.platform !== 'linux' || process.arch !== 'x64'
}, t => {
  const sources = [statistics, ascii, bounds];
  const empty = build(sources, Buffer.alloc(0));
  const full = build(sources, Buffer.alloc(256, 57));
  assert.deepEqual(empty.expected, { value: 'bytes=0 digits=0 digitSum=0', spent: 83 });
  assert.deepEqual(full.expected, { value: 'bytes=256 digits=256 digitSum=2304', spent: 9210 });
  assert(!empty.owned.equals(full.owned));
  assert(empty.code.equals(full.code), 'independent assembler text differs');
  assert(empty.image.equals(full.image), 'complete linked image differs');
  t.diagnostic('Local image SHA256 ' + createHash('sha256').update(empty.image).digest('hex'));
});
