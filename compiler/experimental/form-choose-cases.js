'use strict';
// Exact #150 examples/system/choose.runelle.
const choose=`system
form Catalyst(potency:Int, stability:Int)

art choose<T>(second:Bool, a:T, b:T)->T {
  return if second { b } else { a }
}

return choose<Catalyst>(true, generate Catalyst(120, 80), generate Catalyst(250, 60)).potency
`;
const pick='fn pick<U>(c:Bool,x:U,y:U)->U{return if c {x} else {y}} ';
const other='fn other<T>(flag:Bool,x:T,y:T)->T{return if flag {y} else {x}} ';
const data='program struct A(v:Int) struct B(v:Int) ';
const mixed=data+pick+
  'fn a()->A{return pick<A>(true,A(7),A(11))} '+other+
  'fn b()->B{return other<B>(true,B(13),B(17))} '+
  'return pick<Int>(pick<Bool>(false,true,false),a().v,add(b().v,pick<B>(false,B(1),B(2)).v))';
const main=expr=>'program '+pick+'return '+expr;
const same='program '+pick+other+
  'return sub(other<Int>(true,1,9),pick<Int>(true,1,9))';
const div='div(1,0)',ov='add(2147483647,1)';
function instances(n) {
  let code='program '+pick;
  for (let i=0;i<n-1;i++) code+=pick.replace('pick','sel'+i);
  let body='pick<Int>(true,1,2)';
  for (let i=0;i<n-1;i++) body='sel'+i+'<Int>(true,'+body+',0)';
  return code+'return '+body;
}
let deep='program '+pick+'fn f0(x:Int)->Int{return pick<Int>(true,x,1)} ';
for (let i=1;i<=12;i++) deep+='fn f'+i+'(x:Int)->Int{return add(f'+(i-1)+'(x),f'+(i-1)+'(x))} ';
deep+='return f12(0)';
const cases=[
  [choose,250],[choose.replace('true','false'),120],[mixed,19],[same,8],
  [main('pick<Int>(true,-2147483648,2147483647)'),-2147483648],
  [main('pick<Int>(false,-2147483648,2147483647)'),2147483647],
  [main('pick<Bool>(true,false,true)'),false],
  [main('pick<Bool>(false,false,true)'),true],
  [main('pick<Int>(false,pick<Int>(true,1,2),7)'),7],
  [main('if true {7} else {pick<Int>(true,0,'+div+')}'),7],
  [main('pick<Int>(true,1,'+div+')'),'Division'],
  [main('pick<Int>(false,'+ov+','+div+')'),'Overflow'],
  [main('pick<Int>(eq('+div+',2),'+ov+',3)'),'Division'],
  [choose.replace('80',div),'Division'],[choose.replace('true','false').replace('60',ov),'Overflow'],
  [data+pick+'fn unused()->A{return pick<A>(true,A(1),A(2))} return pick<B>(false,B(3),B(4)).v',4],
  [instances(16),1],[deep,'Limit']
];
module.exports={choose,pick,mixed,same,main,data,deep,cases};
