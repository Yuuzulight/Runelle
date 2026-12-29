'use strict';
const fs = require('node:fs');
const path = require('node:path');
// Only the scalar computations. No record, trait or byte-input support implied.
const power = 'program fn power(level:Int)->Int{return mul(level,10)} return ';
const choose = 'program fn pick(second:Bool,a:Int,b:Int)->Int{return if second { b } else { a }} return ';
const strongest = 'program fn best(a:Int,b:Int)->Int{return if lt(b,a) { a } else { b }} return ';
const decimal = 'program fn append(p:Int,d:Int)->Int{return sub(mul(p,10),d)} return ';
module.exports = [
  [power+'power(25)',250],
  [power+'power(214748365)','Overflow'],
  [choose+'pick(true,120,250)',250],
  [choose+'pick(false,120,250)',120],
  [strongest+'best(120,250)',250],
  [strongest+'best(99,20)',99],
  [decimal+'append(append(0,4),2)',-42],
  [decimal+'append(-214748364,8)',-2147483648],
  [decimal+'append(-214748364,9)','Overflow'],
  [fs.readFileSync(path.join(__dirname,'geis-invoke.runelle'),'utf8'),4],
  ['system art ward(x:Int)->Int geis false {return invoke add(x,1)} return invoke ward(2147483647)','Overflow'],
];
