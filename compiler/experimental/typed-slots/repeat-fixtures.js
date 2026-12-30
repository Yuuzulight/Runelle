'use strict';
const assert = require('node:assert/strict');
const { fromScalarIR } = require('../../../ir/schema');
const { optimizeModule } = require('../../../ir/optimizer');
const { lower } = require('../../scalar');
const { cases } = require('../../scalar-cases');
const { run } = require('../../../runelle/pure');
const indices = [1,2,3,7,14,15,16,17];

function repeatCases() {
  const rows=[];
  function add(name,raw,want,opt=false) {
    const source=/^(program|system)\b/.test(raw)?raw:'program '+raw;
    let value;
    try { value=run(source); } catch(e) { if(!e.detail)throw e; value=e.detail.code; }
    assert.equal(value,want,name);
    const m=fromScalarIR(lower(source));
    rows.push([name,m,want]);
    if (opt) rows.push(['optimized '+name,optimizeModule(m).module,want]);
    return m;
  }
  for (const i of indices) add('scalar '+i,...cases[i],true);
  const step='fn s(x:Int,i:Int)->Int{return add(x,i)} return ';
  const trap='fn s(x:Int,i:Int)->Int{return div(x,0)} return ';
  add('zero',trap+'repeat(0,-2147483648,s)',-2147483648);
  add('zero seed fault',trap+'repeat(0,div(1,0),s)','Division');
  add('count first',step+'repeat(div(1,0),add(2147483647,1),s)','Division');
  add('min count',trap+'repeat(-2147483648,1,s)','Limit');
  add('max count',trap+'repeat(10000,1,s)','Division');
  add('high count',trap+'repeat(2147483647,1,s)','Limit');
  add('lazy',trap+'if false {repeat(-1,div(1,0),s)} else {42}',42);
  add('computed',step+'if true {add(3,repeat(sub(23,6),-5,s))} else {div(1,0)}',134);
  add('late overflow',step+'repeat(4,2147483645,s)','Overflow');
  add('lazy step','fn s(x:Int,i:Int)->Int{return if lt(i,3) {add(x,i)} else {div(x,0)}} return repeat(3,2,s)',5);
  add('late step fault','fn s(x:Int,i:Int)->Int{return if lt(i,3) {add(x,i)} else {div(x,0)}} return repeat(4,2,s)','Division');
  add('bool','fn s(x:Bool,i:Int)->Bool{return if lt(i,2) {x} else {not(x)}} return repeat(7,true,s)',false);
  const m=add('count as seed',step+'repeat(5,5,s)',15);
  const modified=structuredClone(m);
  const ins=modified.functions[modified.entry].body.instructions;
  const rep=ins.at(-1);
  rep.cost=129;
  rep.seed=rep.count;
  // Original seed is still evaluated. Use the same immutable slot after the loop.
  ins.push({op:'add',id:'result',type:'Int',lhs:rep.id,rhs:rep.count,cost:1});
  modified.functions[modified.entry].body.terminator.value='result';
  rows.push(['shared count and explicit cost',modified,20]);
  // Legal typed costs independent of source conversion. One entry unit
  // leaves exactly 9,999 iterations, exposing the last zero-based index.
  const edge=require("./call-fixtures").typed("fn s(x:Int,i:Int)->Int{return i} return repeat(9999,0,s)");
  for (const v of edge.functions[1].body.instructions) if (v.op==="const") v.cost=0;
  rows.push(["final index",edge,9998]);
  return rows;
}
module.exports={repeatCases,indices};
