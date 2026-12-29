'use strict';
// Exact #150 examples/system/strongest.runelle.
const strongest=`system
form Catalyst(potency:Int, stability:Int)
trait Stronger { art compare(Self, Self)->Bool }

art higher(a:Int, b:Int)->Bool {
  return lt(b, a)
}
art morePotent(a:Catalyst, b:Catalyst)->Bool {
  return lt(b.potency, a.potency)
}

grant Stronger for Int = higher;
grant Stronger for Catalyst = morePotent;

art strongest<T:Stronger>(a:T, b:T)->T {
  return if Stronger.compare(a, b) { a } else { b }
}

return strongest<Catalyst>(generate Catalyst(120, 80), generate Catalyst(250, 60)).potency
`;
const trait='trait Order {fn before(Self,Self)->Bool} ';
const pick='fn pick<T:Order>(a:T,b:T)->T{return if Order.before(a,b){a}else{b}} ';
const less='fn less(x:Int,y:Int)->Bool{return lt(x,y)} ';
const bind='impl Order for Int=less; ';
const base='program '+trait+less+bind+pick;
const exact=strongest.slice(0,strongest.lastIndexOf('return'));
const stability=strongest.replace(')).potency',')).stability');
const tie=stability.replace('120, 80','250, 80');
const reversePair=s=>s.replace(/(generate Catalyst\([^)]+\)), (generate Catalyst\([^)]+\))/,'$2, $1');
const twins='program struct A(x:Int) struct B(x:Int) '+trait+
  'fn small(a:A,b:A)->Bool{return lt(a.x,b.x)} fn large(a:B,b:B)->Bool{return lt(b.x,a.x)} '+
  'impl Order for A=small; impl Order for B=large; '+pick+
  'return sub(pick<B>(B(3),B(7)).x,pick<A>(A(3),A(7)).x)';
const opposite=base+'trait Rev {fn before(Self,Self)->Bool} '+
  'fn greater(x:Int,y:Int)->Bool{return lt(y,x)} impl Rev for Int=greater; '+
  pick.replace('pick','other').replaceAll('Order','Rev')+
  'return sub(other<Int>(1,9),pick<Int>(1,9))';
const throwing=base.replace('lt(x,y)','lt(div(x,y),1)');
const div='div(1,0)',ov='add(2147483647,1)';
const ordered=base.replace('lt(x,y)','if eq(x,1){lt('+div+',y)}else{lt('+ov+',y)}');
const bool='program '+trait+'fn cmp(x:Bool,y:Bool)->Bool{return x} impl Order for Bool=cmp; '+
  pick+'return pick<Bool>(false,true)';
let deep=base+'fn f0(x:Int)->Int{return pick<Int>(x,1)} ';
for(let i=1;i<=12;i++) deep+='fn f'+i+'(x:Int)->Int{return add(f'+(i-1)+'(x),f'+(i-1)+'(x))} ';
deep+='return f12(0)';
const cases=[
  [strongest,250],[reversePair(strongest),250],
  [stability,60],[stability.replace('120, 80','251, 80'),80],
  [tie,60],[reversePair(tie),80],
  [strongest.replace('compare(a, b)','compare(b, a)'),120],
  [strongest.replace('{ a } else { b }','{ b } else { a }'),120],
  [exact+'return strongest<Int>(-2147483648,2147483647)',2147483647],
  [exact+'return strongest<Int>(8,3)',8],
  [exact+'return strongest<Int>(strongest<Catalyst>(generate Catalyst(1,2),generate Catalyst(3,4)).potency,7)',7],
  [bool,true],[twins,4],[opposite,8],
  [base+pick.replace('pick','last').replace('before(a,b)','before(b,a)')+
    'return sub(last<Int>(1,8),pick<Int>(1,8))',7],
  ['program '+trait+pick+less+bind+'fn invoke()->Int{return pick<Int>(4,9)} return invoke()',4],
  [base+'return add(pick<Int>(2,9),pick<Int>(3,1))',3],
  [strongest.replace('120, 80','120, '+div),'Division'],
  [strongest.replace('250, 60','1, '+ov),'Overflow'],
  [throwing+'return pick<Int>(1,0)','Division'],
  [throwing+'return pick<Int>(-2147483648,-1)','Overflow'],
  [throwing+'return pick<Int>('+ov+','+div+')','Overflow'],
  [throwing+'return pick<Int>('+div+','+ov+')','Division'],
  [throwing+'return pick<Int>(1,'+ov+')','Overflow'],
  [throwing+'return if true {5} else {pick<Int>(1,0)}',5],
  [ordered+'return pick<Int>(1,2)','Division'],
  [ordered.replace('before(a,b)','before(b,a)')+'return pick<Int>(1,2)','Overflow'],
  [deep,'Limit']
];
module.exports={cases,strongest,trait,pick,less,bind,base,twins,opposite,deep};
