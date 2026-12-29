'use strict';
// Keep composition controls separate from frozen classic and alias cases.
const fs = require('node:fs');
const path = require('node:path');
module.exports = [
  [fs.readFileSync(path.join(__dirname,'weave.runelle'),'utf8'),42],
  ['system weaves art one(x:Int)->Int {return div(x,0)} art two(x:Int)->Int {return add(2147483647,1)} weave both(x:Int)->Int = one -> two; return both(1)','Division'],
];
