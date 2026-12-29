'use strict';
const fs=require('node:fs');
const path=require('node:path');
const read=file=>fs.readFileSync(path.join(__dirname,'../..',file),'utf8').replace(/\r\n/g,'\n');
const ascii=read('stdlib/ascii.runelle'),bounds=read('stdlib/bounds.runelle');
const statistics=read('examples/statistics/digits.runelle');
for (const [source,digest] of [
  [ascii,"4efee914a1c52af4f813ababc5722fe42ea2825e3903c7e25f55be0350fc6c4e"],
  [bounds,"534820e0e0e014cb8c0500c6daacf7b84d06659d44f2253b2bcaaf5fdc1f3cd9"],
  [statistics,"038b5b97cf6e3fc495fddd664e049931744cda60b2a374eaa5d8449f54e53062"]
]) require("node:assert/strict").equal(require("node:crypto").createHash("sha256").update(source).digest("hex"),digest);
const plus=require('./form-fold-cases').plus;
const pack=(s,...units)=>JSON.stringify([s,units]);
const digits=pack('program import ascii.isDigit collection Codes(Int,8) '+plus+
  ' fn digitSum(a:Int,c:Int,i:Int)->Int{return if isDigit(c){plus(a,sub(c,48),i)}else{a}} '+
  'return Codes().push(47).push(48).push(57).push(58).fold(0,digitSum)',ascii,bounds);
const lib='module sums export '+plus;
const entry='program import sums.plus collection N(Int,8) return N().push(3).push(6).fold(1,plus)';
const direct=pack(entry,lib);
const left='module left fn own(x:Int)->Int{return add(x,1)} '+
  'export fn l(a:Int,v:Int,i:Int)->Int{return add(a,own(v))}';
const right='module right fn own(x:Int)->Int{return mul(x,3)} '+
  'export fn r(a:Int,v:Int,i:Int)->Int{return sub(a,own(v))}';
const collision=pack('program import left.l import right.r collection N(Int,8) '+
  'fn own(x:Int)->Int{return mul(x,10)} fn reduce(xs:N)->Int{return xs.fold(xs.fold(own(1),l),r)} '+
  'return reduce(N().push(2).push(5))',right,left);
const shared='module common export fn bump(v:Int)->Int{return add(v,1)}';
const a='module a import common.bump export fn first(v:Int)->Int{return bump(v)}';
const b='module b import common.bump export fn second(v:Int)->Int{return mul(bump(v),2)}';
const diamond=pack('program import a.first import b.second collection N(Int,8) '+
  'fn step(x:Int,v:Int,i:Int)->Int{return add(x,sub(second(v),first(v)))} return N().push(7).fold(1,step)',a,b,shared);
const flags=pack('program import checks.test collection B(Bool,8) return B().push(false).push(true).fold(true,test)',
  'module checks export fn test(a:Bool,v:Bool,i:Int)->Bool{return if a {v}else{eq(i,1)}}');
const downstream='module chain import left.l import right.r export fn mix(a:Int,v:Int,i:Int)->Int{return l(r(a,v,i),v,i)}';
const chain=pack('program import chain.mix collection N(Int,8) return N().push(2).fold(7,mix)',downstream,left,right);
const fail='module sums export fn plus(a:Int,v:Int,i:Int)->Int{return if eq(i,0){div(a,v)}else{add(2147483647,1)}}';
let slow='module sums fn f0(x:Int)->Int{return x} ';
for(let i=1;i<=12;i++) slow+='fn f'+i+'(x:Int)->Int{return add(f'+(i-1)+'(x),f'+(i-1)+'(x))} ';
const limit=pack(entry,slow+'export fn plus(a:Int,v:Int,i:Int)->Int{return f12(i)}');
const cases=[
  [digits,9],[direct,10],[collision,-2],[diamond,9],[flags,true],[chain,4],
  [pack(entry.replace('.push(3).push(6)',''),fail),1],
  [pack(entry.replace('push(3)','push(0)'),fail),'Division'],
  [pack(entry,fail),'Overflow'],
  [pack(entry.replace('fold(1','fold(N().at(0)'),fail),'Bounds'],
  [pack(entry.replace('push(3)','push(div(1,0))').replace('fold(1','fold(add(2147483647,1)'),lib),'Division'],
  [pack(entry.replace('.push(3)','.push(0)'.repeat(8)),fail),'Capacity'],
  [pack(entry.replace('push(3)','push(2147483647)'),lib),'Overflow'],[limit,'Limit']
];
module.exports={pack,statistics,ascii,bounds,lib,entry,direct,collision,diamond,digits,limit,cases};
