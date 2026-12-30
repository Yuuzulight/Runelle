'use strict';
// Forward must-analysis, independent of interference and coloring.
// Each register starts unknown. A store establishes one slot identity.
// At joins retain only identities agreed upon by all incoming paths.
module.exports=function verified(ops,regs,numeric=false) {
  for(const [k,r] of regs) if(!(numeric?[6,7,8,9,10]:[1,6,7,8,9,10,11]).includes(r)||
      !Number.isInteger(k)||k<0||k>=3072||k%4) return false;
  const incoming=[new Map()],work=[0];
  // Incoming argument identities are distinct from nonnegative slots.
  if(numeric) {incoming[0].set(7,-1);incoming[0].set(6,-2);}
  const targets=new Map();
  ops.forEach(([op,k],i)=>{if(op==='label') targets.set(k,i);});
  function reach(i,env) {
    if(i===ops.length) return true;
    if(!Number.isInteger(i)||!ops[i]) return false;
    if(!incoming[i]) {
      incoming[i]=new Map(env);
      work.push(i);
    } else {
      const old=incoming[i],n=old.size;
      for(const [r,k] of old) if(env.get(r)!==k) old.delete(r);
      if(old.size<n) work.push(i);
    }
    return true;
  }
  while(work.length) {
    const i=work.pop(),env=new Map(incoming[i]);
    const [op,k,b]=ops[i],r=regs.get(k);
    if(numeric&&!['argument','load','store','add','sub','mul','div','lt','eq','inc',
      'finished','jmp','false','label','imm','count'].includes(op)) return false;
    switch(op) {
      case 'argument':
        if(!numeric||(k!==0&&k!==1)||env.get(7-k)!==-1-k) return false;
        break;
      case 'div':
        if(!numeric||(r!==undefined&&env.get(r)!==k)) return false;
        break;
      case 'store':if(r!==undefined) env.set(r,k);break;
      case 'add':case 'sub':case 'mul':case 'lt':case 'eq':
      case 'load':case 'inc':case 'finished':
        if(r!==undefined&&env.get(r)!==k) return false;
        if(op==='finished'&&!reach(targets.get(b),env)) return false;
        break;
      case 'jmp':
        if(k!=='tag'&&!reach(targets.get(k),env)) return false;
        continue;
      case 'false':if(!reach(targets.get(k),env)) return false;break;
      case 'other':if(!reach(targets.get(b),env)) return false;break;
      case 'reserve':if(!reach(targets.get(b??'slow'),env)) return false;break;
      case 'label':case 'visits':case 'charge':case 'imm':
      case 'length':case 'count':case 'read':break;
      default:return false;
    }
    if(!reach(i+1,env)) return false;
  }
  return true;
};
