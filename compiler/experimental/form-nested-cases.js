'use strict';
const spell=`system form Core(tier:Int, ready:Bool) form Spell(cost:Int,core:Core,duration:Int)
art cast(s:Spell)->Int{return if s.core.ready {mul(s.core.tier,10)} else {div(1,0)}}
return cast(generate Spell(100,generate Core(25,true),50))`;
const pair=`program struct A(x:Int,y:Bool) struct B(x:Int,y:Bool) struct P(a:A,b:B)
fn build(x:A,y:B)->P{return P(x,y)}
fn second(p:P)->B{return p.b}
fn read(p:P)->Int{return if second(p).y {sub(second(p).x,p.a.x)}else{p.a.x}}
return read(build(A(2,false),B(13,true)))`;
const one='program struct A(x:Int) struct S(inner:A) ';
let deep=one+'fn f0(x:S)->Int{return x.inner.x} ';
for (let i=1;i<=12;i++) deep+='fn f'+i+'(x:S)->Int{return add(f'+(i-1)+'(x),f'+(i-1)+'(x))} ';
deep+='return f12(S(A(1)))';
const triple='program struct T(a:Int,b:Int,c:Bool) struct U(flag:Bool,t:T) return U(false,T(5,7,true)).t.';
const sibling='program struct F(x:Int,y:Bool) struct G(a:F,b:F) return G(F(7,false),F(9,true)).a.x';
const cases=[
  [spell,250],[spell.replace('25,true','25,false'),'Division'],
  [spell.replace('25,true','2147483647,true'),'Overflow'],
  [spell.replace('cast(generate','generate').replace('50))','50).duration'),50],
  [pair,11],[pair.replace('13,true','13,false'),2],
  [pair.replace('P(x,y)','P(A(y.x,x.y),B(x.x,y.y))'),-11],
  [pair.replace('return p.b','return if p.a.y {B(div(1,0),false)}else{p.b}'),11],
  [one+'return S(A(-2147483648)).inner.x',-2147483648],
  [one+'return div(S(A(-2147483648)).inner.x,-1)','Overflow'],
  [one+'fn pick(x:S)->S{return if false {S(A(div(1,0)))}else{x}} return pick(S(A(42))).inner.x',42],
  [triple+'a',5],[triple+'b',7],[triple+'c',true],[sibling,7],
  ['program struct V(a:Int,b:Int,c:Int,d:Bool) struct W(v:V) return W(V(1,2,3,true)).v.d',true],
  [sibling.replace('7,false','div(1,0),false').replace('9,true','add(2147483647,1),true'),'Division'],
  [sibling.replace('9,true','div(1,0),true'),'Division'],
  [sibling.replace('7,false','add(2147483647,1),false').replace('9,true','div(1,0),true'),'Overflow'],
  [deep,'Limit']
];
module.exports={cases,spell,pair,one,sibling,deep};
