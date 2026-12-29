'use strict';
const head='program collection N(Int,8) ';
const values=xs=>'N()'+xs.map(v=>'.push('+v+')').join('');
const run=(xs,seed,body)=>head+'fn step(a:Int,v:Int,i:Int)->Int{return '+body+'} return '+
  values(xs)+'.fold('+seed+',step)';
const plus='fn plus(total:Int,v:Int,i:Int)->Int { return add(total,v) }';
const digits='program collection Values(Int,8) '+plus+
  ' fn combine(old:Int,vs:Values)->Int{return vs.fold(old,plus)} '+
  'return combine(10,Values().push(3).push(1).push(4).push(1).push(5).push(9).push(2).push(6))';
const step='add(mul(a,10),add(v,i))';
const ordered=run([3,6],0,step);
const full=Array(8).fill(1);
const flags='program collection F(Bool,8) fn count(a:Int,v:Bool,i:Int)->Int{return if v {add(a,i)}else{a}} '+
  'return F().push(true).push(false).push(true).push(true).fold(7,count)';
const bool=head+'fn flip(a:Bool,v:Int,i:Int)->Bool{return if eq(i,0){false}else{not(a)}} '+
  'return N().push(3).push(7).fold(true,flip)';
const boolFault=bool.replace('not(a)','eq(div(1,0),1)');
const alias=head+plus+' fn grow(xs:N)->N{return xs.push(7)} '+
  'fn reduce(xs:N)->Int{return add(grow(xs).fold(xs.at(0),plus),xs.size())} return reduce(N().push(4).push(5))';
const nested=head+plus+' fn next(a:Int,v:Int,i:Int)->Int{return N().push(v).push(i).fold(a,plus)} '+
  'return N().push(3).push(4).fold(N().push(5).fold(1,plus),next)';
const alternate=head+plus+' fn minus(a:Int,v:Int,i:Int)->Int{return sub(a,v)} return N().push(1).fold(4,plus)';
const prior=require('./form-wide-cases').filled;
const prefix=prior.slice(0,prior.indexOf('fn cost'));
const sum=[6,5,4,3,2,1,0].map(i=>'f'+i+'(x)').reduce((a,b)=>'add('+a+','+b+')');
// Receiver and seed together spend 4095 slots. The first body fills
// the final slot and the second body must fail on a further push.
const storage=prefix+'fn copy(a:Int,v:Int,i:Int)->Int{return add(a,N().push(v).size())} '+
  'fn cost(x:N)->Int{return N().push(1).push(2).fold('+sum+',copy)} '+
  prior.slice(prior.lastIndexOf('return cost'));
const filled=storage.replace('add(a,N().push(v).size())','if eq(i,0){add(a,N().push(v).size())}else{a}');
let limit=head+'fn f0(v:Int)->Int{return v} ';
for (let i=1;i<=12;i++) limit+='fn f'+i+'(v:Int)->Int{return add(f'+(i-1)+'(v),f'+(i-1)+'(v))} ';
limit+='fn step(a:Int,v:Int,i:Int)->Int{return f12(v)} return N().push(0).fold(1,step)';
const cases=[
  [digits,41],[ordered,37],[run([6,3],0,step),64],[run(full,0,step),12345678],
  [run([],42,'div(1,0)'),42],[run([],'div(1,0)','0'),'Division'],
  [run(['add(2147483647,1)'],'div(1,0)','0'),'Overflow'],
  [run([...full,0],'div(1,0)','0'),'Capacity'],
  [run([1],'N().at(0)','div(1,0)'),'Bounds'],
  [run([1],'div(1,0)','add(2147483647,1)'),'Division'],
  [run([0,1],2147483647,'add(a,v)'),'Overflow'],
  [run([-1],-2147483648,'div(a,v)'),'Overflow'],
  [run([0,1],0,'if eq(i,0){div(a,v)}else{add(2147483647,1)}'),'Division'],
  [run([1,0],2147483647,'if eq(i,0){add(a,v)}else{div(1,v)}'),'Overflow'],
  [run(full,0,'if eq(i,7){div(1,0)}else{a}'),'Division'],
  ['program collection F(Bool,8) fn xor(a:Bool,v:Bool,i:Int)->Bool{return if v {not(a)}else{a}} return F().push(false).push(true).fold(false,xor)',true],
  [flags,12],[bool,true],[boolFault,'Division'],[alias,22],[nested,14],[alternate,5],
  [storage,'Storage'],[filled,4065],[limit,'Limit']
];
module.exports={cases,digits,ordered,plus,flags,alternate,nested,storage,filled,limit};
