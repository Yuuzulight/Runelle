'use strict';
const spell=`system element Rune(Empty,Power:Int,Ready:Bool)
art cast(x:Rune)->Int{return match(x){Ready(b)->if b {1}else{0},Power(n)->mul(n,10),Empty()->div(1,0)}}
return cast(generate Rune.Power(25))`;
const nested='program enum E(A:Int) fn f(x:Int)->Int{'+
  'return match(E.A(2)){A(y)->match(E.A(3)){A(z)->add(x,add(y,z))}}} return f(5)';
const twin=`program enum A(No,Yes:Int) enum B(No,Yes:Int)
fn score(a:A,b:B)->Int{return match(a){No()->0,Yes(x)->match(b){Yes(y)->sub(x,y),No()->x}}}
return score(A.Yes(21),B.Yes(8))`;
const four=`program enum E(Zero,First:Int,Flag:Bool,Last:Int)
fn pick(flag:Bool)->E{return if flag {E.Last(-2147483648)}else{E.First(2147483647)}}
fn read(e:E)->Int{return match(e){Last(x)->x,First(y)->y,Flag(b)->div(1,0),Zero()->0}}
return read(pick(true))`;
const pass='program enum E(N,V:Int) fn sum(a:Int,b:Int)->Int{return add(a,b)} '+
  'return add(2,match(E.V(4)){V(x)->sum(3,match(E.V(7)){V(y)->add(x,y),N()->x}),N()->0})';
let deep='program enum E(N,V:Int) fn f0(e:E)->Int{return match(e){N()->0,V(x)->x}} ';
for (let i=1;i<=12;i++) deep+='fn f'+i+'(e:E)->Int{return add(f'+(i-1)+'(e),f'+(i-1)+'(e))} ';
deep+='return f12(E.V(1))';
const cases=[
  [spell,250],[spell.replace('Power(25)','Empty()'),'Division'],
  [spell.replace('Power(25)','Ready(true)'),1],[spell.replace('Power(25)','Ready(false)'),0],
  [spell.replace('25','2147483647'),'Overflow'],[spell.replace('25','div(1,0)'),'Division'],
  ['program enum E(A,B:Int) return match(E.A()){B(x)->div(x,0),A()->42}',42],
  [nested,10],[pass,16],[twin,13],[twin.replace('B.Yes(8)','B.No()'),21],
  [twin.replace('21','div(1,0)').replace('Yes(8)','Yes(add(2147483647,1))'),'Division'],
  [twin.replace('A.Yes(21)','A.No()').replace('Yes(8)','Yes(add(2147483647,1))'),'Overflow'],
  [four,-2147483648],[four.replace('pick(true)','pick(false)'),2147483647],
  ['program enum E(N,V:Bool) return match(E.V(false)){N()->false,V(b)->not(b)}',true],
  ['program enum E(N,V:Int) return match(match(E.V(7)){N()->E.N(),V(x)->E.V(add(x,1))}){N()->0,V(y)->y}',8],
  [spell.replace('25','div(1,0)').replace('mul(n,10)','add(2147483647,1)'),'Division'],
  [spell.replace('25','add(2147483647,1)').replace('mul(n,10)','div(1,0)'),'Overflow'],
  [deep,'Limit']
];
module.exports={cases,spell,twin,deep};
