'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const { parse, parseScalar, run } = require('./runelle/pure');
const { check } = require('./runelle/check');
const read = path => readFileSync(path + '.runelle','utf8');
const example = name => read('examples/system/' + name);
const fails = (fn,code,line) => assert.throws(fn,e => e.detail?.code === code &&
  (line === undefined || e.detail.line === line));

assert.deepEqual(parse(example('earliest')),parse(read('examples/traits/earliest')));
assert.equal(run(example('earliest')),42);
assert.deepEqual(check(example('greet')),check(read('example')));
assert.equal(run(example('main'),undefined,[example('math')]),41);
assert.equal(run('program import math.twice return twice(2)',undefined,[example('math')]),4);
assert.equal(run('system access math.twice return twice(2)',undefined,
  ['module math export fn twice(x:Int)->Int { return add(x,x) }']),4);
assert.equal(run('system input Bytes return byte(input(),0)',Buffer.from([7])),7);
assert.equal(run('system strings rune art:Int = 2; return "authority requires // generate ${art}"'),
  'authority requires // generate 2');
for (const name of 'system art form element domain access rune bind grant generate authority requires'.split(' '))
  assert.equal(run('program fn '+name+'(x:Int)->Int { return x } return '+name+'(1)'),1);
assert.equal(run('program fn f(x:Int)->Int requires true { return x } return f(2)'),2);
fails(() => parse('system\nart f(x:Int)->Int requires true { return x } return f(2)'), 'Reserved',2);
fails(() => parse('system\nrune authority:Int = 1; return 0'),'Reserved',2);
fails(() => parse('system return generate add(1,2)'), 'Type');
fails(() => parse('system form P(x:Int) return generate P(true).x'), 'Type');
fails(() => parse('system return 0'+' '.repeat(8192)), 'Source');
fails(() => parse('system // art\nreturn 1'),'Syntax',1);
fails(() => parseScalar(example('earliest')), 'UnsupportedTraits');
fails(() => parseScalar(example('main')), 'UnsupportedModules');
fails(() => parseScalar(example('math')), 'UnsupportedModules');
for (const [mode,out] of [['inspect','OK'],['invoke','42'],['generate'],['build'],['enhance'],['release']]) {
  const result = spawnSync(process.execPath,['cli.js',mode,'examples/system/earliest.runelle'],{encoding:'utf8'});
  assert.equal(result.status,out ? 0 : 1,result.stderr);
  if (out) assert.equal(result.stdout.trim(),out);
  else assert.match(result.stderr,/Usage/);
}
