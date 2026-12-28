'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { run } = require('../runelle/pure');
const read = name => fs.readFileSync(path.join(__dirname, name + '.runelle'), 'utf8');
const scalar = read('scalar');
const bounds = read('bounds');
const ascii = read('ascii');
const decimal = [read('decimal'), ascii, bounds, scalar];
const graph = { scalar: [scalar], bounds: [bounds], ascii: [ascii, bounds], decimal };

function check(unit, name, args, expected) {
  const entry = 'program import ' + unit + '.' + name + ' return ' + name + '(' + args.join(',') + ')';
  const evaluate = () => run(entry, undefined, graph[unit]);
  if (typeof expected === 'string') {
    assert.throws(evaluate, error => error.detail?.code === expected, entry);
  } else {
    assert.equal(evaluate(), expected, entry);
  }
}
for (const row of require('./fixtures/boundaries.json')) check(...row);

const patterns = {
  isDigit: /[0-9]/,
  isAlpha: /[A-Za-z]/,
  isSpace: /[\t-\r ]/,
  isIdentStart: /[A-Za-z_]/,
  isIdentContinue: /[A-Za-z_0-9]/
};
for (const [name, pattern] of Object.entries(patterns)) {
  for (let c = 0; c < 256; c++) check('ascii', name, [c], pattern.test(String.fromCharCode(c)));
  for (const c of [-2147483648, -1, 256, 65536 + 65, 2147483647]) check('ascii', name, [c], false);
}

assert.equal(run(read('examples/decimal'), undefined, decimal), 42);
assert.equal(run(read('examples/minimum'), undefined, decimal), -2147483648);
const negative = read('examples/negative');
for (const [digits, expected] of [['', 1], ['0', 0], ['00042', -42], ['1x2', 1],
  ['-1', 1], ['2147483648', -2147483648]]) {
  assert.equal(run(negative, Buffer.from(digits), decimal), expected);
}
const baseline = read('fixtures/negative-1bbe337');
for (const [digits, before, after] of [
  ['0'.repeat(256), 'Limit', 0],
  ['0'.repeat(255) + 'x', 'Limit', 1],
  ['2147483648x', 1, 1],
  ['x2147483649', 1, 1],
  ['2147483649x', 'Overflow', 'Overflow'],
  ['2147483649', 'Overflow', 'Overflow'],
  ['0'.repeat(257), 'InputLimit', 'InputLimit']
]) {
  for (const [source, expected] of [[baseline, before], [negative, after]]) {
    const evaluate = () => run(source, Buffer.from(digits), decimal);
    const label = (source === baseline ? 'baseline ' : 'revised ') + digits;
    if (typeof expected === 'string') {
      assert.throws(evaluate, error => error.detail?.code === expected, label);
    } else {
      assert.equal(evaluate(), expected, label);
    }
  }
}
const first = read('examples/first');
for (const [bytes, expected] of [[[], false], [[95], true], [[48], false], [[255], false]]) {
  assert.equal(run(first, Buffer.from(bytes), graph.ascii), expected);
}
console.log('stdlib checks passed');
