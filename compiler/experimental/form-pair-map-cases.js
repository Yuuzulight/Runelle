'use strict';
const example=require('node:fs').readFileSync(require('node:path').join(__dirname,
  '../../examples/iterators/end-offsets.runelle'),'utf8');
const digest=require('node:crypto').createHash('sha256').update(example.replaceAll('\r\n','\n')).digest('hex');
if (digest!=='1f9c2d3d964d11b3b7423564df77cc86fdbaa54daabe6096761de2ffcb621d13')
  throw Error('Unexpected end-offsets fixture');
const base='program struct R(x:Int,ok:Bool) collection Rows(R,8) collection V(Int,8) collection Flags(Bool,8) ';
const list=xs=>'Rows()'+xs.map(([x,b])=>'.push(R('+x+','+b+'))').join('');
const map=(xs,tail,body='add(v.x,i)')=>base+'fn project(v:R,i:Int)->Int{return '+body+'} return '+
  list(xs)+'.map(V,project)'+tail;
const full=Array.from({length:8},(_,i)=>[10*i,i%2===0]);
const alias=base+`
fn shift(v:R,i:Int)->R{return R(add(v.x,i),not(v.ok))}
fn transform(rows:Rows)->Rows{return rows.map(shift)}
fn compare(a:Rows,b:Rows)->Int{
  return if transform(a).at(1).ok{add(mul(transform(a).at(1).x,10),b.at(1).x)}else{0}
}
fn dup(xs:Rows)->Int{return compare(xs,xs)}
return dup(Rows().push(R(9,true)).push(R(4,false)))`;
const distinct=base+`
struct Out(x:Int,ok:Bool)
collection Result(Out,8)
fn copy(r:R,i:Int)->Out{return Out(add(i,r.x),not(r.ok))}
fn test(o:Out,i:Int)->Bool{return if o.ok{eq(o.x,i)}else{false}}
return Rows().push(R(0,false)).push(R(0,false)).map(Result,copy).all(test)`;
const flags=base+'fn flag(v:R,i:Int)->Bool{return v.ok} return '+list([[3,true],[4,false]])+'.map(Flags,flag)';
const ordered=base+`
fn project(r:R,i:Int)->Int{return r.x}
fn pred(x:Int,i:Int)->Bool{return eq(div(1,x),1)}
return Rows().push(R(2,false)).push(R(0,true)).map(V,project).all(pred)`;
const alternate=base+'fn a(v:R,i:Int)->Int{return v.x} fn b(v:R,i:Int)->Int{return i} return Rows().push(R(2,false)).map(V,a).size()';
const prior=require('./form-pair-any-cases');
// At the map site 4095 references have already been charged.
const storage=prior.stop.replace('eq(N().push(v).size(),v.x)','false')
  .replace('fn f0','collection B(Bool,8) fn f0').replace('.any(check)','.map(B,check).all(id)')
  .replace('fn cost','fn id(x:Bool,i:Int)->Bool{return x} fn cost');
const competing=storage.replace('return false','return if eq(i,1){eq(div(1,0),0)}else{false}');
const limit=prior.limit.replace('fn f0','collection B(Bool,8) fn f0').replace('.any(p)','.map(B,p).size()');
const cases=[
  [example,true],[example.replace('Span(3,3)','Span(3,4)'),false],
  [example.replace('Spans().push(Span(0,3)).push(Span(3,3))','Spans()'),true],
  [example.replace('Spans(Span,8)','Spans(Span,2)'),true],
  [alias,54],[distinct,true],[distinct.replace('Out(add(i,r.x)','Out(add(1,r.x)'),false],
  [flags+'.at(1)',false],[flags+'.size()',2],[flags+'.push(true).at(2)',true],
  [ordered,false],[ordered.replace('R(2,false)','R(1,false)'),'Division'],
  [ordered.replace('return r.x','return div(1,r.x)'),'Division'],
  [map([],'.size()','div(1,0)'),0],[map(full,'.size()'),8],
  ...full.map((_,i)=>[map(full,'.at('+i+')'),11*i]),
  [map(full,'.at(-1)'),'Bounds'],[map(full,'.at(8)'),'Bounds'],
  [map(full,'.push(1).size()'),'Capacity'],[map([...full,[1,true]],'.size()','div(1,0)'),'Capacity'],
  [map([[0,true],['add(2147483647,1)',false]],'.size()','div(1,0)'),'Overflow'],
  [map([[0,true],[2147483647,false]],'.size()'),'Overflow'],
  [map([[-2147483648,true]],'.at(0)'),-2147483648],
  [alternate,1],[storage,'Storage'],[competing,'Division'],[limit,'Limit']
];
module.exports={example,alias,alternate,distinct,ordered,storage,competing,limit,cases};
