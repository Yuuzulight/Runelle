'use strict';
const assert = require('node:assert/strict');
const { fromScalarIR } = require('../../../ir/schema');
const { optimizeModule } = require('../../../ir/optimizer');
const { lower } = require('../../scalar');
const { cases } = require('../../scalar-cases');
const { run } = require('../../../runelle/pure');
const { literal,copy,charge } = require('./fixtures');

const typed = source => fromScalarIR(lower('program '+source));
const params = n => Array.from({length:n},(_,i)=>'x'+i);
function chain(count,arity,leaf) {
  const names=params(arity), formals=names.map(x=>x+':Int').join(',');
  const functions=Array.from({length:count-1},(_,i)=>
    'fn f'+i+'('+formals+')->Int{return '+(i?'f'+(i-1)+'('+names.join(',')+')':leaf)+'}');
  return functions.join(' ')+' return f'+(count-2)+'('+names.map((_,i)=>i+1).join(',')+')';
}

// Two calls in one frame. The second reuses the saved result twice. The
// parameter, caller and callee support identically spelled local bindings.
function alias(flag) {
  const m=typed('fn f(t:Bool,x:Int,y:Int)->Int{return if t {sub(x,y)} else {div(x,y)}} return f(true,1,2)');
  const [f,main]=m.functions;
  const param=(id,index,type,cost)=>({op:'param',id,type,index,cost});
  const calc=op=>({op,id:op,type:'Int',lhs:'saved',rhs:'rhs',cost:3});
  const arm=op=>({instructions:[calc(op)],terminator:{kind:'yield',value:op}});
  f.body={instructions:[
    param('flag',0,'Bool',0), param('lhs',1,'Int',2),param('rhs',2,'Int',1),
    copy('saved','lhs',2),
    {op:'if',id:'result',type:'Int',cond:'flag',cost:1,then:arm('sub'),else:arm('div')},
  ],terminator:{kind:'return',value:'result'}};
  const call=(id,args)=>({op:'call',id,type:'Int',callee:0,args,cost:4});
  main.body={instructions:[
    literal('flag',flag,1,'Bool'),literal('lhs',23,1),literal('rhs',0,1),
    call('saved',['flag','lhs','rhs']),charge(2),
    call('result',['flag','saved','saved']),
    {op:'add',id:'sum',type:'Int',lhs:'result',rhs:'saved',cost:1},
  ],terminator:{kind:'return',value:'sum'}};
  return m;
}

function callCases() {
  const rows=[];
  function add(name,raw,want,optimized=false) {
    const source=/^(program|system)\b/.test(raw)?raw:'program '+raw;
    let actual;
    try { actual=run(source); } catch(e) { if(!e.detail)throw e; actual=e.detail.code; }
    assert.equal(actual,want,name);
    const m=fromScalarIR(lower(source));
    rows.push([name,m,want]);
    if (optimized) rows.push(['optimized '+name,optimizeModule(m).module,want]);
  }
  for (const i of [0,6,18,19,20,21,22,23,24,25,26]) add('scalar '+i,...cases[i],true);
  add('nullary','fn z()->Int{return -7} fn pair()->Int{return add(z(),z())} return pair()',-14);
  add('eight frames',chain(8,8,'sub(x0,x7)'),-7);
  add('deep unwind',chain(8,7,'div(x0,0)'),'Division');
  add('ignored second fault','fn f(x:Int,y:Int)->Int{return x} return f(div(1,0),add(2147483647,1))','Division');
  add('result sign','fn f(x:Int)->Int{return x} return f(-2147483648)',-2147483648);
  add('untaken call','fn bad(x:Int)->Int{return div(1,x)} fn g(b:Bool)->Int{return if b {42} else {bad(0)}} return g(true)',42);
  add('bool chain','fn flip(b:Bool)->Bool{return not(b)} fn g(b:Bool)->Bool{return flip(flip(b))} return g(true)',true);
  add('nested overflow','fn inc(x:Int)->Int{return add(x,1)} fn g(x:Int)->Int{return inc(inc(x))} return g(2147483646)','Overflow');
  rows.push(['aliases',alias(1),23],['captured trap',alias(0),'Division']);
  const expensive=alias(1);
  expensive.functions[1].body.instructions[0].cost=9969;
  rows.push(['exact fuel',expensive,23]);
  const late=structuredClone(expensive);
  late.functions[1].body.instructions[0].cost++;
  rows.push(['late limit',late,'Limit']);
  return rows;
}
module.exports={typed,chain,alias,callCases};
