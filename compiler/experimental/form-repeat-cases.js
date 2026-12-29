'use strict';
const {statistics,ascii,bounds,pack}=require('./form-module-cases');
// Keep both original repeat sites, block boundaries and aggregate callbacks.
// Replace the unavailable Bytes read with a deterministic per-block ramp.
const scan=statistics.slice(0,statistics.indexOf('fn format'))
  .replace('program input Bytes strings','program').replace('byte(input(),b.pos)','add(48,i)');
const project=(n,field)=>pack(scan+'return scan('+n+',div('+n+',16)).'+field,ascii,bounds);
const sum=project(35,'sum'),count=project(35,'count');
const modules=[[project(0,'count'),0],[project(1,'count'),1],[project(16,'sum'),45],
  [project(17,'count'),11],[sum,93],[count,23],[project(-1,'sum'),'Limit'],[project(256,'sum'),720]];

const base='program collection N(Int,16) struct Batch(pos:Int,items:N) struct Stats(count:Int,sum:Int) ';
const step='fn step(b:Batch,i:Int)->Batch{return Batch(add(b.pos,1),b.items.push(add(b.pos,i)))} ';
const loop=(n,seed='0',field='pos')=>base+step+'return repeat('+n+',Batch('+seed+',N()),step).'+field;
const last=loop(16,0,'items.at(15)');
const alias=base+step+'fn fork(b:Batch)->Int{return add(repeat(2,b,step).items.at(2),b.items.size())} '+
  'return fork(Batch(4,N().push(9)))';
const keep=n=>base+'fn keep(b:Batch,i:Int)->Batch{return b} return repeat('+n+',Batch(0,N()),keep).pos';
const exact=keep(9994),limit=keep(10000);
const storage=base+'fn spend(b:Batch,i:Int)->Batch{return if eq(b.items.push(0).size(),16){b}else{b}} '+
  'return repeat(250,Batch(0,N()'+'.push(1)'.repeat(15)+'),spend).pos';
const stats=base+'fn swap(s:Stats,i:Int)->Stats{return Stats(s.sum,add(s.count,i))} return repeat(3,Stats(2,8),swap).sum';
const flags='program collection Bits(Bool,16) struct Pair(v:Bool,seen:Bits) '+
  'fn turn(p:Pair,i:Int)->Pair{return Pair(not(p.v),p.seen.push(p.v))} return repeat(2,Pair(false,Bits()),turn).seen.at(1)';
const late=base+'fn fail(b:Batch,i:Int)->Batch{return if lt(i,2){b}else{Batch(div(1,0),b.items.push(add(2147483647,1)))}} '+
  'return repeat(3,Batch(7,N()),fail).pos';
const cases=[[loop(0,7),7],[loop(1,-2),-1],[last,30],[loop(17),'Capacity'],[loop(0,0,'items.at(0)'),'Bounds'],
  [loop(-1),'Limit'],[loop(10001),'Limit'],[loop(-1,'div(1,0)'),'Division'],
  [loop('add(2147483647,1)','div(1,0)'),'Overflow'],[loop(10000,2147483647),'Overflow'],
  [loop(1,2147483647), 'Overflow'],[alias,7],[stats,4],[flags,true],[late,'Division'],
  [late.replace('repeat(3','repeat(2'),7],[storage,'Storage'],[exact,0],[limit,'Limit']];
module.exports={cases,modules,sum,count,exact,limit,storage,alias,stats,last,loop};
