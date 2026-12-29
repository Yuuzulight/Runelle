'use strict';

// Dependency-order control deliberately renames private helpers. Each module
// has a local index zero, and both branches use Base's same function identity.
const diamond = {
  name: 'distinct private helpers and shared dependency',
  sources: [
    'domain Right access Base.lift art helper(x:Int)->Int { return sub(x,1) } export art right(x:Int)->Int { return invoke helper(lift(x)) }',
    'module Base fn helper(x:Int)->Int { return add(x,1) } export fn lift(x:Int)->Int { return helper(x) }',
    'module Left import Base.lift fn helper(x:Int)->Int { return mul(x,2) } export fn left(x:Int)->Int { return helper(lift(x)) }',
  ],
  source: 'system access Left.left access Right.right return add(invoke left(2),right(2))',
  inline: 'program fn b(x:Int)->Int { return add(x,1) } fn lift(x:Int)->Int { return b(x) } fn l(x:Int)->Int { return mul(x,2) } fn left(x:Int)->Int { return l(lift(x)) } fn r(x:Int)->Int { return sub(x,1) } fn right(x:Int)->Int { return r(lift(x)) } return add(left(2),right(2))',
  expected: 8,
};
const steps = 'module Step export fn step(a:Int,i:Int)->Int { return add(a,1) }';
const stepInline = 'program fn step(a:Int,i:Int)->Int { return add(a,1) } return ';
const fault = 'module Faults export fn overflow(x:Int)->Int { return add(x,1) } export fn divide(x:Int)->Int { return div(x,0) }';
const faultInline = 'program fn overflow(x:Int)->Int { return add(x,1) } fn divide(x:Int)->Int { return div(x,0) } return ';
module.exports = [
  diamond,
  { name:'repeat just below fuel limit', sources:[steps],
    source:'program import Step.step return repeat(3332,0,step)',
    inline:stepInline+'repeat(3332,0,step)', expected:3332 },
  { name:'repeat exceeds shared fuel', sources:[steps],
    source:'program import Step.step return repeat(3333,0,step)',
    inline:stepInline+'repeat(3333,0,step)', expected:'Limit' },
  { name:'left argument fault precedes right', sources:[fault],
    source:'program import Faults.overflow import Faults.divide return add(overflow(2147483647),divide(1))',
    inline:faultInline+'add(overflow(2147483647),divide(1))', expected:'Overflow' },
  { name:'lazy Bool with an unused faulting arm', sources:[fault],
    source:'program import Faults.overflow import Faults.divide return if true { lt(overflow(3),5) } else { lt(divide(1),3) }',
    inline:faultInline+'if true { lt(overflow(3),5) } else { lt(divide(1),3) }', expected:true },
  { name:'selected right argument fault', sources:[fault],
    source:'program import Faults.overflow import Faults.divide return add(overflow(1),divide(1))',
    inline:faultInline+'add(overflow(1),divide(1))', expected:'Division' },
];
