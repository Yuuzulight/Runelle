'use strict';
const {Fault}=require('../../runelle/check');

// A template can precede its comparator. Place each concrete selector
// immediately after the ordinary function supplied by its explicit grant.
// The parser requires that grant to exist before the first specialization.
function schedule(program,version='Grant1') {
  const groups=new Map(),ids=new Map(),instances=[],grants=[];
  const identities=[],choices=[];
  const mixed=version==='Mono1';
  for (const [key,f] of program.functions) {
    if (!f.generic) continue;
    if (!f.trait) {
      if (version==='Grant1') throw new Fault('UnsupportedGrantProfile');
      if (f.slots.length!==3 && !(mixed && f.slots.length===1))
        throw new Fault('UnsupportedSelector');
      continue;
    }
    if (f.slots.length!==4) throw new Fault('UnsupportedGrantProfile');
    for (const [type,instance] of f.instances) {
      const impl=f.trait.implementations.get(type);
      if (!impl || impl!==instance.body.args[0].fn) throw new Fault('MissingImplementation');
      if (!groups.has(impl)) groups.set(impl,[]);
      groups.get(impl).push({key,type,instance,template:f});
    }
  }
  // One numeric namespace for every concrete body. Unconstrained
  // instances occupy their declaration's position in first-use order.
  for (const [key,impl] of program.functions) {
    if (impl.generic) {
      if (!impl.trait) for (const [type,instance] of impl.instances) {
        if (impl.slots.length===1) identities.push([ids.size,key,type]);
        else choices.push([ids.size,key,type,impl.slots[1]]);
        ids.set(instance,ids.size);
      }
      continue;
    }
    ids.set(impl,ids.size);
    for (const {key,type,instance,template} of groups.get(impl)||[]) {
      const {trait,slots}=template;
      let grant=grants.findIndex(([t,,c])=>t===trait.name && c===type);
      if (grant<0) grant=grants.push([trait.name,trait.method,type,ids.get(impl)])-1;
      instances.push([ids.size,key,grant,slots[0],slots[2]]);
      ids.set(instance,ids.size);
    }
  }
  if (mixed) return {ids,instances:[identities,choices,instances,grants]};
  if (version!=='Grant1') return {ids,instances:choices};
  if (!instances.length) throw new Fault('UnsupportedGrantProfile');
  return {ids,instances,grants};
}

// Check the specialized instruction trees without consulting parser objects.
// Fresh source binding separately disallows swapping two legal comparators.
function verify(instances,grants,functions,called,name) {
  function check(ok) { if (!ok) throw Error('Invalid form IR'); }
  const pair=(params,t)=>params.length===2 && params.every(x=>x===t);
  const slot=n=>n===0 || n===1;
  const param=(node,i)=>node[0]==='param' && node[2]===i;
  const bounded=a=>Array.isArray(a) && a.length>0 && a.length<=16;
  check(bounded(instances) && bounded(grants));
  const methods=new Map(),bindings=new Set(),used=new Set(),templates=new Map();
  const selectors=new Set();
  for (const row of instances) {
    check(Array.isArray(row) && row.length===5);
    selectors.add(row[0]);
  }
  for (const row of grants) {
    check(Array.isArray(row) && row.length===4);
    const [trait,method,t,impl]=row;
    check(name(trait) && name(method) && name(t));
    if (methods.has(trait)) check(methods.get(trait)===method);
    methods.set(trait,method);
    const key=trait+':'+t;
    check(methods.size<=8 && !bindings.has(key));
    bindings.add(key);
    check(Number.isInteger(impl) && impl>=0 && impl<functions.length-1 && !selectors.has(impl));
    const [params,result]=functions[impl];
    check(pair(params,t) && result==='Bool');
  }
  let last=-1,previousImpl=-1;
  for (const [id,key,g,first,yes] of instances) {
    check(Number.isInteger(id) && id>last && called.has(id) && name(key));
    check(Number.isInteger(g) && g>=0 && g<grants.length && slot(first) && slot(yes));
    const [trait,,t,impl]=grants[g];
    if (!used.has(g)) check(g===used.size);
    used.add(g);
    check(id===(impl===previousImpl?last:impl)+1);
    last=id; previousImpl=impl;
    if (!templates.has(key)) templates.set(key,{trait,first,yes,types:new Set()});
    const template=templates.get(key);
    check(template.trait===trait && template.first===first && template.yes===yes && !template.types.has(t));
    template.types.add(t);
    const [params,result,body]=functions[id];
    check(pair(params,t) && result===t && body[0]==='if');
    const [test,left,right]=body[3];
    check(test[0]==='call' && test[2]===impl && param(test[3][0],first) &&
      param(test[3][1],1-first) && param(left,yes) && param(right,1-yes));
  }
  check(used.size===grants.length);
}
module.exports={schedule,verify};
