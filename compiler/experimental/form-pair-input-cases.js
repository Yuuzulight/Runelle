'use strict';
const source=require('node:fs').readFileSync(require('node:path').join(__dirname,
  'pair-input.runelle'),'utf8').replaceAll('\r\n','\n');
if (require('node:crypto').createHash('sha256').update(source).digest('hex')!==
    'fe94d47a1f4d0b7fe34d553f0592ce9c59a54148d6d68ee61fcb69679e82e59c')
  throw Error('Unexpected pair input fixture');
const max=2147483647,min=-2147483648;
const fields=[[],[min,true],[max,true],[0,false],[0,true],[12,true,7,true],[min,true,max,true],
  [max,true,0,true],[max,false,max,true],[min,true,-2,true],[0,true,max,true],
  [1,true,0,true],[max,false,min,false],[-12345678,true,16777215,false],[]];
const competing=source.replace('add(r.value,i)','if eq(i,0){div(1,r.value)}else{add(r.value,i)}');
const bounds=source.replace('xs.at(1)','xs.at(2)');
const alias=source.slice(0,source.lastIndexOf('return total'))+
  'fn both(a:Readings,b:Readings)->Int{return if eq(a.size(),0){0}else{if eq(a.map(Scores,score).size(),b.size()){b.at(0).value}else{0}}}\n'+
  'fn dup(xs:Readings)->Int{return both(xs,xs)}\nreturn dup(rows(byte(input(),3)))';
module.exports={source,fields,programs:[source,competing,bounds,alias]};
