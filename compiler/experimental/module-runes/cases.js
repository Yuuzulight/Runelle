'use strict';
const fs = require('node:fs');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, name + '.runelle'), 'utf8');
const entry = read('entry'), rates = read('rates'), pricing = read('pricing');

// Hand-substituted scalar controls also fix the expected function order.
module.exports = [
  {
    entry, libs:[pricing,rates], want:7 * (3 * 2) + 5,
    inline:'program fn a(x:Int)->Int{return mul(x,6)} fn b(x:Int)->Int{return add(a(x),5)} return b(7)',
  },
  {
    entry:'program import policy.ok const n:Int=div(-7,2); return ok(n)',
    libs:['domain policy rune enabled:Bool=not(false); export art ok(x:Int)->Bool{return if enabled {lt(x,0)} else {false}}'],
    want:Math.trunc(-7 / 2) < 0,
    inline:'program fn a(x:Int)->Bool{return if true {lt(x,0)} else {false}} return a(-3)',
  },
  {
    entry:'system access A.bump rune n:Int=2147483647; return invoke bump(n)',
    libs:['module A const delta:Int=1; export fn bump(n:Int)->Int{return add(n,delta)}'],
    want:'Overflow',
    inline:'program fn a(n:Int)->Int{return add(n,1)} return a(2147483647)',
  },
];
