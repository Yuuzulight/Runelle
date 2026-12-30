'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { resolve } = require('./index');
const { score } = require('./reference');

const fixture = 'projection.runelle';
const source = fs.readFileSync(path.join(__dirname, fixture), 'utf8');
const classic = source.replace('domain', 'module').replace('art ', 'fn ');
const one = '3f800000', zero = '00000000';
function cli(args, expected, error = false) {
  const r = spawnSync(process.execPath, args, { cwd: __dirname, encoding: 'utf8', timeout: 10000 });
  assert.ifError(r.error);
  assert.equal(r.status, error ? 1 : 0, r.stderr);
  assert.equal(r.stdout, error ? '' : expected+'\n');
  assert.equal(r.stderr, error ? expected+'\n' : '');
}

test('real CLI accepts only the opt-in profile and ordinary module commands still refuse', () => {
  cli(['.', 'check', fixture], 'OK');
  cli(['.', 'run', fixture, '3fc00000', '40000000', 'bf000000'], '40200000');
  for (const cmd of ['check-modules','run-modules']) {
    cli(['../../cli.js', cmd, 'import.runelle', fixture], 'Type projection line 2', true);
  }
  cli(['.', 'run', fixture, one, one], 'Arity', true);
  cli(['.', 'run', fixture, one, one, '1.0'], 'InvalidBits', true);
  cli(['.', 'run', fixture, '7f7fffff', '40000000', 'ff7fffff'], 'FloatInfinity line 3', true);
  cli(['.', 'run', fixture, '7fc00000', one, zero], 'FloatNaN', true);
  cli(['.', 'run', fixture, one, 'ff800000', zero], 'FloatInfinity', true);
});

test('source binding, expression order and both module forms', () => {
  const words = ['40000000','40400000','40800000'];
  for (const text of [source,classic]) {
    const fn = resolve(text);
    assert.deepEqual([fn.moduleName, fn.name, fn.arity], ['projection','score',3]);
    assert.equal(fn.invoke(words), 0x41200000); // 2*3 + 4
    const modified = text.replace('add(mul(x, weight), bias)', 'mul(x, add(bias, weight))');
    assert.equal(resolve(modified).invoke(words), 0x41600000); // 2*(4 + 3)
    assert.equal(resolve('module m export fn f(x:Float32)->Float32{return x}').invoke(['80000000']), 0);
  }
  const split = source.replace('mul(x', '\nmul(x');
  assert.throws(() => resolve(split).invoke(['7f7fffff','40000000',zero]),
    e => e.detail.code === 'FloatInfinity' && e.detail.line === 4);
});

test('unsupported types, expressions, extra declarations and excessive depth fail at check time', () => {
  const reject = (text,code,line) => assert.throws(() => resolve(text),
    e => e.detail.code === code && e.detail.line === line);
  for (const type of ['Int','Bool','Float64','Float','Bytes','Unknown']) {
    reject(source.replace('x: Float32','x: '+type), 'UnsupportedType', 2);
    reject(source.replace('-> Float32','-> '+type), 'UnsupportedType', 2);
  }
  reject(source.replace('weight:', 'x:'), 'Duplicate', 2);
  reject(source.replace('mul(', 'div('), 'UnsupportedExpression', 3);
  reject(source.replace('mul(x', 'mul(1'), 'UnsupportedExpression', 3);
  reject(source.replace('mul(x', 'mul(y'), 'UnsupportedExpression', 3);
  reject(source+'export art f()', 'TrailingSource', 5);
  reject(source.replace('bias:', 'generate:'), 'Reserved', 2);
  reject(source.replace('return', 'requires'), 'Reserved', 3);
  reject(source.replace('mul(x, weight)', 'mul(x,'.repeat(32)+'x'+')'.repeat(32)), 'Limit', 3);
  assert.throws(() => resolve(' '.repeat(8193)), {message:'Source'});
});

test('non-fusion, ties, subnormals, canonical zero, nonfinite inputs and overflow', () => {
  const fn = resolve(source);
  for (const [words,expected] of [
    [['3f800001','3f7ffffe','bf800000'],0],
    [[one,one,'33800000'],0x3f800000],
    [['3f800001',one,'33800000'],0x3f800002],
    [['00000003','3f000000',zero],2],
    [['80000001','3f000000','80000000'],0],
    [['00ffffff','3f000000',zero],0x00800000],
    [['7f7fffff',one,'72ffffff'],0x7f7fffff],
    [['7f7fffff',one,'73000000'],'FloatInfinity'],
    [['ff7fffff','40000000','7f7fffff'],'FloatInfinity'],
    [['ff800001',one,zero],'FloatNaN'],
    [[one,zero,'7f800000'],'FloatInfinity'],
    [['7f7fffff','40000000','7fc00000'],'FloatNaN'],
  ]) {
    for (const compute of [score,fn.invoke]) {
      if (typeof expected === 'string') assert.throws(() => compute(words),{message:expected});
      else assert.equal(compute(words), expected);
    }
  }
});

test('2048 deterministic triples compared bit for bit against a BigInt search oracle', () => {
  let state=37109;
  const word = () => {
    state=(Math.imul(state,1664525)+1013904223)>>>0;
    return state.toString(16).padStart(8,'0');
  };
  const fn = resolve(source);
  for(let i=0; i<2048; i++) {
    const words = [word(),word(),word()];
    let expected;
    try { expected = score(words); }
    catch (error) {
      assert(['FloatNaN','FloatInfinity'].includes(error.message));
      assert.throws(() => fn.invoke(words), {message:error.message});
      continue;
    }
    assert.equal(fn.invoke(words),expected);
  }
});

test('CLI refuses unsupported annotations before reading arguments', () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'float32-source-'));
  const file = path.join(dir,'bad.runelle');
  try {
    fs.writeFileSync(file, classic.replace('x: Float32','x: Int'));
    cli(['.', 'check', file], 'UnsupportedType line 2', true);
    fs.writeFileSync(file, source.replace('-> Float32','->\nFloat64'));
    cli(['.', 'run', file, 'invalid'], 'UnsupportedType line 3', true);
    fs.writeFileSync(file, ' '.repeat(8193));
    cli(['.', 'check', file], 'Source', true);
    fs.writeFileSync(file, Buffer.from([255]));
    cli(['.', 'check', file], 'Source', true);
  } finally {
    fs.rmSync(dir, {recursive:true, force:true});
  }
});
