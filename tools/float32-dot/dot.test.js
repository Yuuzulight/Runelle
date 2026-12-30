'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { dot } = require('./index');
const { exact } = require('./exact');

const one = '3f800000';
const row = x => [x, one];
const text = pairs => pairs.map(pair => pair.join(' ')).join('\n');

function cli(input, failure, args = ['--cpu']) {
  const r = spawnSync(process.execPath, [__dirname, ...args], { input, encoding: 'utf8', timeout: 10000 });
  assert.ifError(r.error);
  assert.equal(r.status, failure ? 1 : 0, r.stderr);
  if (failure) {
    assert.equal(r.stdout, '');
    assert.equal(r.stderr.trim(), failure);
  } else {
    assert.equal(r.stderr, '');
  }
  return r.stdout;
}

test('documented command, exact hexadecimal transport and maximum input', () => {
  const sample = fs.readFileSync(path.join(__dirname, 'example.txt'), 'utf8');
  assert.equal(cli(sample), '40200000\n');
  assert.equal(cli(sample.toUpperCase().replaceAll('\n','\r\n')), '40200000\n');
  assert.equal(cli('3f800000 3f800000\r\n'.repeat(4096)), '45800000\n');
  assert.equal(cli('80000000 3f800000'), '00000000\n');
});

test('known binary32 results agree with the integer oracle', () => {
  const vectors = [
    [[row(one),row('33800000')], 0x3f800000], // Halfway, even lower neighbor.
    [[row('3f800001'),row('33800000')], 0x3f800002], // Odd lower neighbor.
    [[['00000001','3f000000']], 0], // Half a minimum subnormal.
    [[['00000003','3f000000']], 2],
    [[['80000001','3f000000']], 0],
    [[['00ffffff','3f000000']], 0x00800000], // Tie at the normal boundary.
    [[row('00800000'),row('807fffff')], 1],
    [[row('7f7fffff'),row('72ffffff')], 0x7f7fffff],
    [[row('bf800000'),['3f800001','3f7ffffe']], 0], // FMA would retain a residue.
    [[row('4b800000'),row(one),row('cb800000')], 0], // Reordering changes this sum.
    [[row('80000000'),row('00000000')], 0],
    [[row('ff7fffff'),row('7f7fffff')], 0],
  ];
  for (const [pairs, bits] of vectors) {
    assert.equal(exact(pairs), bits);
    assert.equal(dot(text(pairs)), bits);
  }
});

test('nonfinite operands and intermediate overflow fail without partial output', () => {
  for (const [pairs, code, line] of [
    [[row('7fc01234')], 'FloatNaN', 1],
    [[row('ff800001')], 'FloatNaN', 1],
    [[row('7f800000')], 'FloatInfinity', 1],
    [[row(one),row('ff800000')], 'FloatInfinity', 2],
    [[row('ff7fffff'),['7f7fffff','40000000']], 'FloatInfinity', 2],
    [[row('7f7fffff'),row('73000000'),row('ff7fffff')], 'FloatInfinity', 2],
    [[row('ff7fffff'),row('ff7fffff')], 'FloatInfinity', 2],
    [[['7f7fffff','40000000'],row('7fc00000')], 'FloatNaN', 2],
  ]) {
    assert.throws(() => exact(pairs), { message: code });
    cli(text(pairs), code + ' at row ' + line);
  }
});

test('strict syntax, bounds and mode', () => {
  cli('', 'ElementLimit');
  cli('00000000 00000000\n'.repeat(4097), 'ElementLimit');
  cli(' '.repeat(81921), 'InputLimit');
  for (const bad of ['1.0 2.0','1 2','3f800000','3f800000  00000000','00000000 abcdefgh','\n']) {
    cli('00000000 00000000\n' + bad, 'InvalidPair at row 2');
  }
  cli('', 'ExpectedCPU', []);
  cli('', 'ExpectedCPU', ['--cpu','--fma']);
});

test('seeded finite words and multi-step reductions match exact round-to-even', () => {
  let seed = 91733;
  const next = () => (seed = (Math.imul(seed,1664525) + 1013904223) >>> 0);
  function word(exponent) {
    const bits = (next() & 0x807fffff) | (exponent << 23);
    return (bits >>> 0).toString(16).padStart(8,'0');
  }
  for (let i = 0; i < 1024; ++i) {
    const pairs = Array.from({length:i < 512 ? 1 : 16}, () => {
      const exp = () => i < 512 ? next() % 255 : 72 + next() % 110;
      return [word(exp()),word(exp())];
    });
    let bits;
    try { bits = exact(pairs); }
    catch (error) {
      assert.equal(error.message,'FloatInfinity');
      assert.throws(() => dot(text(pairs)), {message:'FloatInfinity'});
      continue;
    }
    assert.equal(dot(text(pairs)),bits);
  }
});
