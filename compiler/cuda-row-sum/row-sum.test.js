'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const emit = ['--emit-cuda', '--allow-cuda-source'];
const sample = fs.readFileSync(path.join(__dirname, 'example.tensor'), 'utf8');

function run(command, args, input) {
  const result = spawnSync(command, args, { input, encoding: 'utf8', timeout: 10000 });
  if (result.error) throw result.error;
  return result;
}

function cli(input, args = emit, failure) {
  const result = run(process.execPath, [__dirname, ...args], input);
  assert.equal(result.status, failure ? 1 : 0, result.stderr);
  if (failure) {
    assert.equal(result.stdout, '');
    assert.match(result.stderr, failure);
  } else {
    assert.equal(result.stderr, '');
  }
  return result.stdout;
}

test('canonical emission and checked CPU reference', () => {
  assert.equal(cli(sample, ['--cpu']), '[2,7]\n');
  const source = cli(sample);
  assert.equal(source, cli(sample));
  assert.equal(source, cli('row-sum i32 2 3 1 -2 3 -4 5 6'));
  assert.match(source, /row_sum<<<blocks, threads>>>/);
  assert.match(source, /expected\[\] = \{ 2, 7 \}/);
  assert.doesNotMatch(source, /@[A-Z]+@/);
});

test('no implicit grant, extra flags or ambiguous arguments', () => {
  for (const args of [[], [emit[0]], [emit[1]], [emit.join(' ')], [...emit, '--run']]) {
    cli(sample, args, /Expected/);
  }
});

test('invalid input cannot emit partial source', () => {
  for (const [input, error] of [
    ['', /UnsupportedOperation/],
    ['row-sum f64 1 1 1', /UnsupportedOperation/],
    ['row-sum i32 0 1', /DimensionError/],
    ['row-sum i32 1 -1', /DimensionError/],
    ['row-sum i32 9007199254740991 2', /ElementLimit/],
    ['row-sum i32 1 4097', /ElementLimit/],
    ['row-sum i32 2 2 1 2 3', /ShapeMismatch/],
    ['row-sum i32 1 1 1 2', /ShapeMismatch/],
    ['row-sum i32 1 1 1.00000000000000001', /InvalidInteger/],
    ['row-sum i32 1 1 0};', /InvalidInteger/],
    ['row-sum i32 1 1 -2147483649', /Overflow/],
    ['row-sum i32 1 1 2147483648', /Overflow/],
    ['row-sum i32 1 3 2147483647 1 -1', /Overflow/],
    ['row-sum i32 1 2 -2147483648 -1', /Overflow/],
    [' '.repeat(65537), /InputLimit/],
  ]) cli(input, emit, error);
});

test('host build checks every result including padded launches', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-row-'));
  const exe = path.join(dir, 'verify');
  try {
    for (const [rows, cols] of [[1, 1], [1, 4096], [129, 7], [4096, 1]]) {
      const data = Array.from({ length: rows * cols }, (_, i) =>
        rows === 129 ? i - 450 : [2147483647, -2147483648, 1, 0][(i % cols) % 4]);
      const source = cli(`row-sum i32 ${rows} ${cols} ${data.join(' ')}`);
      const build = run('g++', ['-std=c++17', '-Wall', '-Wextra', '-Werror',
        '-DRUNELLE_HOST_TEST', '-x', 'c++', '-', '-o', exe], source);
      assert.equal(build.status, 0, build.stderr);
      const check = run(exe, []);
      assert.equal(check.status, 0, check.stderr);
      assert.equal(check.stdout.replace(/\r\n/g, '\n'), 'Host check passed\n');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
