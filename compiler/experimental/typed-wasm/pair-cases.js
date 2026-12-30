'use strict';
// Fixed sources, expected result or first fault and independently counted
// visits at the full budget. Every source has exactly two repeat sites.
const add='art s(x:Int,i:Int)->Int{return add(x,i)} ';
const id='art keep(x:Int,i:Int)->Int{return x} ';
const flip='art flip(x:Bool,i:Int)->Bool{return not(x)} ';
const trap='art trap(x:Int,i:Int)->Int{return div(x,0)} ';
const nesting=add+'art outer(x:Int,i:Int)->Int{return repeat(i,x,s)} ';
const edge='art keep(x:Bool,i:Int)->Bool{return x} art outer(x:Bool,i:Int)->Bool{return repeat(1,x,keep)} ';
const pairCases=[
  ['siblings',add+'return add(repeat(4,1,s),repeat(3,10,s))',20,28],
  ['seed',add+'return repeat(3,repeat(4,1,s),s)',10,26],
  ['count',add+'return repeat(repeat(2,2,s),1,s)',4,20],
  ['bool seed',flip+'return repeat(3,repeat(2,false,flip),flip)',true,15],
  ['bool test',flip+add+'return if repeat(3,false,flip) {repeat(3,1,s)} else {div(1,0)}',4,22],
  ['lazy arms',trap+add+'return if lt(1,2) {repeat(0,-7,s)} else {repeat(1,2,trap)}',-7,7],
  ['empty first',trap+add+'return add(repeat(0,1,trap),repeat(2,3,s))',5,13],
  ['inner step',nesting+'return repeat(5,10,outer)',20,48],
  ['inner Bool',flip+'art outer(x:Bool,i:Int)->Bool{return repeat(i,x,flip)} return repeat(4,true,outer)',true,27],
  ['zero outer',nesting+'return repeat(0,-3,outer)',-3,3],
  ['zero inner',trap+'art outer(x:Int,i:Int)->Int{return repeat(0,x,trap)} return repeat(4,5,outer)',5,15],
  ['helper twice',add+'art f(x:Int)->Int{return repeat(2,x,s)} return add(f(3),repeat(2,f(4),s))',10,31],
  ['first fault',trap+add+'return add(repeat(1,7,trap),repeat(2,2147483647,s))','Division',7],
  ['later overflow',add+'return repeat(2,repeat(1,2147483647,s),s)','Overflow',14],
  ['seed before range',trap+id+'return repeat(10001,repeat(1,0,trap),keep)','Division',8],
  ['inner range',id+'art outer(x:Int,i:Int)->Int{return repeat(-1,x,keep)} return repeat(3,0,outer)','Limit',6],
  ['late inner fault',trap+'art outer(x:Int,i:Int)->Int{return repeat(i,x,trap)} return repeat(3,2,outer)','Division',12],
  ['budget siblings',id+'return add(repeat(4996,1,keep),repeat(4997,2,keep))',3,10000],
  ['exhaust siblings',id+'return add(repeat(4997,1,keep),repeat(4997,2,keep))','Limit',10000],
  ['budget nested',edge+'return not(repeat(2499,false,outer))',true,10000],
  ['exhaust nested',edge+'return not(repeat(2500,false,outer))','Limit',10000],
  ['large product',id+'art outer(x:Int,i:Int)->Int{return repeat(10000,x,keep)} return repeat(10000,1,outer)','Limit',10000],
].map(([name,text,want,used])=>[name,'system '+text,want,used]);
module.exports={pairCases};
