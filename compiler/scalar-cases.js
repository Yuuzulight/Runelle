'use strict';
const fs = require('node:fs');
const step = 'fn step(x:Int,i:Int)->Int{return x} return repeat(';
const cases = [
  [fs.readFileSync('compiler/digit.runelle','utf8'), true],
  [fs.readFileSync('compiler/pick.runelle','utf8'), -4],
  [step + '10001,div(1,0),step)', 'Division'],
  [step + '10001,1,step)', 'Limit'],
  ['return sub(-2147483648,1)', 'Overflow'],
  ['return if lt(1,-1) { div(1,0) } else { mul(-2,3) }', -6],
  ['fn f(a:Int,b:Int)->Int{return b} return f(mul(65536,65536),div(1,0))','Overflow'],
  [fs.readFileSync('sum.runelle','utf8'), 10],
  ['return if not(false) { eq(div(-7,2),-3) } else { eq(div(1,0),0) }', true],
  ['return sub(-2147483648,0)', -2147483648],
  ['return add(2147483647,1)', 'Overflow'],
  ['return mul(65536,65536)', 'Overflow'],
  ['return div(-2147483648,-1)', 'Overflow'],
  ['return add(div(0,0),add(2147483647,1))', 'Division'],
  [step + '9997,42,step)', 42],
  [step + '10000,42,step)', 'Limit'],
  [step + '9998,42,step)', 'Limit'],
  [step + '-1,42,step)', 'Limit'],
  ...require('../examples/system/scalar-cases'),
];
const invalid = [
  ['return if true { 1 } else { false }','Type'],
  ['return 2147483648','Range'],
  ['fn f(x:Int,x:Int)->Int{return x} return 1','Duplicate'],
  ['fn f()->Int{return f()} return 1','Unknown'],
  ['fn f(x:Int)->Int{return x} return f()','Type'],
  [step + '2,true,step)','Type'],
  ['return add(true,2)','Type'],
  ['return 0 job','Syntax'],
];
module.exports = { cases, invalid };
