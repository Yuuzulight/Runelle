'use strict';
const {pack,statistics,ascii,bounds}=require('./form-module-cases');
const head='program collection N(Int,8) ';
const items=(xs,name='N')=>name+'()'+xs.map(v=>'.push('+v+')').join('');
const scan=(xs,body,tail='size()')=>head+'fn p(v:Int,i:Int)->Bool{return '+body+'} return '+
  items(xs)+'.filter(p).'+tail;
const full=[-2147483648,0,4,5,2,6,9,2147483647];
const ordered=head+'fn keep(v:Int,i:Int)->Bool{return not(eq(i,1))} '+
  'fn digits(a:Int,v:Int,i:Int)->Int{return add(mul(a,10),v)} '+
  'fn inspect(xs:N)->Int{return add(xs.filter(keep).fold(0,digits),mul(xs.size(),100))} '+
  'return inspect(N().push(7).push(8).push(3))';
const nested=head+'fn one(v:Int,i:Int)->Bool{return eq(i,0)} '+
  'fn p(v:Int,i:Int)->Bool{return eq(N().push(v).push(i).filter(one).at(0),i)} '+
  'return N().push(0).push(2).push(2).filter(p).at(1)';
const flags='program collection F(Bool,8) fn p(v:Bool,i:Int)->Bool{return not(v)} '+
  'return F().push(true).push(false).push(true).filter(p).at(0)';
const redirect=head+'fn p(v:Int,i:Int)->Bool{return true} fn q(v:Int,i:Int)->Bool{return false} '+
  'return N().push(42).filter(p).size()';
const choose=head+'fn p(v:Int,i:Int)->Bool{return eq(v,i)} fn keep(xs:N)->N{return xs.filter(p)} '+
  'return if true {keep(N().push(0)).push(3).at(1)}else{N().at(0)}';
const {limit:deep,storage:old}=require('./form-all-cases');
const limit=deep.replace('all(p)','filter(p).size()');
// 4095 slots spent before entering the first predicate.
const tight=body=>old.replace('else{false}','else{0}').replace('eq(N().push(v).size(),v)',body).replace('all(check)','filter(check).size()')
  .replace('cost(x:N)->Bool','cost(x:N)->Int');
const storage=tight('true'),exact=tight('eq(i,0)');
const cases=[
  [ordered,373],[ordered.replace('filter(keep).fold','filter(keep).filter(keep).fold'),307],
  [ordered.replace('mul(xs.size(),100)','mul(add(mul(xs.size(),1000),xs.fold(0,digits)),100)'),378373],
  [head+'collection Tiny(Int,1) fn ok(x:Int,i:Int)->Bool{return true} '+
    'return Tiny().push(2).filter(ok).push(3).size()','Capacity'],
  [nested,2],[flags,false],[redirect,1],[choose,3],
  [scan([],'eq(div(1,0),0)'),0],[scan(full,'false'),0],[scan(full,'true'),8],
  [scan(full,'true','push(1).size()'),'Capacity'],[scan(full,'false','push(7).at(0)'),7],
  [scan(full,'eq(i,7)','at(0)'),2147483647],[scan(full,'eq(i,7)','at(1)'),'Bounds'],
  ...full.map((v,i)=>[scan(full,'true','at('+i+')'),v]),
  [scan(full,'if eq(i,7){eq(add(v,1),0)}else{false}'),'Overflow'],
  [scan([0,1],'if eq(i,0){eq(div(1,v),0)}else{eq(add(2147483647,v),1)}'),'Division'],
  [scan([0,'add(2147483647,1)'],'eq(div(1,v),0)'),'Overflow'],
  [scan([...full,1],'eq(div(1,0),0)'),'Capacity'],
  [exact,1],[storage,'Storage'],[tight('eq(i,1)'),1],
  [tight('if eq(i,0){true}else{eq(div(1,0),1)}'),'Division'],
  [tight('eq(N().push(1).size(),1)'),'Storage'],
  [tight('if eq(i,0){eq(N().push(1).size(),0)}else{false}'),0],[limit,'Limit']
];
const predicate=statistics.split('\n').find(line=>line.startsWith('fn digit('));
const codes=[47,48,57,58,0,255,51,49];
const digitEntry=(xs,tail)=>pack('program import ascii.isDigit collection Codes(Int,8) '+
  'fn digit(c:Int,i:Int)->Bool{return isDigit(c)} return '+items(xs,'Codes')+'.filter(digit).'+tail,ascii,bounds);
const samples=(xs,tail)=>'program import ascii.isDigit struct Sample(code:Int) collection Samples(Sample,16) '+
  predicate+' return '+items(xs.map(x=>'Sample('+x+')'),'Samples')+'.filter(digit).'+tail;
const digits=digitEntry(codes,'size()');
const direct='program import m.pred collection N(Int,8) return N().push(0).push(2).filter(pred).size()';
const moduleText='module m fn own(v:Int)->Int{return v} export fn pred(v:Int,i:Int)->Bool{return eq(own(v),i)}';
const modules=[
  [digits,4],...[48,57,51,49].map((v,i)=>[digitEntry(codes,'at('+i+')'),v]),
  [digitEntry([],'size()'),0],[digitEntry([47,58],'size()'),0],
  [pack(direct,moduleText),1],
  [pack(direct.replace('return N()', 'fn own(v:Int)->Int{return 0} return N()'),moduleText),1],
  [pack(direct,moduleText.replace('eq(own(v),i)','eq(div(i,v),0)')),'Division']
];
module.exports={cases,modules,digits,digitEntry,samples,codes,direct,moduleText,redirect,ordered,limit,exact,storage};
