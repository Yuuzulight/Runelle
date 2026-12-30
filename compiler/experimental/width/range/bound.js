'use strict';
// Abstract evaluation only on a validated and expansion-bounded numeric
// pair program. Count both lazy arms. Never use root signature literals.
module.exports=function bound(root) {
  const min=-2147483648,max=2147483647,unknown={lo:min,hi:max};
  const stop=Symbol();
  let visits=3; // pair entry call and both actuals
  function range(lo,hi) {
    lo=Math.max(min,lo);hi=Math.min(max,hi);
    return lo<=hi?{lo,hi}:unknown;
  }
  function join(a,b) {
    if(Array.isArray(a)) return a.map((x,i)=>join(x,b[i]));
    return range(Math.min(a.lo,b.lo),Math.max(a.hi,b.hi));
  }
  // Follow only parameter aliases through predicates. A true result
  // with a literal false then-arm implies the condition was false.
  function refine(test,truth,ids,env) {
    const a=test.args||[];
    if(test.kind==='call') {
      const mapped=a.map(x=>x.kind==='param'?ids[x.index]:x.kind==='const'?{literal:x.value}:null);
      refine(test.fn.body,truth,mapped,env);
    } else if(test.kind==='if') {
      for(const i of [1,2]) if(a[i].kind==='const'&&Boolean(a[i].value)!==truth) {
        refine(a[0],i===2,ids,env);
        break;
      }
    } else if(test.kind==='lt'&&a[0].kind==='param') {
      const j=ids[a[0].index];
      const k=a[1].kind==='const'?a[1].value:a[1].kind==='param'?ids[a[1].index]?.literal:undefined;
      if(!Number.isInteger(j)||!Number.isInteger(k)) return;
      const {lo,hi}=env[j];
      env[j]=truth?range(lo,Math.min(hi,k-1)):range(Math.max(lo,k),hi);
    }
  }
  function visit(n,env) {
    if(++visits>10000) throw stop;
    const a=n.args||[];
    if(n.kind==='param') return env[n.index];
    if(n.kind==='const') return range(n.value,n.value);
    if(n.kind==='if') {
      visit(a[0],env);
      const arm=i=>{
        const next=env.slice();
        refine(a[0],i===1,env.map((_,j)=>j),next);
        return visit(a[i],next);
      };
      return join(arm(1),arm(2));
    }
    const args=a.map(x=>visit(x,env)),[x,y]=args;
    switch(n.kind) {
      case 'call':return visit(n.fn.body,args);
      case 'construct':return args;
      case 'field':return x[n.index];
      case 'add':return range(x.lo+y.lo,x.hi+y.hi);
      case 'sub':return range(x.lo-y.hi,x.hi-y.lo);
      case 'mul':case 'div':case 'eq':case 'lt':return unknown;
      case 'repeat': {
        if(x.hi>10000) throw stop;
        let state=y,all=y;
        for(let i=0;i<x.hi;i++) {
          state=visit(n.fn.body,[state,range(i,i)]);
          all=join(all,state);
        }
        return all;
      }
      default:throw stop;
    }
  }
  try {visit(root.fn.body,[unknown,unknown]);}
  catch(e) {if(e===stop) return 10001;throw e;}
  return visits;
};
