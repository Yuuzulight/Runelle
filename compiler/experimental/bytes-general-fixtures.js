'use strict';
const fs=require('node:fs');
const {join}=require('node:path');

// Different source shapes use one compiler and one independent AST printer.
// The optional pair gives fuel and completed reads on a language fault.
const prefix = 'program input Bytes ';
const pair = 'fn first(a:Int,b:Int)->Int{return a} ';
const expressions = [
  ['fn last(n:Int)->Int{return if eq(n,0) {-1} else {byte(input(),sub(n,1))}} '+
    'return last(length(input()))'],
  ['fn delta(a:Int,b:Int)->Int{return sub(a,b)} '+
    'fn scale(n:Int)->Int{return mul(delta(byte(input(),0),n),3)} '+
    'return if lt(0,length(input())) {scale(length(input()))} else {-2147483648}'],
  ['return lt(byte(input(),byte(input(),0)),128)',b=>[6,b.length ? 1 : 0]],
  [pair+'return first(byte(input(),0),add(2147483647,1))',b=>b.length ? [7,1] : [4,0]],
  [pair+'return first(add(2147483647,1),byte(input(),0))',()=>[4,0]],
  ['return sub(-2147483648,length(input()))',()=>[4,0]],
  ...[-5,1,16777216].map(k=>['return mul(byte(input(),0),'+k+')',
    b=>b.length ? [5,1] : [4,0]]),
].map(([body,fault])=>({source:prefix+body,fault}));

const literals = ['add','sub','mul','div'].flatMap(op=>
  [-2147483648,-129,-128,0,127,128,2147483647].map(n=>({
    source:prefix+'return '+op+'(length(input()),'+n+')',fault:()=>[4,0]
  })));

const divisions = [
  ...[[7,3],[-7,3],[7,-3],[-7,-3],[-1,2],[0,-1],[-2147483648,1],
    [-2147483648,-1],[-2147483648,0],[-2147483648,-2147483648],
    [2147483647,-2147483648],[2147483647,-1]]
    .map(([a,b])=>['return div('+a+','+b+')',()=>[3,0]]),
  ['fn dead()->Int{return div(1,2)} return 1'],
  ['return if true {1} else {div(1,0)}'],
  ['return div(length(input()),2)'],
  ['fn q(a:Int,b:Int)->Int{return div(a,b)} return q(-2147483648,sub(length(input()),1))',
    ()=>[9,0]],
  ['return div(byte(input(),0),0)',b=>b.length ? [5,1] : [4,0]],
  ['return div(add(2147483647,1),div(1,0))',()=>[4,0]],
  ['return div(div(1,0),byte(input(),0))',()=>[4,0]],
  ['return div(-2147483648,byte(input(),256))',()=>[5,0]],
  ['return if eq(length(input()),0) {0} else {div(-7,byte(input(),0))}',()=>[10,1]],
  ['return byte(input(),div(length(input()),2))',()=>[6,0]],
  ['return add(div(17,-3),div(-19,4))'],
].map(([body,fault])=>({source:prefix+body,fault}));

const sum = 'fn step(a:Int,i:Int)->Int{return add(a,byte(input(),i))} ';
const repeats = [
  ...[-2147483648,-1,0,1,2,9997,9998,10000,10001,2147483647].map(n=>
    [pair+'return repeat('+n+',-7,first)',()=>[n<0 || n>10000 ? 3 : 10000,0]]),
  [sum+'return repeat(length(input()),0,step)'],
  [sum+'return repeat(add(length(input()),1),0,step)',b=>[6+5*(b.length+1),b.length]],
  [pair+'return repeat(sub(length(input()),1),42,first)',()=>[6,0]],
  [pair+'return repeat(mul(length(input()),100),42,first)',()=>[6,0]],
  ['fn read(a:Int,i:Int)->Int{return byte(input(),0)} return repeat(4000,0,read)',
    b=>b.length ? [10000,3332] : [6,0]],
  [pair+'return repeat(div(1,0),byte(input(),256),first)',()=>[4,0]],
  [pair+'return repeat(-1,div(1,0),first)',()=>[5,0]],
  [pair+'return repeat(10001,byte(input(),256),first)',()=>[5,0]],
  ['fn up(a:Int,i:Int)->Int{return add(a,1)} return repeat(2,2147483646,up)',()=>[9,0]],
  ['fn down(a:Int,i:Int)->Int{return sub(a,1)} return repeat(1,-2147483648,down)',()=>[6,0]],
  ['fn q(a:Int,i:Int)->Int{return div(a,i)} return repeat(10000,7,q)',()=>[6,0]],
  ['fn q(a:Int,i:Int)->Int{return div(a,i)} return repeat(0,7,q)'],
  ['fn inc(a:Int,i:Int)->Int{return add(a,i)} '+
    'fn nest(a:Int,i:Int)->Int{return repeat(i,a,inc)} return repeat(5,1,nest)'],
  // A seed repeat must finish before allocating outer registers.
  ['fn plus(a:Int,i:Int)->Int{return add(a,i)} '+
    'return repeat(4,repeat(3,2,plus),plus)'],
  ['fn q(a:Int,i:Int)->Int{return add(div(a,2),i)} return repeat(5,256,q)'],
  ['fn plus(a:Int,i:Int)->Int{return add(a,i)} '+
    'fn nested(a:Int,i:Int)->Int{return add(repeat(2,a,plus),i)} '+
    'return repeat(4,0,nested)'],
  // End the budget exactly at, or inside, a grouped right operand.
  ...[9993,9994].flatMap(n=>['byte(input(),0)','add(2147483647,1)','lt(1,2)']
    .map(rhs=>[pair+(rhs.startsWith('lt') ? 'return if eq(repeat('+(n-2)+',0,first),0) {'+rhs+'} else {false}' :
      'return add(repeat('+n+',0,first),'+rhs+')'),()=>[10000,0]])),
  ...[9993,9994].map(n=>[pair+'return add(repeat('+n+',0,first),div(1,0))',()=>[10000,0]]),
].map(([body,fault])=>({source:prefix+body,fault}));

const reusablePCM = [{source:fs.readFileSync(join(__dirname,'silent-pcm16-v1.runelle'),'utf8')}];

module.exports={prefix,pair,expressions,literals,divisions,repeats,reusablePCM};
