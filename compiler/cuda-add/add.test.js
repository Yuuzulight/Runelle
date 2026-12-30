'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const cpu = ['--cpu'];
const emit = ['--emit-cuda', '--allow-cuda-source'];
const example = fs.readFileSync(path.join(__dirname, 'example.json'), 'utf8');
const min = -2147483648, max = 2147483647;
const job = (shape, a, b) => JSON.stringify(['add', ['i32', shape, a], ['i32', shape, b]]);

function run(file, args, input) {
  const result = spawnSync(file, args, { input, encoding: 'utf8', timeout: 15000 });
  if (result.error) throw result.error;
  return result;
}

function cli(input, args, fault) {
  const r = run(process.execPath, [__dirname, ...args], input);
  assert.equal(r.status, fault ? 1 : 0, r.stderr);
  if (fault) {
    assert.equal(r.stdout, '');
    assert.equal(r.stderr.trim(), fault);
  } else {
    assert.equal(r.stderr, '');
  }
  return r.stdout;
}

function host(source, failure) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-add-'));
  try {
    const exe = path.join(dir, process.platform === 'win32' ? 'host.exe' : 'host');
    const build = run('g++', ['-std=c++17', '-Wall', '-Wextra', '-Werror',
      '-DRUNELLE_HOST_TEST', '-x', 'c++', '-', '-o', exe], source);
    assert.equal(build.status, 0, build.stderr);
    const result = run(exe, []);
    assert.equal(result.status, failure ? 1 : 0, result.stderr);
    if (failure) assert.match(result.stderr, failure);
    else assert.equal(result.stdout.trim(), 'Host check passed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('deterministic standalone CUDA with fixed profile and runtime checks', () => {
  const source = cli(example, emit);
  assert.equal(source, cli(JSON.stringify(JSON.parse(example)), emit));
  assert.match(source, /shape \[2,3\]/);
  assert.match(source, /tensor_add<<<blocks, threads>>>/);
  assert.match(source, /caps.maxThreadsPerBlock/);
  assert.match(source, /cudaDeviceSynchronize/);
  assert.doesNotMatch(source, /@[A-Z]+@/);
  for (const args of [[], [emit[0]], [emit[1]], [...emit, '--broadcast'],
    ['--cpu', '--allow-cuda-source'], ['--run'], [emit.join(' ')]]) {
    cli(example, args, 'UnsupportedProfile');
  }
});

test('both modes refuse malformed or unsupported inputs without stdout', () => {
  for (const [source, fault] of [
    ['[', 'InvalidJSON'],
    [example.replace('"add"', '"mul"'), 'UnsupportedOperation'],
    [example.replace('"i32"', '"f64"'), 'DTypeMismatch'],
    [example.replace('10,', '1.00000000000000001,'), 'InvalidIntegerLiteral'],
    [example.replace('10,', '1e0,'), 'InvalidIntegerLiteral'],
    [example.replace('10,', '"};",'), 'DTypeMismatch'],
    [example.replace('[2,3]', '[3,2]'), 'ShapeMismatch'],
    [job([1], [true], [0]), 'DTypeMismatch'],
    [job([1], [1], null), 'InvalidOperand'],
    [job([2], [1], [0]), 'ShapeMismatch'],
    [job([0], [], []), 'DimensionError'],
    [job([1,1,1,1,1], [0], [0]), 'RankLimit'],
    [job([4097], [], []), 'ElementLimit'],
    [job([], [max + 1], [-1]), 'Overflow'],
    [job([], [1], [min - 1]), 'Overflow'],
    [job([2], [0,max], [0,1]), 'Overflow'],
    [job([1], [min], [-1]), 'Overflow'],
    [' '.repeat(131073), 'InputLimit'],
  ]) {
    for (const args of [cpu, emit]) cli(source, args, fault);
  }
});

test('CPU and host lowering match exact BigInt sums across all ranks', () => {
  for (const shape of [[], [128], [3,43], [2,3,4], [8,8,8,8]]) {
    const n = shape.reduce((x, y) => x * y, 1);
    const a = Array.from({ length: n }, (_, i) => [min,max,min,max,i,-i][i%6]);
    const b = Array.from({ length: n }, (_, i) => [0,0,max,min,3*i,-2*i][i%6]);
    const data = a.map((v, i) => Number(BigInt(v) + BigInt(b[i])));
    const input = job(shape, a, b);
    assert.deepEqual(JSON.parse(cli(input, cpu)), { backend: 'cpu', dtype: 'i32', shape, data });
    host(cli(input, emit));
  }
});

test('independent checks catch corrupt references and missing zero writes', () => {
  const source = cli(job([], [-7], [7]), emit);
  host(source.replace('expected[] = { 0 }', 'expected[] = { 1 }'), /Reference mismatch/);
  host(source.replace('if (i >= count)', 'if (i == 0 || i >= count)'), /Invalid or incorrect lane/);
});
