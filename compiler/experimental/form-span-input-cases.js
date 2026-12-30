'use strict';
const source=require('node:fs').readFileSync(require('node:path').join(__dirname,
  'span-input.runelle'),'utf8').replaceAll('\r\n','\n');
if (require('node:crypto').createHash('sha256').update(source).digest('hex')!==
    '5ea332dfe832bf67b707fc5662f385aef1f8908a3ea5df8fd854d994f4f7cff4')
  throw Error('Unexpected span input fixture');
const min=-2147483648,max=2147483647;
const fields=[[],[0,3],[3,0],[1,1],[0,3,3,3],[3,0,-1,7],[0,3,3,4],
  [min,max],[max,min],[max,1],[min,-1],[0,0,max,1],[max,1,0,0],
  [0,3,0,0],[1,2,6,0],[max,3-max,min,max],[0,3,0x1000006,-0x1000000],[]];
const div=source.replace('add(s.start,s.width)','div(s.start,s.width)');
const access=source.replace('.all(consecutive)', '.at(1)');
const alias=source.slice(0,source.lastIndexOf('return rows'))+
  'fn compare(a:Spans,b:Spans)->Int{return sub(a.map(Offsets,endOffset).at(0),b.at(0).start)}\n'+
  'fn both(xs:Spans)->Int{return compare(xs,xs)}\nreturn both(rows(byte(input(),3)))';
module.exports={source,fields,programs:[source,div,access,alias]};
