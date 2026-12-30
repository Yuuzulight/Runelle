'use strict';
const {inlineText}=require('../inline');

// Expand only calls with total, atomic actuals. Counting the original
// visited nodes (including actuals and tests) bounds execution independently
// of how few nodes remain. Pair root 0s are ABI placeholders, never facts.
module.exports=function specialize(ir,terminal=false,dense=false) {
  const prior=inlineText(ir,true); // validates original IR and signature
  if(ir.length<3) return prior;
  let left=1024-3,selected=false;
  const stop=Symbol();
  function visit(node,env,depth) {
    const [op,type,id,args]=node;
    if(--left<0 || depth>32 || op==='repeat') throw stop;
    if(op==='const') return node;
    if(op==='param') return env ? env[id] : node;
    const child=x=>visit(x,env,depth+1);
    if(op==='call') {
      if(args.some(a=>a[0]!=='param'&&a[0]!=='const')) throw stop;
      return visit(ir[id][2],args.map(child),depth);
    }
    if(op==='if') {
      const test=child(args[0]);
      if(test[0]==='const') {
        selected=true;
        return child(args[test[2]?1:2]);
      }
      return [op,type,id,[test,child(args[1]),child(args[2])]];
    }
    const xs=args.map(child);
    if((op==='lt'||op==='eq')&&xs.every(a=>a[0]==='const')) {
      const [a,b]=xs.map(x=>x[2]);
      return ['const','Bool',Number(op==='lt'?a<b:a===b),[]];
    }
    return [op,type,id,xs];
  }
  const residual=ir.slice();
  const [params,type,body]=ir.at(-2);
  try {residual[ir.length-2]=[params,type,visit(body,null,1)];}
  catch(e) {if(e===stop) return terminal ? inlineText(ir,true,true,dense) : prior; throw e;}
  if(!selected) return dense ? inlineText(ir,true,true,true) : prior;
  // Expanded IR may exceed the whole-program node limit.
  try {require("../../scalar").verify(residual);}
  catch(e) {if(e.message==="Invalid scalar IR") return prior; throw e;}
  return inlineText(residual,true);
};
