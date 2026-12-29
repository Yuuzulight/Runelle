'use strict';
const {choose,pick}=require('./form-choose-cases');
const {strongest,trait,less,bind,pick:granted}=require('./form-grant-cases');
const incantation=`system
form Incantation(tier:Int, mana:Int, duration:Int)

art cast(spell:Incantation)->Int {
  return mul(spell.tier, 10)
}

return cast(generate Incantation(25, 100, 50))
`;
const identity='fn keep<V>(v:V)->V{return v} ';
const flag=pick.replace('pick','select');
const header='program '+identity+flag+trait+granted;
const comparator='fn less(x:Int,y:Int)->Bool{return lt(keep<Int>(x),select<Int>(true,y,0))} ';
const base=header+comparator+bind;
const mixed=base+'fn reduce(a:Int,b:Int)->Int{return keep<Int>(pick<Int>(a,b))} '+
  'return select<Int>(keep<Bool>(false),reduce(8,4),add(reduce(3,5),keep<Int>(6)))';
const spell=strongest.slice(0,strongest.lastIndexOf('return'))+
  'art hold<U>(v:U)->U{return v} '+
  'art either<T>(c:Bool,a:T,b:T)->T{return if c {a} else {b}} '+
  'art cast(a:Catalyst,b:Catalyst)->Int{return hold<Catalyst>(strongest<Catalyst>('+
  'either<Catalyst>(hold<Bool>(true),a,b),hold<Catalyst>(b))).stability} '+
  'return cast(generate Catalyst(250,80),generate Catalyst(250,60))';
const twins='program struct A(n:Int) struct B(n:Int) '+identity+
  'fn pair(x:A,y:B)->Int{return sub(keep<A>(x).n,keep<B>(y).n)} return pair(A(8),B(3))';
const faults=base.replace('lt(keep<Int>(x),select<Int>(true,y,0))','lt(div(x,y),0)');
const div='div(1,0)',ov='add(2147483647,1)';
const plain='program '+identity+'return ';
let deep=base+'fn f0(x:Int)->Int{return pick<Int>(x,1)} ';
for (let i=1;i<=12;i++) deep+='fn f'+i+'(x:Int)->Int{return add(f'+(i-1)+'(x),f'+(i-1)+'(x))} ';
deep+='return f12(0)';
// n distinct identity instances plus one ordinary and one granted selector.
function many(n) {
  const types=Array.from({length:n},(_,i)=>'S'+i);
  return 'program '+types.map(t=>'struct '+t+'(x:Int) ').join('')+identity+flag+trait+less+bind+granted+
    types.map((t,i)=>'fn f'+i+'()->Int{return keep<'+t+'>('+t+'(1)).x} ').join('')+
    'return select<Int>(true,pick<Int>(1,2),3)';
}
const cases=[
  [incantation,250],[choose,250],[strongest,250],[spell,60],
  [spell.replace('250,80','251,80'),80],[mixed,9],[twins,5],
  [plain+'keep<Int>(-2147483648)',-2147483648],
  [plain+'keep<Bool>(keep<Bool>(false))',false],
  ['program struct S(a:Int,b:Bool,c:Int,d:Bool) '+identity+
    'return keep<S>(S(1,true,2147483647,false)).c',2147483647],
  [plain+'keep<Int>(if true {3} else {'+div+'})',3],
  [plain+'keep<Int>('+ov+')','Overflow'],
  [faults+'return keep<Int>(pick<Int>('+ov+','+div+'))','Overflow'],
  [faults+'return select<Int>(true,7,keep<Int>(pick<Int>(2,0)))','Division'],
  [faults+'return if keep<Bool>(true){9}else{pick<Int>(2,0)}',9],
  [faults+'return select<Int>(eq('+div+',0),'+ov+',1)','Division'],
  [faults+'return pick<Int>(-2147483648,-1)','Overflow'],
  [header+less+bind+'return pick<Int>(keep<Int>(3),select<Int>(false,4,2))',2],
  [many(14),1],[deep,'Limit']
];
module.exports={cases,mixed,twins,identity,spell,deep,many,incantation,choose,strongest};
