'use strict';
const {isProxy}=require('node:util').types;
const {parse}=require('../../../runelle/pure');
const {Fault,tokenize}=require('../../../runelle/check');
const {MAX_MODULES}=require('../../../runelle/modules');
const {verify}=require('../../scalar');

// Conservative profile, including private declarations outside the entry's
// call closure. Reserve these spellings even in identifier positions.
const excluded=new Set(['input','Bytes','strings','String','const','rune',
  'struct','form','enum','element','collection','trait','impl','grant',
  'requires','ensures','authority','generate','<','>']);
function lowerGraph(source,libraries) {
  if(arguments.length!==2 || isProxy(libraries) || !Array.isArray(libraries) ||
      Object.getPrototypeOf(libraries)!==Array.prototype) throw new Error('Invalid graph');
  const n=libraries.length;
  if(n<1||n>MAX_MODULES) throw new Fault('ModuleLimit');
  const units=[];
  let total=0;
  for(let i=-1;i<n;i++) {
    const d=i<0?{value:source}:Object.getOwnPropertyDescriptor(libraries,i);
    if(!d||!Object.hasOwn(d,'value')||typeof d.value!=='string'||d.value.length>8192)
      throw new Fault('Source');
    total+=d.value.length;
    if(total>32768) throw new Fault('ModuleLimit');
    if(i>=0) units.push(d.value);
  }
  if(Reflect.ownKeys(libraries).length!==n+1) throw new Error('Invalid graph');
  for(const text of [source,...units])
    if(tokenize(text).tokens.some(t=>excluded.has(t.word))) throw new Fault('UnsupportedGraphFeature');

  // The checked linker resolves visibility, dependencies, and types first.
  // Its function indices are local to defining units. Follow the resolved
  // object identities instead, including transitively private helpers.
  const {root}=parse(source,units);
  const ids=new Map(),active=new Set(),ir=[];
  function functionId(fn) {
    if(!fn||!fn.body) throw new Fault('Unknown');
    if(ids.has(fn)) return ids.get(fn);
    if(active.has(fn)) throw new Fault('ModuleCycle');
    active.add(fn);
    const body=tree(fn.body);
    active.delete(fn);
    const id=ir.length;
    ir.push([fn.types.slice(),fn.body.type,body]);
    ids.set(fn,id);
    return id;
  }
  function tree(node) {
    // Preserve source argument order. Only declarations are shared, never
    // argument evaluation, conditional arms, calls or callback executions.
    const args=(node.args||[]).map(tree);
    const value=node.kind==='call'||node.kind==='repeat'?functionId(node.fn):
      node.kind==='param'?node.index:node.kind==='const'?node.value:null;
    return [node.kind,node.type,value,args];
  }
  const result=tree(root);
  ir.push([[],root.type,result]);
  verify(ir);
  return ir;
}
module.exports={lowerGraph};
