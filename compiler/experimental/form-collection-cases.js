'use strict';
const base='program collection N(Int,3) ';
const root=e=>base+'return '+e;
const flags='program collection Flags(Bool,1) return Flags().push(true).at(0)';
const offsets=`program collection Offsets(Int,3)
fn last(xs:Offsets)->Int{return xs.at(sub(xs.size(),1))}
fn span(xs:Offsets)->Int{return sub(last(xs),xs.at(0))}
return span(Offsets().push(8).push(11).push(19))`;
const alias=base+'fn keep(a:N)->Int{return add(a.push(2).size(),a.size())} return keep(N().push(1))';
const small='program collection N(Int,1) return N().push(1).push(';
const full='N().push(1).push(2).push(3)';
const plus=xs=>xs.reduce((a,b)=>'add('+a+','+b+')');
// The seed costs 3 slots. 341 groups of four length-three copies cost
// another 4,092. One final singleton exactly fills the shared budget.
let header=base+'fn f0(x:N)->Int{return '+plus(Array(4).fill('x.push(3).size()'))+'} ';
for (let i=1;i<=10;i++) header+='fn f'+i+'(x:N)->Int{return add(f'+(i-1)+'(x),f'+(i-1)+'(x))} ';
const exact=plus([8,6,4,2,0].map(i=>'f'+i+'(x)').concat('N().push(0).size()'));
const budget=e=>header+'fn cost(x:N)->Int{return '+e+'} return cost(N().push(1).push(2))';
const filled=budget(exact),over=budget('add('+exact+',N().push(1).size())'),deep=budget('f10(x)');
const exhausted=exact.replace('f0(x)','add(x.push(3).size(),x.push(3).size())');
const capacityFirst=header+'fn cost(x:N,y:N)->Int{return add('+exhausted+',y.push(0).size())} '+
  'return cost(N().push(1).push(2),'+full+')';
const limit=header+'fn zero(x:N)->Int{return x.size()} '+
  Array.from({length:12},(_,i)=>{const prev=i?'z'+(i-1):'zero';
    return 'fn z'+i+'(x:N)->Int{return add('+prev+'(x),'+prev+'(x))} ';
  }).join('')+'return z11(N())';
const persistent=base+'fn extend(xs:N)->N{return xs.push(add(xs.at(0),1))} '+
  'fn check(xs:N)->Int{return add(mul(extend(xs).at(1),10),xs.size())} '+
  'return check(if true {N().push(4)}else{N().push(div(1,0))})';
const cases=[
  [persistent,51],[root('N().push(div(1,0)).at(add(2147483647,1))'),'Division'],
  [flags,true],[offsets,11],[alias,3],[root('N().size()'),0],
  [root('N().push(4).push(5).at(1)'),5],[root(full+'.at(2)'),3],
  [root('N().push(-2147483648).at(0)'),-2147483648],
  [root('N().push(2147483647).at(0)'),2147483647],
  [root('if false {N().at(0)}else{1}'),1],[root('N().at(0)'),'Bounds'],
  [root('N().push(1).at(-1)'),'Bounds'],[root('N().push(1).at(1)'),'Bounds'],
  [root(full+'.at(2147483647)'),'Bounds'],[root(full+'.at(-2147483648)'),'Bounds'],
  [root('N().at(div(1,0))'),'Division'],[small+'div(1,0)).size()','Division'],
  [small+'add(2147483647,1)).size()','Overflow'],[small+'2).at(div(1,0))','Capacity'],
  [root(full+'.push(4).size()'),'Capacity'],
  [base+'collection M(Int,3) fn sum(x:N,y:M)->Int{return add(x.at(0),y.at(0))} return sum(N().push(3),M().push(4))',7],
  ['program collection F(Bool,2) return F().push(true).push(false).at(1)',false],
  [filled,4093],[over,'Storage'],[deep,'Storage'],[capacityFirst,'Capacity'],[limit,'Limit']
];
module.exports={cases,offsets,flags,alias,filled,over,deep,capacityFirst,limit};
