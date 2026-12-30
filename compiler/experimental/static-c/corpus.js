'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {run}=require('../../../runelle/pure');
const {permit,boolPermit,reference,boolReference}=require('./contract');
const hash=b=>createHash('sha256').update(b).digest('hex');
function trusted(file,digest) {
  const text=fs.readFileSync(path.join(__dirname,file),'utf8').replaceAll('\r\n','\n');
  assert.equal(hash(text),digest);
  return text;
}
const example=trusted('division.runelle','8fc28b382ff3d2169e8b46949e4d680ef671d4f1b868caaee223cfd1a265354f');
const min=-2147483648,max=2147483647;
const cases=[[-17,5],[17,-5],[-17,-5],[1,2],[0,-1],[0,0],[1,0],[min,0],[max,0],
  [min,-1],[min,1],[min,2],[min,min],[max,min],[max,1],[max,-1],[max,max]];
const budgets=[0,1,2,3,4,10000];
const sources=cases.map(([x,y],i)=>i?'program return div('+x+','+y+')':example);
const negate=trusted('negate.runelle','8134088a5d52693057835a7658a2df2e399d4780d46d319165b337673b5ff592');
const corpus=sources.map((s,i)=>({s,ticket:permit,args:cases[i],cost:3,symbol:'runelle_demo_div'}));
corpus.splice(1,0,{s:negate,ticket:boolPermit,args:[false],cost:2,symbol:'runelle_demo_not'});
corpus.push({s:'program return not(true)',ticket:boolPermit,args:[true],cost:2,symbol:'runelle_demo_not'});
function oracle(s,budget,bool) {
  if (budget!==10000) {
    const expr=s.slice(s.indexOf('return')+6);
    s='program fn pad(x:Bool,i:Int)->Bool{return x} return if repeat('+
      (9996-budget)+',true,pad){'+expr+'}else{'+(bool?'false':'0')+'}';
  }
  try {return {value:run(s)};}
  catch (e) {
    assert(['Overflow','Division','Limit'].includes(e.detail?.code));
    return {fault:e.detail.code};
  }
}
const {lower}=require('../../scalar');
const mixed=trusted('compose.runelle','1fca7dbb469bcee89fde1304992ecd37d4dc47b1ca34d070a74c7bfd8c05d2ef');
const programs=[mixed,...[
  'if not(true){div(1,0)}else{div(15,div(-8,2))}',
  'div(div(1,0),div(-2147483648,-1))',
  'div(div(-2147483648,-1),div(1,0))',
  'div(div(27,3),div(0,0))',
  'div(-2147483648,div(-3,2))',
  'div(div(6,3),div(1,2))',
  'not(if not(true){false}else{not(false)})',
  'div(if not(false){-30}else{0},if not(true){0}else{5})',
  'not('.repeat(8)+'true'+')'.repeat(8),
  'div(div(div(64,2),div(8,2)),div(div(4,1),div(4,2)))'
].map(expr=>'program return '+expr)];
const cuts=[...Array(16).keys(),10000];

// Independent evaluation on scalar IR without the binding plan or frame layout.
// Number sites in source preorder, then collect completed calls in runtime order.
function model(source,sites,budgets=cuts) {
  const root=lower(source)[0][2];
  const ids=new Map();
  function index(node) {
    ids.set(node,ids.size+1);
    node[3].forEach(index);
    if (node[0]==='div' || node[0]==='not')
      sites.push({symbol:'runelle_demo_'+node[0]});
  }
  index(root);
  return budgets.map(fuel=>{
    let spent=0,trace=0,calls=0;
    function evaluate(node) {
      if (spent===fuel) throw 'Limit';
      spent++;
      const [op,type,value,a]=node;
      if (op==='const') return type==='Bool'?Boolean(value):value;
      if (op==='if') return evaluate(a[evaluate(a[0])?1:2]);
      const values=a.map(evaluate);
      const r=op==='div'?reference(...values):boolReference(...values);
      trace=(trace*16+ids.get(node))>>>0;
      calls++;
      if (r.fault) throw r.fault;
      return r.value;
    }
    let result;
    try {result={value:evaluate(root)};}
    catch (fault) {
      assert(['Limit','Division','Overflow'].includes(fault));
      result={fault};
    }
    assert.deepEqual(result,oracle(source,fuel,root[1]==='Bool'));
    return {result,spent,trace,calls};
  });
}

module.exports={hash,trusted,example,min,max,negate,corpus,budgets,oracle,mixed,programs,cuts,model};
