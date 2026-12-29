'use strict';
const sequential=require('node:fs').readFileSync(require('node:path').join(__dirname,
  '../../examples/iterators/sequential.runelle'),'utf8');
const digest=require('node:crypto').createHash('sha256').update(sequential.replaceAll('\r\n','\n')).digest('hex');
if (digest!=='a995f2adfc13d4348b66522f47f9039871e2bb43e6ce8994f39fc2c94068447b')
  throw Error('Unexpected sequential fixture');
const base='program collection N(Int,8) ';
const values=xs=>'N()'+xs.map(v=>'.push('+v+')').join('');
const scan=(xs,body)=>base+'fn pred(v:Int,i:Int)->Bool{return '+body+'} return '+values(xs)+'.all(pred)';
const fault='eq(div(1,v),1)';
const order='if eq(v,0){false}else{if eq(i,1){eq(div(1,0),0)}else{true}}';
const eight=[0,1,2,3,4,5,6,7];
const alias=base+`
fn plus(v:Int,i:Int)->Bool{return eq(v,add(i,1))}
fn extend(xs:N)->N{return xs.push(8)}
fn check(xs:N)->Int{return if extend(xs).all(plus){add(mul(xs.size(),10),xs.at(6))}else{0}}
return check(N().push(1).push(2).push(3).push(4).push(5).push(6).push(7))`;
const nested=base+`
fn inner(v:Int,i:Int)->Bool{return eq(v,i)}
fn outer(v:Int,i:Int)->Bool{return N().push(0).push(v).all(inner)}
return N().push(1).push(1).push(0).all(outer)`;
const bool='program collection F(Bool,8) fn flag(v:Bool,i:Int)->Bool{return if eq(i,0){not(v)}else{v}} return F().push(false).push(true)';
const alternate=base+'fn p(v:Int,i:Int)->Bool{return eq(v,i)} fn q(v:Int,i:Int)->Bool{return false} return N().push(0).all(p)';
// The original seed spends 28 slots and 127 groups spend 4064.
// Receiver construction spends three. Only the first callback can push.
const prior=require('./form-wide-cases').filled;
const prefix=prior.slice(0,prior.indexOf('fn cost'));
const sum=[6,5,4,3,2,1,0].map(i=>'f'+i+'(x)').reduce((a,b)=>'add('+a+','+b+')');
const storage=prefix+'fn check(v:Int,i:Int)->Bool{return eq(N().push(v).size(),v)} '+
  'fn cost(x:N)->Bool{return if eq('+sum+',4064){N().push(1).push(1).all(check)}else{false}} '+
  prior.slice(prior.lastIndexOf('return cost'));
const stop=storage.replace('push(1).push(1).all','push(0).push(1).all');
let limit=base+'fn f0(v:Int)->Int{return v} ';
for (let i=1;i<=12;i++) limit+='fn f'+i+'(v:Int)->Int{return add(f'+(i-1)+'(v),f'+(i-1)+'(v))} ';
limit+='fn p(v:Int,i:Int)->Bool{return eq(f12(v),0)} return N().push(0).all(p)';
// The first false also suppresses the entire second call site.
const branch=base+'fn ok(v:Int,i:Int)->Bool{return lt(i,v)} '+
  'fn bad(v:Int,i:Int)->Bool{return eq(div(1,0),v)} '+
  'fn both(xs:N)->Bool{return if xs.all(ok){xs.all(bad)}else{false}} return both(N().push(0))';
const cases=[
  [branch,false],[branch.replace('push(0)','push(1)'),'Division'],
  [scan([0,1,2,3,4,5,6,7],'if eq(i,6){false}else{if eq(i,7){eq(div(1,0),0)}else{true}}'),false],
  [scan([0,1,2,3,4,5,6,7],'if eq(i,7){eq(div(1,0),0)}else{true}'),'Division'],
  [sequential,false],[sequential.replace('push(3)','push(2)'),true],
  [scan([],fault),true],[scan([2,0],fault),false],[scan([1,0],fault),'Division'],
  [scan([0,2],fault),'Division'],[scan([2,'add(2147483647,1)'],fault),'Overflow'],
  [scan([0,'add(2147483647,1)'],fault),'Overflow'],
  [scan([0,2],order),false],[scan([1,2],order),'Division'],
  [scan(eight,'eq(v,i)'),true],[scan(eight,'lt(i,7)'),false],
  [scan(eight,'if eq(i,7){eq(N().at(0),0)}else{true}'),'Bounds'],
  [scan([...eight,8],'false'),'Capacity'],
  [scan([-2147483648,2147483647],'if eq(i,0){lt(v,0)}else{lt(0,v)}'),true],
  [bool+'.all(flag)',true],[bool+'.push(false).all(flag)',false],
  [alias,77],[nested,false],[alternate,true],[storage,'Storage'],[stop,false],[limit,'Limit']
];
module.exports={cases,sequential,alias,nested,alternate,storage,stop,limit};
