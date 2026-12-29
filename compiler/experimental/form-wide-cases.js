'use strict';
const prior=require('./form-collection-cases');
const head='program collection N(Int,8) ';
const build=(name,items)=>name+'()'+items.map(x=>'.push('+x+')').join('');
const data=[-2147483648,-6,3,55,9,12,17,2147483647],full=build('N',data);
const read=i=>head+'return '+full+'.at('+i+')';
const offsets=`program collection Offsets(Int,8)
fn delta(xs:Offsets,i:Int)->Int{return sub(xs.at(i),xs.at(sub(i,1)))}
fn edge(xs:Offsets)->Int{return delta(xs,sub(xs.size(),1))}
return edge(Offsets().push(0).push(1).push(3).push(6).push(10).push(15).push(21).push(28))`;
const alias=head+`
fn append(n:Int,x:N,flag:Bool,y:N)->N{return if flag {x.push(n)}else{y.push(div(1,0))}}
fn inspect(a:N,b:N,c:N)->Int{return add(mul(a.size(),100),add(mul(b.at(7),10),c.at(7)))}
fn fork(x:N)->Int{return inspect(x,append(2,x,true,x),append(3,x,true,x))}
return fork(N().push(1).push(2).push(3).push(4).push(5).push(6).push(7))`;
const bool='program collection F(Bool,8) return '+build('F',[true,true,true,false,true,true,false,true]);
// Seven pushes cost 28 slots. Each group copies a length-seven value
// four times at eight slots per copy. All calls share one budget.
const plus=xs=>xs.reduce((a,b)=>'add('+a+','+b+')');
let group=head+'fn f0(x:N)->Int{return '+plus(Array(4).fill('x.push(0).size()'))+'} ';
for (let i=1;i<=6;i++) group+='fn f'+i+'(x:N)->Int{return add(f'+(i-1)+'(x),f'+(i-1)+'(x))} ';
const groups=[6,5,4,3,2,1,0].map(i=>'f'+i+'(x)');
const seven=build('N',data.slice(0,7));
const exact=plus(groups.concat(Array(4).fill('N().push(0).size()')));
const budget=e=>group+'fn cost(x:N)->Int{return '+e+'} return cost('+seven+')';
const filled=budget(exact),over=budget('add('+exact+',x.push(4).size())');
const capacityFirst=group+'fn cost(x:N,y:N)->Int{return add('+plus(groups.slice(0,-1))+
  ',y.push(0).size())} return cost('+seven+','+full+')';
const names=Array.from({length:16},(_,i)=>'p'+i);
const many=head+'fn ends('+names.map(x=>x+':N').join(',')+')->Int{return add(p0.at(0),p15.at(0))} '+
  'return ends('+names.map((_,i)=>'N().push('+i+')').join(',')+')';
const limit=prior.limit.replace('Int,3','Int,8');
// Keep a full original and two independently extended versions live.
// The selected arm returns all three blocks through a mixed signature.
const versions=head+`
fn pick(a:N,take:Bool,b:N)->N{return if take {a}else{b}}
fn score(a:N,b:N,c:N)->Int{return add(mul(a.at(7),100),add(mul(b.at(7),10),c.at(7)))}
fn runit(xs:N,ys:N)->Int{return score(ys,pick(xs.push(3),true,ys),pick(ys,false,xs.push(4)))}
return runit(`+seven+',N().push(1).push(1).push(1).push(1).push(1).push(1).push(1).push(2))';
const cases=[
  [versions,234],[versions.replace('true,ys','false,ys'),224],
  [versions.replace('true,ys','true,ys.push(0)'),'Capacity'],
  [offsets,7],[alias,723],[alias.replace('2,x,true','2,x,false'),'Division'],
  ...data.map((v,i)=>[read(i),v]),[read(8),'Bounds'],[read(-1),'Bounds'],
  [read(-2147483648),'Bounds'],[read(2147483647),'Bounds'],
  [head+'return '+full+'.push(0).size()','Capacity'],
  [head+'return '+full+'.push(div(1,0)).size()','Division'],
  [head+'return '+full+'.push(0).at(div(1,0))','Capacity'],
  [head+'return N().at(add(2147483647,1))','Overflow'],
  [head+'return N().size()',0],[bool+'.at(7)',true],[bool+'.at(3)',false],
  [head+'collection M(Int,1) fn pair(m:M,x:N)->Int{return add(m.at(0),x.at(6))} return pair(M().push(4),'+full+')',21],
  ...[4,5,6,7].map(n=>['program collection N(Int,'+n+') return '+build('N',data.slice(0,n))+'.at('+(n-1)+')',data[n-1]]),
  [many,15],[filled,4068],[over,'Storage'],[capacityFirst,'Capacity'],[limit,'Limit']
];
module.exports={cases,offsets,alias,filled,over,capacityFirst,limit,many};
