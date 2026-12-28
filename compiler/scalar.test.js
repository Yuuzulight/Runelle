'use strict';

const assert = require('node:assert/strict');
const { lower } = require('./scalar');
const { object } = require('./x64');
const { native } = require('./native');
const source = 'program fn f(a:Int)->Int{return a} return repeat(3,2,s)';
const valid = source.replace('return repeat', 'fn s(x:Int,i:Int)->Int{return f(x)} return repeat');
const compile = () => object(lower(valid));
assert.deepEqual(compile(),compile());
assert.equal(compile().readUInt16LE(),0x8664);
for (const mutate of [
  ir => ir[0][2][2] = 1,
  ir => ir[1][2][2] = 1,
  ir => ir[1][2][3].pop(),
  ir => ir[2][2][2] = 0,
  ir => ir[2][2][3][0][2] = 2147483648,
  ir => ir[2][2][0] = 'job',
  ir => ir[2][1] = 'Bool',
  ir => ir[2][0].push('Bool'),
  ir => ir[2][2][3][0] = ir[2][2],
]) {
  const ir = lower(valid);
  mutate(ir);
  assert.throws(() => object(ir), /Invalid scalar IR/);
}
assert.throws(() => native('job unsupported'), e => e.detail?.code === 'Syntax');
console.log('Scalar checks passed');
