'use strict';
// The sibling source module already checks the entire lexer SHA-256.
const {lexer}=require('../endpoint/source');
const extract=(start,end)=>lexer.slice(lexer.indexOf('fn '+start+'('),lexer.indexOf('fn '+end+'('));
const expression=lexer.match(/Token\(1,p,(repeat.*)\)/)[1];
const source='program input Bytes\n'+extract('digit','letter')+extract('word','space')+
  extract('words','digits')+'fn endpoint(p:Int,n:Int)->Int { return '+expression+
  ' }\nreturn endpoint(0,length(input()))';
module.exports={source,lexer};
