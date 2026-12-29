'use strict';
const {incantation,choose,strongest,mixed,spell,deep,many}=require('./form-mono-cases');

// One generic definition and two ordinary grants, no tuneA/tuneB bodies.
const rich=`program
struct A(power:Int,ready:Bool)
struct B(power:Int,ready:Bool)
trait Order {fn before(Self,Self)->Bool}
fn best<T:Order>(l:T,r:T)->T{return if Order.before(l,r){l}else{r}}
fn boost(n:Int)->Int{return add(n,div(12,n))}
fn left(a:A,b:A)->Bool{return if a.ready {lt(b.power,A(boost(a.power),true).power)} else {false}}
impl Order for A=left;
fn right(a:B,b:B)->Bool{return if a.ready {lt(B(boost(a.power),true).power,b.power)} else {false}}
impl Order for B=right;
return sub(best<A>(A(8,true),A(4,false)).power,best<B>(B(8,true),B(4,false)).power)`;
const bool='program fn take<T>(c:Bool,a:T,b:T)->T{return if c {a}else{b}} return take<Bool>(false,true,false)';
const lazy=rich.replace('8,true','0,false');
const fault=rich.replace('8,true','0,true');

// z0() costs two visits. zn() costs two plus twice z(n-1).
// Appending add(acc,zn()) therefore costs 4*2^n-1 visits.
function boundary(n) {
  let source='program fn keep<T>(x:T)->T{return x} fn z0()->Int{return 0} ';
  for (let i=1;i<=10;i++) source+='fn z'+i+'()->Int{return add(z'+(i-1)+'(),z'+(i-1)+'())} ';
  let expr='keep<Int>(0)',remaining=n-3;
  for (let i=10;i>=0;i--) {
    const cost=4*2**i-1;
    while (remaining>=cost && remaining-cost!==1) {
      expr='add('+expr+',z'+i+'())';
      remaining-=cost;
    }
  }
  while (remaining>=2) { expr='keep<Int>('+expr+')'; remaining-=2; }
  if (remaining) throw Error('Unexpected fuel remainder');
  return source+'return '+expr;
}
const full=boundary(10000),over=boundary(10001);
const cases=[
  [incantation,250],[choose,250],[strongest,250],[spell,60],[mixed,9],
  [strongest.slice(0,strongest.lastIndexOf('return'))+'return strongest<Int>(3,9)',9],
  [rich,4],[lazy,0],[fault,'Division'],
  [fault.replace('A(4,false)','A(add(2147483647,1),false)'),'Overflow'],
  [fault.replace('B(8,true)','B(add(2147483647,1),true)'),'Division'],
  [bool,false],[many(14),1],[full,0],[over,'Limit'],[deep,'Limit']
];
module.exports={cases,rich,bool,full,over,deep};
