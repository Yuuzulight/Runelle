'use strict';
const {incantation,choose,strongest}=require('./form-mono-cases');
const {spell}=require('./form-nested-cases');
const cast=`system
form Core(tier:Int,ready:Bool)
form Spell(cost:Int,core:Core,duration:Int)
trait Stronger {art compare(Self,Self)->Bool}
art hold<T>(x:T)->T{return x}
art choose<T>(flag:Bool,x:T,y:T)->T{return if flag {x}else{y}}
art strongest<T:Stronger>(x:T,y:T)->T{return if Stronger.compare(x,y){x}else{y}}
art higher(a:Spell,b:Spell)->Bool{
  return if a.core.ready {lt(b.core.tier,a.core.tier)}else{lt(div(1,0),0)}
}
grant Stronger for Spell=higher;
art cast(a:Spell,b:Spell)->Int{
  return mul(hold<Core>(strongest<Spell>(choose<Spell>(hold<Bool>(true),a,b),hold<Spell>(b)).core).tier,10)
}
return cast(generate Spell(9,generate Core(25,true),8),generate Spell(12,generate Core(7,true),6))`;
const twins=`program
struct Left(x:Int,ready:Bool) struct Right(x:Int,ready:Bool)
struct A(tag:Int,c:Left) struct B(tag:Int,c:Right)
trait Order {fn before(Self,Self)->Bool}
fn pick<T:Order>(x:T,y:T)->T{return if Order.before(x,y){x}else{y}}
fn high(a:A,b:A)->Bool{return lt(b.c.x,a.c.x)}
impl Order for A=high;
fn low(a:B,b:B)->Bool{return lt(a.c.x,b.c.x)}
impl Order for B=low;
return sub(pick<A>(A(11,Left(8,true)),A(12,Left(3,true))).tag,
           pick<B>(B(21,Right(8,true)),B(22,Right(3,true))).tag)`;
const tie=cast.replace('7,true','25,true').replace('hold<Core>(', 'hold<Spell>(').replace('.core).tier',').duration');
let deep='program struct V(x:Int) struct S(v:V) fn keep<T>(x:T)->T{return x} fn f0(x:S)->Int{return keep<S>(x).v.x} ';
for (let i=1;i<=12;i++) deep+='fn f'+i+'(x:S)->Int{return add(f'+(i-1)+'(x),f'+(i-1)+'(x))} ';
deep+='return f12(S(V(1)))';
const cases=[
  [incantation,250],[choose,250],[strongest,250],[spell,250],[cast,250],[twins,-11],[tie,60],
  [cast.replace('hold<Bool>(true)','hold<Bool>(false)'),70],
  [cast.replace('25,true','25,false'),'Division'],
  [cast.replace('25,true','2147483647,true'),'Overflow'],
  [cast.replace('25,true','25,false').replace('7,true','add(2147483647,1),true'),'Overflow'],
  [cast.replace('9,generate','div(1,0),generate').replace('7,true','add(2147483647,1),true'),'Division'],
  [cast.replace('true),a,b','true),a,generate Spell(div(1,0),b.core,5)'),'Division'],
  [twins.replace('a.c.x,b.c.x','b.c.x,a.c.x'),-10],
  [twins.replace('a.c.x,b.c.x','Right(a.c.x,true).x,b.c.x'),-11],
  [deep,'Limit']
];
module.exports={cases,cast,twins,deep};
