'use strict';
const {statistics,ascii,bounds,pack}=require('./form-module-cases');
const prefix=statistics.slice(0,statistics.indexOf('fn format')).replace('Bytes strings','Bytes');
const entry=expr=>pack(prefix+'return '+expr,ascii,bounds);
const project=field=>pack(prefix+'fn summary(n:Int)->Int{return scan(n,div(n,16)).'+field+'}\n'+
  'return summary(length(input()))',ascii,bounds);
const sum=project('sum'),count=project('count');
const ramp=n=>Buffer.from(Array.from({length:n},(_,i)=>48+i%16));
const scans=[0,1,15,16,17,35,255,256].map(ramp);
scans.push(Buffer.alloc(256,57),Buffer.alloc(256,255),Buffer.from([0,47,48,57,58,128,255,50]));
const item=(start,n)=>entry('repeat('+n+',Batch('+start+',Samples()),readNext).items.size()');
const controls=[
  [Buffer.alloc(0),entry('length(input())'),0],
  [Buffer.alloc(0),entry('byte(input(),0)'),'Bounds'],
  [Buffer.from([255]),entry('byte(input(),0)'),255],
  [Buffer.from([0,255]),entry('byte(input(),-1)'),'Bounds'],
  [Buffer.from([1]),entry('byte(input(),length(input()))'),'Bounds'],
  [ramp(256),entry('byte(input(),255)'),63],
  [ramp(256),entry('byte(input(),256)'),'Bounds'],
  [ramp(256),entry('byte(input(),2147483647)'),'Bounds'],
  [ramp(256),entry('byte(input(),-2147483648)'),'Bounds'],
  [ramp(256),entry('byte(input(),byte(input(),0))'),48],
  [ramp(0),entry('byte(input(),div(1,0))'),'Division'],
  [ramp(0),entry('if eq(length(input()),0){7}else{byte(input(),0)}'),7],
  [ramp(0),item(2147483647,1),'Overflow'],
  [ramp(0),item(-1,0),0],
  [ramp(16),item(0,17),'Bounds'],
  [ramp(17),item(0,17),'Capacity'],
  [ramp(256),item(255,2),'Bounds']
];
module.exports={scans,controls,entry,sum,count,ramp};
