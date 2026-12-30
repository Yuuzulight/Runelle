'use strict';
const example=require('node:fs').readFileSync(require('node:path').join(__dirname,
  '../../examples/iterators/empty-span.runelle'),'utf8');
const digest=require('node:crypto').createHash('sha256').update(example.replaceAll('\r\n','\n')).digest('hex');
if (digest!=='623ae14fcf330b04c6287423ee85da118469bb9f779c54f231b14a157122c935')
  throw Error('Unexpected empty-span fixture');

const base='program struct Item(score:Int,active:Bool) collection Items(Item,8) ';
const list=rows=>'Items()'+rows.map(([s,b])=>'.push(Item('+s+','+b+'))').join('');
const scan=(rows,body)=>base+'fn check(x:Item,i:Int)->Bool{return '+body+'} return '+list(rows)+'.any(check)';
const predicate='if x.active {eq(x.score,i)}else{false}';
const eight=Array.from({length:8},(_,i)=>[i,false]);
const div='div(1,0)',overflow='add(2147483647,1)';
const trap='if x.active {true}else{eq(div(1,x.score),1)}';
const alias=base+`
fn live(x:Item,i:Int)->Bool{return x.active}
fn append(xs:Items)->Items{return xs.push(Item(33,true))}
fn inspect(a:Items,b:Items)->Int{
  return if append(a).any(live) {
    if b.any(live) {0}else{add(b.at(1).score,b.size())}
  }else{div(1,0)}
}
fn twice(xs:Items)->Int{return inspect(xs,xs)}
return twice(Items().push(Item(-7,false)).push(Item(40,false)))`;
const nested=base+`
fn inner(x:Item,i:Int)->Bool{return if x.active{eq(x.score,i)}else{false}}
fn outer(x:Item,i:Int)->Bool{return Items().push(Item(i,x.active)).push(x).any(inner)}
return Items().push(Item(-1,false)).push(Item(1,true)).any(outer)`;
const alternate=base+'fn p(x:Item,i:Int)->Bool{return x.active} fn q(x:Item,i:Int)->Bool{return false} return Items().push(Item(1,true)).any(p)';
const flags='program struct F(a:Bool,b:Bool) collection Flags(F,4) fn p(x:F,i:Int)->Bool{return if x.a{not(x.b)}else{false}} return Flags().push(F(true,true)).push(F(true,false)).any(p)';
const reversed='program struct R(ok:Bool,score:Int) collection Rows(R,8) fn p(x:R,i:Int)->Bool{return if x.ok{lt(x.score,0)}else{false}} return Rows().push(R(true,-2147483648)).any(p)';
const at=i=>base+'fn yes(x:Item,i:Int)->Bool{return true} fn read(xs:Items)->Int{return if xs.any(yes){xs.at('+i+').score}else{0}} return read('+list(eight)+')';
// Retain the 4095-slot setup from Any1, with two scalar fields per element.
const prior=require('./form-any-cases');
const adapt=s=>s.replace('collection N(Int,8)','struct R(x:Int,b:Bool) collection N(R,8)')
  .replace(/\.push\((-?\d+)\)/g,'.push(R($1,true))')
  .replace('check(v:Int','check(v:R').replace('size(),v)','size(),v.x)');
const stop=adapt(prior.stop),storage=adapt(prior.storage);
const limit=adapt(prior.limit).replace('p(v:Int','p(v:R').replace('f12(v)','f12(v.x)');
const cases=[
  [example,true],[example.replace('Span(4,0)','Span(4,7)'),false],
  [scan([],trap),false],[scan(eight,predicate),false],
  ...eight.map((_,j)=>[scan(eight.map(([i])=>[i,i===j]),predicate),true]),
  [scan([[0,true],[0,false]],trap),true],[scan([[0,false],[0,true]],trap),'Division'],
  [scan([[0,true],[overflow,false]],trap),'Overflow'],
  [scan([[div,'eq('+overflow+',1)']],predicate),'Division'],
  [scan([[overflow,'eq('+div+',1)']],predicate),'Overflow'],
  [scan([...eight,[1,true]],trap),'Capacity'],[scan([...eight,[div,true]],trap),'Division'],
  [scan([[2147483647,true]],'eq(add(x.score,1),0)'),'Overflow'],
  [at(-1),'Bounds'],[at(7),7],[at(8),'Bounds'],[at(2147483647),'Bounds'],
  [alias,42],[nested,true],[flags,true],[reversed,true],[alternate,true],
  [stop,true],[storage,'Storage'],[limit,'Limit']
];
module.exports={example,cases,alias,nested,alternate,stop,storage,limit};
