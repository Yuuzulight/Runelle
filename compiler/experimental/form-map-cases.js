'use strict';
const {pack,statistics,ascii,bounds}=require('./form-module-cases');
const {codes,digitEntry,samples}=require('./form-filter-cases');
const plus=require('./form-fold-cases').plus;
const value=statistics.split('\n').find(line=>line.startsWith('fn value('));
function pipeline(xs,tail,records=false) {
  const end='map(Values,value).'+tail;
  const s=records?samples(xs,end):JSON.parse(digitEntry(xs,end))[0];
  return pack(s.replace('fn digit(', 'collection Values(Int,'+(records?16:8)+') '+
    (records?value:'fn value(c:Int,i:Int)->Int{return sub(c,48)}')+' '+plus+' fn digit('),ascii,bounds);
}
const sum='fold(0,plus)',digits=pipeline(codes,sum);
const direct='program import ops.shift collection N(Int,8) fn local(x:Int)->Int{return 0} '+
  'return N().push(2).push(3).map(shift).at(1)';
const lib='module ops fn local(x:Int)->Int{return add(x,1)} export fn shift(v:Int,i:Int)->Int{return add(local(v),i)}';
const modules=[
  [digits,13],[pipeline([],sum),0],[pipeline([47,58],sum),0],
  ...[0,9,3,1].map((v,i)=>[pipeline(codes,'at('+i+')'),v]),
  [pack(direct,lib),5],[pack(direct,lib.replace('add(local(v),i)','div(v,i)')),'Division'],
  [pack(direct.replace('N(Int,8)','N(Int,8) collection B(Bool,8)').replace('map(shift)','map(B,shift)'),
    lib.replace('->Int{return add(local(v),i)}','->Bool{return eq(v,i)}')),false]
];
const head='program collection N(Int,8) ';
const build=xs=>'N()'+xs.map(v=>'.push('+v+')').join('');
const scan=(xs,body,tail='size()')=>head+'fn p(v:Int,i:Int)->Int{return '+body+'} return '+build(xs)+'.map(p).'+tail;
const full=[-2147483648,0,7,-1,3,0,55,2147483647];
const alias=head+'fn shift(v:Int,i:Int)->Int{return add(v,i)} '+
  'fn digits(a:Int,v:Int,i:Int)->Int{return add(mul(a,10),v)} '+
  'fn inspect(xs:N)->Int{return add(mul(xs.map(shift).fold(0,digits),1000),xs.fold(0,digits))} '+
  'return inspect(N().push(3).push(0).push(4))';
const nominal=head+'collection B(Int,8) fn p(v:Int,i:Int)->Int{return v} fn q(v:Int,i:Int)->Int{return i} '+
  'fn change(xs:N)->B{return xs.map(B,p)} return change(N().push(7)).at(0)';
const convert='program collection A(Int,2) collection B(Bool,8) fn zero(v:Int,i:Int)->Bool{return eq(v,0)} '+
  'fn convert(xs:A)->B{return xs.map(B,zero)} return convert(A().push(1).push(0)).push(false).';
const nested=head+'fn inc(v:Int,i:Int)->Int{return add(v,1)} '+
  'fn next(v:Int,i:Int)->Int{return N().push(v).push(i).map(inc).at(i)} '+
  'return N().push(3).push(9).map(next).map(inc).at(1)';
const {limit:deep,storage:prior}=require('./form-filter-cases');
const limit=deep.replace('->Bool{return eq(f12(v),0)}','->Int{return f12(v)}').replace('filter(p)','map(p)');
// Exactly one slot left for two results. A callback may spend it first.
const tight=body=>prior.replace('->Bool{return true}','->Int{return '+body+'}').replace('filter(check)','map(check)');
const storage=tight('v');
const rejected=storage.replace('N().push(1).push(1).map(check)','N().push(1).push(1).filter(first).map(check)')
  .replace('fn check','fn first(v:Int,i:Int)->Bool{return false} fn check');
const exact=storage.replace('N().push(1).push(1).map(check)','N().push(1).map(check).map(check).map(check)');
const stages=head+'fn keep(v:Int,i:Int)->Bool{return not(eq(i,1))} '+
  'fn shift(v:Int,i:Int)->Int{return add(v,i)} '+
  'return N().push(0).push(5).push(7).filter(keep).map(shift).at(1)';
const cases=[
  [stages,8],
  [stages.replace('not(eq(i,1))','eq(add(2147483647,v),2147483647)').replace('add(v,i)','div(1,v)'),'Overflow'],
  [alias,316304],[nominal,7],[nested,3],
  [convert+'at(0)',false],[convert+'at(1)',true],[convert+'size()',3],
  [head+'collection B(Bool,8) fn n(v:Bool,i:Int)->Int{return if v {i}else{0}} '+
    'return B().push(false).push(true).map(N,n).at(1)',1],
  [head+'collection B(Bool,8) fn flip(v:Bool,i:Int)->Bool{return not(v)} return B().push(true).map(flip).at(0)',false],
  [scan([],'div(1,0)'),0],[scan([],'v','at(0)'),'Bounds'],[scan(full,'i'),8],
  ...full.map((v,i)=>[scan(full,'v','at('+i+')'),v]),
  [scan(full,'v','push(1).size()'),'Capacity'],[scan([...full,0],'div(v,0)'),'Capacity'],
  [scan([0,'add(2147483647,1)'],'div(1,v)'),'Overflow'],
  [scan([0,1],'if eq(i,0){div(1,v)}else{add(v,2147483647)}'),'Division'],
  [scan(full,'add(v,i)'),'Overflow'],[scan([-2147483648],'div(v,-1)'),'Overflow'],
  [scan([1,2],'if eq(i,1){N().at(0)}else{v}'),'Bounds'],
  [storage,'Storage'],[tight('if eq(i,0){v}else{div(1,0)}'),'Division'],
  [tight('N().push(v).size()'),'Storage'],[rejected,0],[exact,1],[limit,'Limit']
];
module.exports={cases,modules,pipeline,codes,digits,alias,nominal,direct,lib,storage,exact,limit};
