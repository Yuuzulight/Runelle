'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {rows,source}=require('./pair-data');
const {hash,min,max}=require('./corpus');
const {input}=require('./runtime-record');
const read=name=>fs.readFileSync(path.join(__dirname,name),'utf8').replaceAll('\r\n','\n');

function cases() {
  const list=[...rows,[min,-32768],[max,-32768],[min,32767],[max,32767],
    [min,0],[max,0],[-1,-1],[1,-32768]];
  let state=0x50a12;
  function next() {
    state=(Math.imul(1664525,state)+1013904223)|0;
    return state;
  }
  for(let i=0;i<64;i++) list.push([next(),next()>>16]);
  return list;
}
function requests(argv) {
  if(argv.length===1 && argv[0]==='--probe') return cases();
  assert(argv.length===3 && argv[0]==='--case' &&
    argv.slice(1).every(s=>/^(?:0|-?[1-9][0-9]{0,9})$/.test(s)),'Usage: --probe or --case dividend divisor');
  const [x,y]=argv.slice(1).map(Number);
  input(x,y);
  return [[x,y]];
}
function prepare(target,argv) {
  const issuer=require('./runtime-grant')();
  const wire=read('runtime-manifest.json'),base=read('pair-manifest.json');
  const c=read('pair.c'),linux=target==='linux-x64';
  const caller=read(linux?'runtime-linux.s':'runtime-pack.c');
  const ref=linux?read('pair-linux.s'):null;
  const inputs=JSON.stringify([hash(c),hash(caller),ref?hash(ref):null]);
  const jobs=requests(argv).map(([x,y])=>{
    const frame=input(x,y);
    const session=issuer.begin(issuer.grant(target,x,y),target,frame.toString('hex'),source(x,y),wire,base);
    session.inputs(inputs);
    return {frame,session};
  });
  return {c,caller,ref,jobs};
}
function report(results) {
  if(results.length===1) console.log(JSON.stringify(results[0]));
  else {
    const ok=results.filter(r=>r.parts);
    console.log(JSON.stringify({calls:results.length,pairs:ok.length,
      distinct:new Set(ok.map(r=>JSON.stringify(r.parts))).size,
      division:results.filter(r=>r.fault==='Division').length,
      overflow:results.filter(r=>r.fault==='Overflow').length,
      digest:hash(JSON.stringify(results))}));
  }
}
module.exports={cases,requests,prepare,report};
