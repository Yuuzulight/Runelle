'use strict';
const fs=require('node:fs');
const {join}=require('node:path');
const assert=require('node:assert/strict');
const lexer=fs.readFileSync(join(__dirname,'../../../../lexer/lexer.runelle'),'utf8').replaceAll('\r\n','\n');
assert.equal(require('node:crypto').createHash('sha256').update(lexer).digest('hex'),
  'eac954e9cc88a5ab2aa5295ecf85121f7d5beaae3feb965d0f4135fb566fba74');
const extract=(start,end)=>lexer.slice(lexer.indexOf('fn '+start+'('),lexer.indexOf('fn '+end+'('));
const expression=lexer.match(/Token\(2,p,(repeat.*)\)/)[1];
const source='program input Bytes\n'+extract('digit','word')+extract('digits','spaces')+
  'fn endpoint(p:Int,n:Int)->Int { return '+expression+' }\nreturn endpoint(0,length(input()))';
module.exports={source,lexer};
