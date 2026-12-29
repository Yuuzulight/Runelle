'use strict';
const fs = require('node:fs');
const source = fs.readFileSync('fold.runelle','utf8');
const { compile } = require('../linux-x64');
const { object, type } = compile(source,'linux-x64');
require('node:assert/strict').equal(type,'Int');
fs.writeFileSync('fold.o',object,{flag:'wx'});
