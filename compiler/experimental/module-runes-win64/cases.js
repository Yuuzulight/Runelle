'use strict';
// Same private-name collision and reversed first faults as #327.
const libs = [
  'module A const n:Int=0; fn f()->Int{return div(1,n)} export fn left()->Int{return f()}',
  'module B const n:Int=2147483647; fn f()->Int{return add(n,1)} export fn right()->Int{return f()}',
];
const control = 'program fn a()->Int{return div(1,0)} fn b()->Int{return a()} ' +
  'fn c()->Int{return add(2147483647,1)} fn d()->Int{return c()} ';
const imports = 'program import A.left import B.right ';
module.exports = [
  ...require('../module-runes/cases'),
  {entry:imports+'return add(left(),right())', libs, inline:control+'return add(b(),d())',want:'Division'},
  {entry:imports+'return add(right(),left())', libs, inline:control+'return add(d(),b())',want:'Overflow'},
];
