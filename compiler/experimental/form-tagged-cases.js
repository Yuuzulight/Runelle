'use strict';
const {token,spell}=require('./form-payload-cases');
const cast=`system
form Core(mana:Int,ready:Bool,tier:Int)
element Rune(Empty,Power:Core,Flag:Bool)
trait Stronger {art compare(Self,Self)->Bool}
art hold<T>(x:T)->T{return x}
art choose<T>(flag:Bool,x:T,y:T)->T{return if flag {x}else{y}}
art strongest<T:Stronger>(x:T,y:T)->T{return if Stronger.compare(x,y){x}else{y}}
art higher(a:Rune,b:Rune)->Bool{
 return match(a){Empty()->false,Flag(f)->f,Power(p)->
   if p.ready {match(b){Power(q)->lt(q.tier,p.tier),Empty()->true,Flag(g)->not(g)}}
   else{lt(div(1,0),0)}}
}
grant Stronger for Rune=higher;
art cast(a:Rune,b:Rune)->Int{
 return match(hold<Rune>(strongest<Rune>(choose<Rune>(hold<Bool>(true),a,b),b))){
   Flag(x)->if x {1}else{0},Power(c)->mul(hold<Core>(c).tier,10),Empty()->div(1,0)}
}
return cast(generate Rune.Power(generate Core(8,true,25)),generate Rune.Power(generate Core(6,true,7)))`;
const twins=`program
struct A(x:Int) struct B(x:Int)
enum East(N,V:A) enum West(N,V:B)
trait Order {fn before(Self,Self)->Bool}
fn pick<T:Order>(x:T,y:T)->T{return if Order.before(x,y){x}else{y}}
fn high(a:East,b:East)->Bool{return match(a){N()->false,V(p)->match(b){N()->true,V(q)->lt(q.x,p.x)}}}
impl Order for East=high;
fn low(a:West,b:West)->Bool{return match(a){N()->false,V(p)->match(b){N()->true,V(q)->lt(p.x,q.x)}}}
impl Order for West=low;
return sub(match(pick<East>(East.V(A(8)),East.V(A(3)))){N()->0,V(p)->p.x},
match(pick<West>(West.V(B(8)),West.V(B(3)))){N()->0,V(p)->p.x})`;
const scalar=`program enum E(N,V:Int)
trait Order {fn before(Self,Self)->Bool}
fn high(a:E,b:E)->Bool{return match(a){N()->false,V(x)->match(b){N()->true,V(y)->lt(y,x)}}}
impl Order for E=high;
fn pick<T:Order>(a:T,b:T)->T{return if Order.before(a,b){a}else{b}}
fn id<T>(x:T)->T{return x}
return match(pick<E>(id<E>(E.V(2)),E.V(9))){N()->0,V(x)->x}`;
const first='generate Rune.Power(generate Core(8,true,25))';
const last='generate Rune.Power(generate Core(6,true,7))';
const tie=cast.replace('6,true,7','6,true,25').replace('mul(hold<Core>(c).tier,10)','hold<Core>(c).mana');
let deep='program struct P(x:Int) enum E(N,V:P) fn id<T>(x:T)->T{return x} '+
  'fn f0(e:E)->Int{return match(id<E>(e)){N()->0,V(p)->p.x}} ';
for (let i=1;i<=12;i++) deep+='fn f'+i+'(e:E)->Int{return add(f'+(i-1)+'(e),f'+(i-1)+'(e))} ';
deep+='return f12(E.V(P(1)))';
const cases=[
  [token,5],[spell,250],[cast,250],[twins,5],[scalar,9],[tie,6],
  [cast.replace('hold<Bool>(true)','hold<Bool>(false)'),70],
  [cast.replace(first,'generate Rune.Empty()'),70],
  [cast.replace(last,'generate Rune.Empty()'),250],
  [cast.replace(last,'generate Rune.Flag(true)'),1],
  [cast.replace(first,'generate Rune.Flag(false)'),70],
  [cast.replace(first,'generate Rune.Empty()').replace(last,'generate Rune.Empty()'),'Division'],
  [cast.replace('8,true','8,false'),'Division'],
  [cast.replace('8,true,25','8,true,2147483647'),'Overflow'],
  [cast.replace('8,true','8,false').replace('6,true','add(2147483647,1),true'),'Overflow'],
  [cast.replace('8,true','div(1,0),true').replace('6,true','add(2147483647,1),true'),'Division'],
  [cast.replace('true),a,b','true),a,generate Rune.Power(generate Core(div(1,0),false,0))'),'Division'],
  [twins.replace('lt(p.x,q.x)','lt(q.x,p.x)'),0],[deep,'Limit']
];
module.exports={cases,cast,twins,scalar,deep};
