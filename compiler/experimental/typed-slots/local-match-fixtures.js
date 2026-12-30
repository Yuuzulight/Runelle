'use strict';
const {checkedRows}=require('./local-form-fixtures');
const {lowerMatch}=require('./local-form');
const opt='system element Maybe(None,Some:Int) ';
const sum='program enum Either(I:Int,B:Bool) ';
const keep=opt+'art keep(x:Int,i:Int)->Int{return x} ';
const choose=(flag,payload,yes,no)=>'match(if '+flag+' {Maybe.Some('+payload+')} else {Maybe.None()}){Some(n)->'+yes+',None()->'+no+'}';
const step=opt+'art step(x:Int,i:Int)->Int{return '+choose('lt(i,2)','add(x,i)','add(n,x)','0')+'} ';
// Independent source visits include match, subject if, guard, constructor,
// any payload, and only the selected arm. A binding itself is free.
const cases=[
  ['reuse',opt,choose('true','add(3,4)','add(n,n)','div(1,0)'),14,10],
  ['none',opt,choose('false','div(1,0)','add(n,1)','-5'),-5,5],
  ['unused',opt,choose('true','div(1,0)','add(2147483647,1)','0'),'Division',7],
  ['guard',opt,choose('eq(add(2147483647,1),0)','div(1,0)','n','1'),'Overflow',6],
  ['arm',opt,choose('true','2147483647','add(n,1)','div(0,0)'),'Overflow',8],
  ['bool',sum,'match(if false {Either.I(4)} else {Either.B(true)}){B(v)->not(v),I(v)->lt(v,5)}',false,7],
  ['int',sum,'match(if true {Either.I(-2)} else {Either.B(false)}){B(v)->not(v),I(v)->lt(v,5)}',true,8],
  ['nullary','system element Flag(Off,On) ','match(if true {Flag.On()} else {Flag.Off()}){Off()->0,On()->1}',1,5],
  ['nested',opt,choose('true','9',choose('lt(0,n)','n','sub(m,n)','n').replace('Some(n)->','Some(m)->'),'1'),0,15],
  ['capture',opt+'art f(x:Int)->Int{return '+choose('true','x','add(n,x)','0')+'} ','f(6)',12,10],
  ['step',step,'repeat(3,1,step)',0,34],
  ['late-count',keep,choose('true','repeat(10001,0,keep)','1','2'),'Limit',7],
  ['full',keep,choose('true','repeat(9992,1,keep)','n','0'),1,10000],
  ['exhausted',keep,choose('true','repeat(9993,1,keep)','n','0'),'Limit',10000],
  ['four','program enum T(A,B:Int,C:Bool,D:Int) ',
    'match(if false {T.A()} else {if false {T.B(1)} else {if true {T.C(false)} else {T.D(1)}}})'+
    '{D(x)->x,B(x)->x,C(y)->if y {1} else {2},A()->0}',2,12],
  ['distinct',opt+'element Tag(None,Some:Bool) ',
    choose('true','7','match(if true {Tag.Some(true)} else {Tag.None()}){None()->0,Some(b)->if b {n} else {0}}','1'),7,13],
];
function profile(){
  return {rows:checkedRows(cases,lowerMatch),count:32,flag:'--local-match',
    pins:require('./local-match-pins.json'),compile:require('./index').compileAllocated,
    compileSource:require('./source').compileMatchSource};
}
module.exports={profile};
