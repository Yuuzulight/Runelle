'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

// Count checked parses without allowing an unchecked AST into the public API.
// Node runs this test file in an isolated process; restore the exported parser
// immediately after the emitter captures the wrapper.
const parser = require('../runelle/pure');
const checked = parser.parseScalar;
let parseCalls = 0;
parser.parseScalar = (...args) => { parseCalls++; return checked(...args); };
const { emitPure, emitPureWithType } = require('./pure');
parser.parseScalar = checked;
const { cases, invalid } = require('./scalar-cases');
const sourceOf = text => text.startsWith('program') ? text : 'program ' + text;

test('typed Rust emission returns checked root metadata with exactly one parse', () => {
  for (const [text] of cases) {
    const source = sourceOf(text);
    parseCalls = 0;
    const { rust, rootType } = emitPureWithType(source);
    assert.equal(parseCalls, 1, text);
    assert.equal(rootType, checked(source).root.type, text);
    assert.equal(typeof rust, 'string');
    assert.equal(emitPure(source), rust, text);
  }
  assert.equal(emitPureWithType('program return true').rootType, 'Bool');
  assert.equal(emitPureWithType('program return 1').rootType, 'Int');
});

test('typed emission preserves rejection codes and syntax locations', () => {
  for (const [text, code] of invalid) {
    parseCalls = 0;
    assert.throws(() => emitPureWithType(sourceOf(text)), e => e.detail?.code === code && e.detail.line === 1);
    assert.equal(parseCalls, 1, text);
  }
  assert.throws(() => emitPureWithType('program input Bytes return length(input())'), e => e.detail?.code === 'UnsupportedBytes');
});
