'use strict';
const {pack,statistics,ascii,bounds}=require('./form-module-cases');
const declarations=statistics.slice(statistics.indexOf('struct Sample'),statistics.indexOf('fn readNext'));
const callbacks=statistics.slice(statistics.indexOf('fn digit('),statistics.indexOf('fn collect('));
const samples=xs=>'Samples()'+xs.map(c=>'.push(Sample('+c+'))').join('');
const codes=Array.from({length:16},(_,i)=>48+i%10);
const mixed=[47,48,57,58,0,255,51,49,50,55,46,52,53,54,0,56];
function block(xs,projection,count=0,sum=0) {
  return pack('program import ascii.isDigit '+declarations+callbacks+
    'fn process(old:Stats,b:Batch)->Stats{return combine(old,b.items.filter(digit).map(Values,value))} '+
    'return process(Stats('+count+','+sum+'),Batch(0,'+samples(xs)+')).'+projection,ascii,bounds);
}
const digits=block(codes,'sum'),count=block(codes,'count');
const modules=[[digits,60],[count,16],[block(mixed,'sum',7,11),56],[block(mixed,'count',7,11),17],
  [block([],'sum',4,-2),-2],[block([47,58],'count',4,0),4],
  [block([49],'count',0,2147483647),'Overflow'],[block([49],'sum',2147483647,0),'Overflow'],
  [block([...codes,48],'sum'),'Capacity']];
const base='program '+declarations;
const single=base+'return Batch(1,Samples().push(Sample(42))).items.at(0).code';
const extend='fn extend(b:Batch,c:Int)->Batch{return Batch(add(b.pos,1),b.items.push(Sample(c)))} ';
const alias=base+extend+
  'fn score(x:Batch,y:Batch,z:Batch)->Int{return add(mul(add(x.pos,x.items.size()),100),add(mul(y.items.at(15).code,10),z.items.at(15).code))} '+
  'fn fork(b:Batch)->Int{return score(b,extend(b,2),extend(b,3))} return fork(Batch(10,'+samples(codes.slice(0,15))+'))';
const pick=base+'fn pick(a:Batch,t:Bool,v:Values,b:Batch)->Batch{return if t {a}else{b}} '+
  'return pick(Batch(1,Samples()),false,Values().push(9),Batch(2,'+samples(codes)+')).items.at(15).code';
const full=base+extend+'return extend(Batch(0,'+samples(codes)+'),7).pos';
const flags='program collection Flags(Bool,16) struct State(ok:Bool,values:Flags) '+
  'fn f(s:State)->State{return State(not(s.ok),s.values.push(s.ok))} return f(State(false,Flags())).';
const twin='program collection N(Int,16) struct A(i:Int,x:N) struct B(i:Int,x:N) '+
  'fn move(a:A)->B{return B(a.i,a.x)} return move(A(2,N().push(4))).x.at(0)';
const fault=base+'return Batch(div(1,0),Samples().push(Sample(add(2147483647,1)))).items.size()';
const over=base+'return Batch(0,Samples().push(Sample(div(1,0)))).pos';
const prior=require('./form-sixteen-cases');
const wrap=s=>s.replace('collection N(Int,16)','collection N(Int,16) struct State(pos:Int,x:N)')
  .replace('return cost(', 'fn carry(s:State)->Int{return cost(s.x)} return carry(State(0,')+')';
const filled=wrap(prior.filled),storage=wrap(prior.over);
let limit=base+'fn g0(b:Batch)->Int{return b.pos} ';
for(let i=1;i<=12;i++) limit+='fn g'+i+'(b:Batch)->Int{return add(g'+(i-1)+'(b),g'+(i-1)+'(b))} ';
limit+='return g12(Batch(0,Samples()))';
const cases=[
  [single,42],[alias,2523],[pick,53],[pick.replace('false','true'),'Bounds'],
  [full,'Capacity'],[full.replace('Batch(0,','Batch(2147483647,'),'Overflow'],
  [flags+'ok',true],[flags+'values.at(0)',false],[twin,4],[fault,'Division'],[over,'Division'],
  [base+'return Batch(-2147483648,Samples()).pos',-2147483648],
  [base+'return Batch(1,Samples()).items.at(-1).code','Bounds'],
  [base+'return if true {Batch(1,Samples())}else{Batch(div(1,0),Samples())}.pos',1],
  [base+'return Stats(3,div(1,0)).count','Division'],
  [base+'return Stats(2147483647,-2147483648).sum',-2147483648],
  [filled,3976],[storage,'Storage'],[limit,'Limit']
];
module.exports={cases,modules,digits,count,single,twin,flags,alias,pick,filled,storage,limit};
