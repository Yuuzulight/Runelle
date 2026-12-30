'use strict';
// Independent interval proof. Split the entire signed domain at every
// predicate, rejecting empty intervals. Evaluate both endpoints against
// the proposed monotone formula. A constant leaf is then proved throughout.
module.exports=function oracle(body,transfers=[]) {
  const intervals=[];
  function split([op,,id,args],lo,hi) {
    if(lo>hi) return false;
    if(op==='const') {intervals.push([lo,hi,id]);return true;}
    if(op!=='if') return false;
    const [cond,l,r]=args;
    if(cond[0]!=='lt') return false;
    const [x,y]=cond[3];
    if(x[0]!=='param'||x[2]!==0||y[0]!=='const') return false;
    return split(l,lo,y[2]-1)&&split(r,y[2],hi);
  }
  if(!split(body,-2147483648,2147483647)||intervals.length<5) return;
  const low=intervals[1][0]/2, high=intervals.at(-1)[0];
  if(!Number.isInteger(low)||low<1||!Number.isInteger(Math.log2(low))) return;
  const bias=intervals[0][2]-Math.log2(low);
  if(bias< -2147483648) return;
  for(const [a,b,k] of intervals) for(const t of [a,b]) {
    const v=BigInt(Math.min(high,Math.max(low,t)));
    if(v.toString(2).length-1+bias!==k) return;
  }
  // Extra redundant splits are outside this optimization.
  if(high!==low*2**(intervals.length-1)) return;
  // Independent witnesses from the complete path to each terminal.
  // Establish bounds using comparisons against zero and the first
  // out-of-range numerator, without maintaining the emitter's state.
  function certified({op,path}) {
    if(op!=='div') return false;
    const tests=path.filter(([t])=>t[0]==='lt');
    const lower=(index,min)=>tests.some(([[,,, [x,y]],truth])=>
      !truth && x[2]===index && y[0]==='const' && BigInt(y[2])>=min);
    const ordered=tests.some(([[,,, [x,y]],truth])=>!truth && x[2]===0 &&
      y[0]==='param' && y[2]===1);
    const limit=2n*BigInt(high);
    const upper=limit>2147483647n || tests.some(([[,,, [x,y]],truth])=>
      truth && x[2]===0 && y[0]==='const' && BigInt(y[2])<=limit);
    return lower(1,1n) && (ordered || lower(0,0n)) && upper;
  }
  if(transfers.length && transfers.every(certified))
    return ['or edi,'+low,'bsr eax,edi','add eax,'+bias,'cdqe','ret'];
  return ['mov eax,'+low,'cmp edi,eax','cmovl edi,eax','mov eax,'+high,
    'cmp edi,eax','cmovg edi,eax','bsr eax,edi','add eax,'+bias,'cdqe','ret'];
};
