'use strict';
const {codes,pipeline}=require('./form-map-cases');
const {pack}=require('./form-module-cases');
function records(xs,tail) {
  const [s,units]=JSON.parse(pipeline(xs,tail,true));
  return pack(s.replace('Samples(Sample,16)','Samples(Sample,8)').replace('Values(Int,16)','Values(Int,8)'),...units);
}
const sum='fold(0,plus)',digits=records(codes,sum);
const modules=[[digits,13],[records([],sum),0],[records([47,58],sum),0],
  ...[0,9,3,1].map((v,i)=>[records(codes,'at('+i+')'),v]),
  [records(codes,'at(4)'),'Bounds']];
const head='program struct Sample(code:Int) collection Samples(Sample,8) ';
const build=xs=>'Samples()'+xs.map(x=>'.push(Sample('+x+'))').join('');
const data=[-2147483648,-7,0,2,4,6,8,2147483647],full=build(data);
const read=i=>head+'return '+full+'.at('+i+').code';
const single=head+'return Samples().push(Sample(42)).at(0).code';
const alias=head+
  'fn extend(xs:Samples,s:Sample)->Samples{return xs.push(s)} '+
  'fn score(a:Samples,b:Samples,c:Samples)->Int{return add(mul(a.size(),100),add(mul(b.at(1).code,10),c.at(1).code))} '+
  'fn fork(xs:Samples)->Int{return score(xs,extend(xs,Sample(2)),extend(xs,Sample(3)))} '+
  'return fork(Samples().push(Sample(1)))';
const flags='program struct Flag(on:Bool) collection Flags(Flag,8) '+
  'fn flip(v:Flag,i:Int)->Flag{return Flag(not(v.on))} fn keep(v:Flag,i:Int)->Bool{return v.on} '+
  'return Flags().push(Flag(true)).push(Flag(false)).map(flip).filter(keep).at(0).on';
const convert=head+'struct Other(code:Int) collection Copies(Other,8) '+
  'fn copy(s:Sample,i:Int)->Other{return Other(add(s.code,i))} '+
  'return Samples().push(Sample(3)).push(Sample(5)).map(Copies,copy).at(1).code';
const wrap=head+'collection Codes(Int,8) fn wrap(c:Int,i:Int)->Sample{return Sample(c)} '+
  'fn total(a:Int,s:Sample,i:Int)->Int{return add(a,s.code)} '+
  'return Codes().push(2).push(5).map(Samples,wrap).fold(1,total)';
const late=head+'fn f(s:Sample,i:Int)->Sample{return if eq(i,0){s}else{Sample(div(1,s.code))}} '+
  'return Samples().push(Sample(1)).push(Sample(0)).map(f).at(0).code';
const wide=require('./form-wide-cases');
const asRecords=s=>s.replace('collection N(Int,8)','struct S(x:Int) collection N(S,8)')
  .replace(/\.push\((-?\d+)\)/g,'.push(S($1))');
const filled=asRecords(wide.filled),over=asRecords(wide.over);
let limit=head+'fn f0(v:Sample)->Int{return v.code} ';
for (let i=1;i<=12;i++) limit+='fn f'+i+'(v:Sample)->Int{return add(f'+(i-1)+'(v),f'+(i-1)+'(v))} ';
limit+='return f12(Samples().push(Sample(1)).at(0))';
const cases=[
  [single,42],[alias,123],[flags,true],[convert,6],[wrap,8],[late,'Division'],
  [head+'return Samples().size()',0],[head+'return Samples().at(0).code','Bounds'],
  ...data.map((v,i)=>[read(i),v]),[read(-1),'Bounds'],[read(8),'Bounds'],
  [head+'return '+full+'.push(Sample(0)).size()','Capacity'],
  [head+'return '+full+'.push(Sample(div(1,0))).size()','Division'],
  [head+'return Samples().push(Sample(add(2147483647,1))).at(div(1,0)).code','Overflow'],
  [head+'return Samples().at(div(1,0)).code','Division'],
  [head+'return if true {Sample(7)}else{Samples().at(0)}.code',7],
  [filled,4068],[over,'Storage'],[limit,'Limit']
];
module.exports={cases,modules,records,digits,alias,flags,convert,single,filled,over,limit};
