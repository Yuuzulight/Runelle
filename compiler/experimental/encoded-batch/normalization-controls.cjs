'use strict';
// Run from the #149 Runelle checkout root. Redirect the exact pinned file.
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {createRequire}=require('node:module');
const {join}=require('node:path');
const local=createRequire(join(process.cwd(),'package.json'));
const {run}=local('./runelle/pure');
const {lower,verify}=local('./compiler/experimental/bytes-ir-v1');
const {encodeFrame,openFrame}=local('./compiler/experimental/bytes-frame-v1');
const src=Buffer.alloc(2772);
assert.equal(fs.readSync(0,src,0,src.length,null),2771);
const pinned=src.subarray(0,2771);
assert.equal(createHash('sha256').update(pinned).digest('hex'),
  'd4b4fc64cdfd092f14cacea048467c0eca08109187d72941f0df60fd6440769c');
const dir=fs.mkdtempSync('/tmp/runelle-normalization-');
const path=join(dir,'original.cjs');
let normalize;
try {
  fs.writeFileSync(path,pinned);
  normalize=require(path).normalizeAnalysisOutputs;
} finally {
  fs.unlinkSync(path);
  fs.rmdirSync(dir);
}
const url='data:image/png;base64,';
const header=Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001','hex');
function encoded(n) {
  const b=Buffer.alloc(n);
  header.copy(b);
  return b.toString('base64');
}
const good=encoded(24),big=encoded(256000);
let checks=0;
function eq(actual,expected) {assert.deepEqual(actual,expected);checks++;}
const chart=data=>({data});
const accepted=data=>normalize({charts:[chart(data)]}).charts.length;
const file=(name,data)=>({name,data});
eq(accepted(good),1);
eq(accepted(encoded(23)),0);
eq(accepted(big),1);
eq(accepted(encoded(256001)),0);
eq(big.length,341336);
eq(accepted(encoded(256500)),0);
eq(accepted(encoded(256501)),0);
eq(accepted(good+'AA=='),1);
eq(accepted(good+'AB=='),0);
eq(accepted(good+'AA'),0);
eq(accepted(good+'\n'),0);
eq(accepted(good+'AAA='),1);
eq(accepted(good+'AAB='),0);
eq(accepted(good+'AA_/'),0);
eq(accepted(good+'A\u0100AA'),0);
eq(accepted(good+'A'.repeat(300000)+'AAAA!AAA'),0);
const ascii=Buffer.from(header);
for(let i=12;i<16;i++) ascii[i]|=128;
eq(accepted(ascii.toString('base64')),1);
eq(normalize({charts:[null,chart(''),chart('!'),null,chart(good)]}).charts,[]);
const dataUrl=url+good;
eq(normalize({charts:[{data:null,dataUrl},{data:'',dataUrl},{data:0,dataUrl},{dataUrl}]})
  .charts,[{name:'Analysis chart',dataUrl},{name:'Analysis chart',dataUrl}]);
const empty=file('Empty',''),ok=file('x','YQ==');
eq(normalize({charts:Array(4).fill(chart(big)),files:[ok,empty]}).files,[empty]);
eq(normalize({charts:[chart(Buffer.alloc(256000).toString('base64')),...Array(3).fill(chart(big))],
  files:[file('q',big),ok]}).files,[file('q',big)]);
eq(normalize({files:[file('X','AB=='),ok,file('X','Yg=='),file('CON.txt',''),file('aux','')]}).files,[ok]);
eq(normalize({files:[...Array(8).fill(null),ok]}).files,[]);
const t={columns:['a\x00b','x'.repeat(255)+'😀'],rows:[[2,'\x7f'],['a']]};
eq(normalize({tables:[t]}).tables,[{columns:['a b','x'.repeat(255)+'\ud83d'],rows:[['',' ']]}]);
const many={columns:['a','b'],rows:Array(21).fill(['q'.repeat(250),'r'.repeat(250)])};
const one={columns:['b'],rows:[]};
eq(normalize({tables:[many,one]}).tables,[one]);
const almost={columns:['',''],rows:many.rows};
eq(normalize({tables:[almost,one]}).tables,[{columns:['',''],rows:many.rows.slice(0,20)}]);
console.log(checks+' source and format controls');
let errors=0;
function fault(code,fn) {
  assert.throws(fn,e=>e.detail?.code===code);
  errors++;
}
const length='program input Bytes return length(input())';
assert.equal(run(length,Buffer.alloc(256)),256);
fault('InputLimit',()=>run(length,Buffer.alloc(257)));
fault('InputLimit',()=>encodeFrame(Buffer.alloc(257)));
fault('MissingInput',()=>run(length));
fault('InvalidBytesFrame',()=>openFrame(new Uint8Array(265)));
fault('UnsupportedModules',()=>lower('program input Bytes import m.fn1 return fn1(0)'));
fault('UnsupportedStrings',()=>lower('program input Bytes strings return 0'));
fault('UnsupportedCollection',()=>lower('program input Bytes collection N(Int,64) return 0'));
fault('InvalidBytesIR',()=>verify(JSON.stringify([1,[[[],'Int',['prefix','Int',null,[]]]]])));
fault('Limit',()=>run('program fn keep(x:Int,i:Int)->Int{return x} return repeat(9998,0,keep)'));
console.log(errors+' expected profile rejections and one successful 256-byte input');
