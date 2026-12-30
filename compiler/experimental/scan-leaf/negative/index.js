'use strict';
const {compileThree}=require('../leaf');
const {split}=require('../fuel');
const {coalesce}=require('../copy');
const {allocate}=require('../registers');
const {object}=require('../object');
const {encode}=require('../machine');

exports.compileBaseline=function compileBaseline(source,target) {
  if(arguments.length!==2) throw Error('Unsupported target');
  const prior=compileThree(source,target);
  const fast=split(prior.ops);
  if(!fast||!require('../fuel/proof')(prior.ops,fast)) return prior;
  const merged=coalesce(fast);
  const ops=merged&&require('../copy/proof')(fast,merged)?merged:fast;
  const regs=allocate(ops);
  if(!regs||!require('../registers/proof')(ops,regs)) return prior;
  return {ops,regs,object:object(encode(ops,regs))};
};
