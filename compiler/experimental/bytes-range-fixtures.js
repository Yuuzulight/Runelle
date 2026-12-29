'use strict';
const {prefix,pair}=require('./bytes-general-fixtures');
const step=(expr,count,seed=0)=>'fn f(a:Int,i:Int)->Int{return '+expr+'} return repeat('+count+','+seed+',f)';
const n='length(input())';
module.exports=[
  step('byte(input(),add(mul(i,3),2))','div('+n+',3)'),
  step('byte(input(),add(mul(i,3),3))','div('+n+',3)'),
  step('byte(input(),sub(i,1))',n),
  step('byte(input(),a)',n),
  step('byte(input(),i)','add('+n+',1)'),
  step('add(a,1)',2,2147483646),
  step('mul(i,2147483647)',3),
  step('mul(i,2147483647)',2),
  step('div(a,sub(i,1))',2,-2147483648),
  step('if eq(i,0) {byte(input(),i)} else {div(1,0)}',n),
  step('if eq(i,0) {1} else {byte(input(),-1)}',n),
  step('byte(input(),i)','-1','div(1,0)'),
  step('byte(input(),i)','div(1,0)','byte(input(),-1)'),
  pair+'return repeat(9997,0,first)',
  pair+'return repeat(9998,0,first)',
  'fn inner(a:Int,i:Int)->Int{return byte(input(),i)} '+
    'fn outer(a:Int,i:Int)->Int{return repeat(i,a,inner)} return repeat('+n+',0,outer)',
  'fn bad(a:Int,i:Int)->Int{return byte(input(),-1)} '+
    'return if eq('+n+',0) {repeat(0,0,bad)} else {byte(input(),0)}',
].map(body=>prefix+body);
