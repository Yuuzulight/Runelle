'use strict';
// Independent ordering for the stack audit and source-tree assembler.
// Recover the exports from linkScalar's complete, remapped declaration
// table via typed probe bodies. Never execute a probe or emit its calls.
const {parse,parseScalarModules}=require('../../runelle/pure');
const {tokenize}=require('../../runelle/check');
module.exports=function resolve(text) {
  const [source,units]=JSON.parse(text);
  const p=parse(source,units),tokens=(p.hasStrings?require('../../runelle/strings').tokenizePure:tokenize)(source).tokens;
  const imports=[];
  const start=(p.hasInput?3:1)+(p.hasStrings?1:0);
  let i=start;
  for (;tokens[i].word==='import';i+=4) imports.push(tokens[i+3].word);
  const header=[tokens[0],...tokens.slice(start,i)].map(t=>t.word).join(' ');
  const locals=Array.from(p.functions.values()).slice(imports.length);
  const probes=imports.map((key,j)=>{
    const f=p.functions.get(key);
    const args=f.types.map(t=>t==='Int'?'0':'false');
    let name='_probe'+j;
    while (p.functions.has(name)) name+='_';
    return 'fn '+name+'()->'+f.body.type+'{return '+key+'('+args.join(',')+')}';
  });
  const checked=parseScalarModules([header,...probes,'return 0'].join(' '),units);
  const wrappers=Array.from(checked.functions.values()).slice(-imports.length);
  const exported=new Map(),order=new Set();
  for (const [j,w] of wrappers.entries()) {
    if (w.body.kind!=='call') throw Error('Invalid export reference');
    exported.set(p.functions.get(imports[j]),w.body.fn);
    const stack=[[w.body.fn,false]];
    while (stack.length) {
      const [f,done]=stack.pop();
      if (order.has(f)) continue;
      if (done) { order.add(f); continue; }
      stack.push([f,true]);
      // Push callees in reverse preorder so the first call is on top.
      const nodes=[f.body],calls=[];
      while (nodes.length) {
        const n=nodes.pop();
        if (n.fn) calls.push(n.fn);
        if (n.args) nodes.push(...n.args.slice().reverse());
      }
      for (const fn of calls.reverse()) stack.push([fn,false]);
    }
  }
  function rebind(n) {
    if (exported.has(n.fn)) n.fn=exported.get(n.fn);
    for (const arg of n.args||[]) rebind(arg);
  }
  for (const f of locals) { rebind(f.body); order.add(f); }
  rebind(p.root);
  return {...p,functions:new Map(Array.from(order,(f,j)=>[j,f]))};
};
