'use strict';
// Separate from the frozen 27-case scalar parity corpus. These two controls
// exercise the shared JS scalar front end's contextual spell aliases only.
const fs = require('node:fs');
const path = require('node:path');
module.exports = [
  [fs.readFileSync(path.join(__dirname,'geis-invoke.runelle'),'utf8'),4],
  ['system art ward(x:Int)->Int geis false {return invoke add(x,1)} return invoke ward(2147483647)','Overflow'],
];
