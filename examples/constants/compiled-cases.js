'use strict';

// Independent explicit counterparts; never derive the controls from the parser.
module.exports = [
  {
    name: 'forward scalar rune',
    source: 'system rune total:Int=add(stride,stride); rune stride:Int=mul(6,7); art twice(x:Int)->Int{return add(x,total)} return invoke twice(-42)',
    inline: 'program fn twice(x:Int)->Int{return add(x,84)} return twice(-42)',
    expected: 42
  },
  {
    name: 'boolean and lazy declaration',
    source: 'program const ok:Bool=not(lt(7,2)); const unused:Int=if false {div(1,0)} else {-2147483648}; return ok',
    inline: 'program return true',
    expected: true
  },
  {
    name: 'fuel boundary fault',
    source: 'system rune seed:Int=mul(6,7); art id(a:Int,i:Int)->Int{return a} return repeat(9998,seed,id)',
    inline: 'program fn id(a:Int,i:Int)->Int{return a} return repeat(9998,42,id)',
    expected: 'Limit'
  }
];
