'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {createHash}=require('node:crypto');
const {lower}=require('./bytes-ir-v1');
const {analyze}=require('./bytes-values-v1');
const {prefix,expressions,literals,divisions,repeats,reusablePCM}=require('./bytes-general-fixtures');

// Independent fixture oracle. Enumerate local paths only for small trusted
// programs. Compare their ordered visit/apply traces with direct IR walks,
// then compute liveness forward from definition to last use on each path.
function check(wire) {
  const functions=analyze(wire);
  const ir=JSON.parse(wire)[1];
  assert.equal(functions.length,ir.length);
  for (const [index,{params,result,values,events,peakScalars}] of functions.entries()) {
    const [types,ret,root]=ir[index];
    assert.deepEqual(params,types);
    assert.equal(result,ret);
    const ids=new Map();
    function number(node) {
      const id=params.length+ids.size;
      ids.set(node,id);
      const [op,type,k,args]=node;
      const v=values[id];
      assert.deepEqual([v.op,v.type,v.k],[op,type,k]);
      args.forEach(number);
    }
    number(root);
    assert.equal(values.length,params.length+ids.size);
    function expected(node) {
      const [op,,,args]=node, id=ids.get(node);
      const start=['visit',id,[],null];
      if (op==='if') {
        return expected(args[0]).flatMap(condition=>args.slice(1).flatMap(arm=>
          expected(arm).map(path=>[start,...condition,['branch',id,[ids.get(args[0])],null],
            ...path,['yield',id,[ids.get(arm)],null],['merge',id,[],id]])));
      }
      const inputs=op==='param'?[node[2]]:args.map(a=>ids.get(a));
      let paths=[[start]];
      for (const a of args) {
        const child=expected(a);
        paths=paths.flatMap(p=>child.map(q=>p.concat(q)));
      }
      return paths.map(path=>[...path,['apply',id,inputs,id]]);
    }
    const paths=[];
    function follow(i,path) {
      assert(i>path.at(-1) || !path.length);
      const next=path.concat(i);
      if (!events[i].next.length) paths.push(next);
      else for (const j of events[i].next) follow(j,next);
    }
    follow(0,[]);
    const traces=paths.map(path=>path.map(i=>{
      const {kind,owner,uses,def}=events[i];
      return [kind,owner,uses,def];
    }));
    assert.deepEqual(traces,expected(root).map(p=>[...p,['return',ids.get(root),[ids.get(root)],null]]));
    const live=events.map(()=>new Set()), across=events.map(()=>new Set());
    for (const path of paths) {
      const defined=new Map(params.map((_,id)=>[id,-1]));
      for (const [at,i] of path.entries()) {
        for (const v of events[i].uses) {
          assert(defined.has(v),'use before definition');
          for (let j=defined.get(v)+1;j<=at;j++) {
            live[path[j]].add(v);
            if (j<at) across[path[j]].add(v);
          }
        }
        const id=events[i].def;
        if (id!==null) {
          assert(!defined.has(id));
          defined.set(id,at);
        }
      }
    }
    const counts=live.map(set=>[...set].filter(v=>values[v].type!=='Bytes').length);
    assert.equal(peakScalars,Math.max(...counts));
    for (const [i,e] of events.entries()) {
      assert.equal(e.liveScalars,counts[i]);
      if (e.kind==='apply' && ['call','repeat'].includes(values[e.owner].op))
        assert.deepEqual(e.liveAcross,[...across[i]].sort((a,b)=>a-b));
    }
    for (const [v,value] of values.entries()) {
      assert.equal(value.definition,events.findIndex(e=>e.def===v));
      assert.deepEqual(value.uses,events.flatMap((e,i)=>e.uses.includes(v)?[i]:[]));
    }
  }
  return functions;
}

test('all reusable qualification programs agree with path and lifetime oracle',()=>{
  const cases=[...expressions,...literals,...divisions,...repeats,...reusablePCM];
  assert.equal(cases.length,95);
  for (const {source} of cases) check(lower(source));
});

test('exact #83 tree and local scalar peaks',()=>{
  const wire=lower(reusablePCM[0].source);
  assert.equal(createHash('sha256').update(wire).digest('hex'),
    'ba939c94634cb25f5bb167245b3e40a93a795c0deca756adda836aa73afcfd07');
  const fs=check(wire);
  assert.deepEqual(fs.map(f=>f.peakScalars),[4,3,3,3,1]);
  assert.deepEqual(fs.map(f=>f.values.slice(0,f.params.length).map(v=>v.uses.length)),
    [[2,3],[2],[1,2],[4],[]]);
});

test('call boundaries retain live siblings and opaque snapshot tokens',()=>{
  const source=prefix+'fn id(x:Int)->Int{return x} return add(1,byte(input(),id(0)))';
  const f=check(lower(source)).at(-1);
  const site=f.events.find(e=>e.liveAcross);
  assert.deepEqual(site.liveAcross.map(id=>f.values[id].type),['Int','Bytes']);
  check(lower(prefix+'return if not(false) {div(1,0)} else {byte(input(),0)}'));
});

test('reject malformed and noncanonical input before analysis',()=>{
  const wire=lower(prefix+'return byte(input(),0)');
  for (const invalid of [null,{},'[]',' '+wire,wire.replace('"Bytes"','"Int"')])
    assert.throws(()=>analyze(invalid),e=>e.detail?.code==='InvalidBytesIR');
});
