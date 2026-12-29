'use strict';
const {pipeline,codes}=require('./form-map-cases');
const sum='fold(0,plus)';
const all=Array.from({length:16},(_,i)=>48+i%10);
const mixed=[...codes,50,55,46,52,53,54,0,56];
const digits=pipeline(all,sum,true);
const modules=[[digits,60],[pipeline(mixed,sum,true),45],[pipeline(codes,sum,true),13],
  [pipeline([],sum,true),0],[pipeline(all,'at(15)',true),5],[pipeline(mixed,'at(9)',true),8],
  [pipeline(all,'at(16)',true),'Bounds'],[pipeline(Array(17).fill(48),sum,true),'Capacity']];
const head='program collection N(Int,16) ';
const build=(xs,name='N')=>name+'()'+xs.map(x=>'.push('+x+')').join('');
const data=[-2147483648,-6,0,3,4,9,17,44,57,32,0,1,2,3,-7,2147483647];
const full=build(data),prefix=build(data.slice(0,15));
const read=i=>head+'return '+full+'.at('+i+')';
const alias=head+'fn append(a:N,v:Int,b:N,use:Bool)->N{return if use {a.push(v)}else{b}} '+
  'fn score(a:N,b:N,c:N)->Int{return add(mul(a.size(),100),add(mul(b.at(15),10),c.at(15)))} '+
  'fn fork(xs:N)->Int{return score(xs,append(xs,2,xs,true),append(xs,3,xs,true))} return fork('+prefix+')';
const flags='program struct Flag(on:Bool) collection F(Flag,16) '+
  'fn flip(f:Flag,i:Int)->Flag{return Flag(not(f.on))} fn keep(f:Flag,i:Int)->Bool{return f.on} '+
  'return '+build(all.map((_,i)=>'Flag('+(i!==15)+')'),'F')+'.map(flip).filter(keep).at(0).on';
const small=head+'collection T(Int,2) fn id(v:Int,i:Int)->Int{return v} '+
  'fn grow(a:T,b:N)->N{return a.map(N,id).push(b.at(15))} return grow(T().push(1).push(2),'+full+').at(2)';
const last=body=>head+'fn f(v:Int,i:Int)->Int{return '+body+'} return '+full+'.map(f).at(0)';
const keep=head+'fn p(v:Int,i:Int)->Bool{return true} return '+full+'.filter(p).at(15)';
const total=head+'fn f(a:Int,v:Int,i:Int)->Int{return add(a,i)} return '+full+'.fold(0,f)';
// 120 slots build the receiver. Each of 31 groups spends 8*16 more.
const add=xs=>xs.reduce((a,b)=>'add('+a+','+b+')');
let groups=head+'fn g0(x:N)->Int{return '+add(Array(8).fill('x.push(0).size()'))+'} ';
for (let i=1;i<=4;i++) groups+='fn g'+i+'(x:N)->Int{return add(g'+(i-1)+'(x),g'+(i-1)+'(x))} ';
const body=add([4,3,2,1,0].map(i=>'g'+i+'(x)').concat(Array(8).fill('N().push(1).size()')));
const budget=e=>groups+'fn cost(x:N)->Int{return '+e+'} return cost('+prefix+')';
const filled=budget(body),over=budget('add('+body+',x.push(0).size())');
const nine='program collection N(Int,9) return '+build(data.slice(0,9))+'.at(8)';
const limit=require('./form-record-cases').limit.replace('Sample,8','Sample,16');
const cases=[
  [nine,57],[alias,1523],[flags,true],[small,2147483647],[keep,2147483647],[total,120],
  [head+'return N().size()',0],[head+'return '+full+'.size()',16],
  ...data.map((v,i)=>[read(i),v]),[read(-1),'Bounds'],[read(16),'Bounds'],
  [head+'return '+full+'.push(1).size()','Capacity'],
  [head+'return '+full+'.push(div(1,0)).size()','Division'],
  [head+'return '+full+'.at(add(2147483647,1))','Overflow'],
  [last('if eq(i,15){add(v,1)}else{v}'),'Overflow'],
  [last('if eq(i,0){div(1,0)}else{add(v,1)}'),'Division'],
  [filled,3976],[over,'Storage'],[limit,'Limit']
];
module.exports={cases,modules,alias,flags,small,read,filled,over,limit,digits};
