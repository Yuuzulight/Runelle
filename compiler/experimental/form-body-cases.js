'use strict';
// Independently written concrete witnesses. Comparator direction differs
// between A and B despite the identical nominal layouts.
const header=`program
struct A(power:Int,ready:Bool)
struct B(power:Int,ready:Bool)
trait Order {fn before(Self,Self)->Bool}
fn up(a:A,b:A)->Bool{return lt(b.power,a.power)}
fn down(a:B,b:B)->Bool{return lt(a.power,b.power)}
impl Order for A=up;
impl Order for B=down;
fn best<T:Order>(a:T,b:T)->T{return if Order.before(a,b){a}else{b}}
fn boost(x:Int,n:Int)->Int{return add(x,div(12,n))}
`;
const pair=header+`
fn tune(a:A,b:A,n:Int)->A{
  return if a.ready {A(boost(best<A>(a,b).power,n),not(b.ready))} else {b}
}
fn adjust(first:B,next:B,scale:Int)->B{
  return if first.ready {B(boost(best<B>(first,next).power,scale),not(next.ready))} else {next}
}
return sub(tune(A(8,true),A(4,false),2).power,adjust(B(8,true),B(4,false),3).power)`;
const plain=`program struct A(x:Int) struct B(x:Int)
fn f(a:A)->Int{return mul(a.x,a.x)}
fn g(b:B)->Int{return mul(b.x,b.x)}
return add(f(A(3)),g(B(4)))`;
const eager=pair.replace('8,true','8,false').replace('4,false','div(1,0),false');
const flag=pair.slice(0,pair.lastIndexOf('return'))+
  'return adjust(B(2,true),B(1,false),1).ready';
const cases=[
  [pair,6],[flag,true],[flag.replace('B(1,false)','B(1,true)'),false],
  [pair.replace('8,true','8,false').replace('false),2','false),0'),-4],
  [pair.replace('8,true','2147483647,true'),'Overflow'],
  [pair.replace('false),3','false),0'),'Division'],
  [pair.replace('false),2','false),0').replace('B(8,true)','B(add(2147483647,1),true)'),'Division'],
  [pair.replace('false),2','false),-2'),-6],
  [eager,'Division'],[plain,25],[plain.replace('B(4)','B(50000)'),'Overflow']
];
module.exports={cases,pair,plain};
