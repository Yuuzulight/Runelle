'use strict';
const example=require('node:fs').readFileSync(require('node:path').join(__dirname,
  '../../examples/iterators/visible-width.runelle'),'utf8');
const digest=require('node:crypto').createHash('sha256').update(example.replaceAll('\r\n','\n')).digest('hex');
if (digest!=='80f5b5d5b937f779df91e757093b3b5b8ea8d0d19611db527ea7e51b40088aec')
  throw Error('Unexpected visible-width fixture');

const base='program struct Item(v:Int,live:Bool) collection Items(Item,8) ';
const list=rows=>'Items()'+rows.map(([v,b])=>'.push(Item('+v+','+b+'))').join('');
const filter=(rows,tail,body='x.live')=>base+'fn keep(x:Item,i:Int)->Bool{return '+body+'} return '+
  list(rows)+'.filter(keep)'+tail;
const pipeline=(rows,seed='0',body='add(a,x.v)',predicate='x.live')=>base+
  'fn keep(x:Item,i:Int)->Bool{return '+predicate+'} fn step(a:Int,x:Item,i:Int)->Int{return '+body+'} return '+
  list(rows)+'.filter(keep).fold('+seed+',step)';
const full=Array.from({length:8},(_,i)=>[i+1,true]);
const mixed=[[9,false],[4,true],[8,false],[5,true]];
const ordered=pipeline(mixed,'0','add(mul(10,a),add(x.v,i))','if eq(i,1){true}else{eq(i,3)}');
const alias=base+`
fn keep(x:Item,i:Int)->Bool{return x.live}
fn select(xs:Items)->Items{return xs.filter(keep)}
fn inspect(a:Items,b:Items)->Int{
  return add(mul(select(a).at(1).v,100),add(mul(b.size(),10),b.at(0).v))
}
fn twice(xs:Items)->Int{return inspect(xs,xs)}
return twice(`+list(mixed)+')';
const flags='program struct Flag(a:Bool,b:Bool) collection Flags(Flag,4) '+
 'fn keep(x:Flag,i:Int)->Bool{return x.a} fn step(a:Bool,x:Flag,i:Int)->Bool{return if a{x.b}else{false}} '+
 'return Flags().push(Flag(false,false)).push(Flag(true,true)).filter(keep).fold(true,step)';
const alternate=base+'fn p(x:Item,i:Int)->Bool{return x.live} fn q(x:Item,i:Int)->Bool{return false} return Items().push(Item(2,true)).filter(p).size()';
const nested=base+'fn p(x:Item,i:Int)->Bool{return x.live} '+
 'fn q(x:Item,i:Int)->Bool{return eq(Items().push(x).filter(p).size(),1)} return '+list(mixed)+'.filter(q).filter(p).at(1).v';
const div='div(1,0)',overflow='add(2147483647,1)';
const prior=require('./form-pair-any-cases');
// After receiver construction only one storage slot remains. Selection costs one per survivor.
const storage=prior.stop.replace('eq(N().push(v).size(),v.x)','v.b').replace(
  'N().push(R(1,true)).push(R(1,true)).any(check)',
  'eq(N().push(R(1,true)).push(R(1,true)).filter(check).size(),1)');
const exact=storage.replace('R(1,true)).filter','R(1,false)).filter');
const limit=prior.limit.replace('.any(p)','.filter(p).size()');
const cases=[
  [example,5],[ordered,46],[alias,549],[nested,5],[flags,true],[alternate,1],
  [pipeline([], '17',div),17],[pipeline([[1,false]],'7',div),7],
  [pipeline(full),36],[filter(full,'.at(7).live'),true],
  ...full.map((_,j)=>[filter(full,'.at(0).v','eq(i,'+j+')'),j+1]),
  [filter(mixed,'.at(2).v'),'Bounds'],[filter([],'.at(-1).live'),'Bounds'],
  [filter([...full,[9,false]],'.size()'),'Capacity'],
  [pipeline([[1,true],[overflow,false]],div,div,'eq('+div+',0)'),'Overflow'],
  [pipeline(mixed,overflow,overflow,'if eq(i,3){eq('+div+',0)}else{true}'),'Division'],
  [pipeline([],div,overflow),'Division'],[pipeline(mixed,overflow,div),'Overflow'],
  [pipeline([[2147483647,true],[1,true]]),'Overflow'],
  [pipeline([[1,true],[0,true]],'0','if eq(i,0){'+div+'}else{'+overflow+'}'),'Division'],
  [pipeline([[0,false],[1,true]],'0','div(1,x.v)'),1],
  [pipeline([[1,true],[0,true]],'0','add(a,div(1,x.v))'),'Division'],
  [pipeline([[1,true],[2,false]],'0','add(a,x.v)','true'),3],
  [prior.example.replace('.any(empty)','.filter(empty).at(0).start'),4],
  [base.replace('v:Int,live:Bool','live:Bool,v:Int')+
    'fn check(x:Item,i:Int)->Bool{return x.live} fn addV(a:Int,x:Item,i:Int)->Int{return add(a,x.v)} '+
    'return Items().push(Item(false,1)).push(Item(true,-2147483648)).filter(check).fold(0,addV)',-2147483648],
  [storage,'Storage'],[exact,true],[limit,'Limit']
];
module.exports={cases,example,ordered,alias,alternate,storage,exact,limit};
