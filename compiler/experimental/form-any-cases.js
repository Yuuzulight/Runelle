'use strict';
const base='program collection N(Int,8) ';
const list=xs=>'N()'+xs.map(x=>'.push('+x+')').join('');
const scan=(xs,p)=>base+'fn pred(v:Int,i:Int)->Bool{return '+p+'} return '+list(xs)+'.any(pred)';
const loud='if lt(v,-1){true}else{lt(1,v)}';
const quiet=[0,1,-1,0,-1,1,0,1];
const alias=base+`
fn high(v:Int,i:Int)->Bool{return lt(127,v)}
fn compare(a:N,b:N)->Int{
  return if a.push(128).any(high){if b.any(high){0}else{add(b.at(1),b.size())}}else{1}
}
fn duplicate(xs:N)->Int{return compare(xs,xs)}
return duplicate(N().push(0).push(127))`;
const nested=base+`
fn same(x:Int,i:Int)->Bool{return eq(x,i)}
fn outer(x:Int,i:Int)->Bool{return N().push(3).push(x).any(same)}
return N().push(2).push(1).any(outer)`;
const alternate=base+'fn p(x:Int,i:Int)->Bool{return eq(x,i)} fn q(x:Int,i:Int)->Bool{return false} return N().push(0).any(p)';
const flags='program collection Flags(Bool,4) fn marked(v:Bool,i:Int)->Bool{return v} return Flags().push(false)';
const fault='eq(div(1,v),1)';
const {storage:prior,limit:deep}=require('./form-all-cases');
// First push consumes the last available slot. A match must skip the next one.
const stop=prior.replace('.all(check)','.any(check)');
const storage=stop.replace('push(1).push(1).any','push(0).push(1).any');
const limit=deep.replace('.all(p)','.any(p)');
const cases=[
  [scan([],fault),false],[scan(quiet,loud),false],
  ...quiet.map((_,i)=>[scan(quiet.map((v,j)=>j===i?(i%2?-2:2):v),loud),true]),
  [scan([-32768,32767],loud),true],[scan([0,1],fault),'Division'],
  [scan([1,0],fault),true],[scan([2,0],fault),'Division'],
  [scan([1,'add(2147483647,1)'],fault),'Overflow'],
  [scan([0,'add(2147483647,1)'],fault),'Overflow'],
  [scan([...quiet,1],fault),'Capacity'],
  [scan([...quiet,'div(1,0)'],'true'),'Division'],
  [scan([0,1],'if eq(i,0){true}else{eq(N().at(-1),1)}'),true],
  [scan([0,1],'if eq(i,0){false}else{eq(N().at(-1),1)}'),'Bounds'],
  [scan([1,0],'if eq(i,0){false}else{eq(N().push(v).at(i),1)}'),'Bounds'],
  [scan([2147483647],'eq(add(v,1),0)'),'Overflow'],
  [flags+'.any(marked)',false],[flags+'.push(true).any(marked)',true],
  [alias,129],[nested,true],[alternate,true],[storage,'Storage'],[stop,true],[limit,'Limit']
];
module.exports={cases,alias,nested,alternate,stop,storage,limit};
