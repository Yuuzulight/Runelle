'use strict';
const {sysvIndexText}=require('../../x64');
const {isDeepStrictEqual:same}=require('node:util');

// Preserve the entire verified #279 result for all refusals and slow paths.
module.exports=function accumulate(ir) {
  const slow=sysvIndexText(ir);
  const [repeat,,id,inputs]=ir.at(-2)[2];
  if(repeat!=='repeat'||inputs.some(n=>n[0]!=='param')||inputs[0][2]===inputs[1][2]) return slow;
  const [op,,,terms]=ir[id][2];
  if(op!=='add') return slow;
  const p=i=>['param','Int',i,[]];
  const call=terms.find(n=>n[0]==='call');
  if(!call||!terms.some(n=>same(n,p(0)))) return slow;
  const [cond,yes,no]=call[3];
  if(!same(ir[call[2]],[['Bool','Int','Int'],'Int',
    ['if','Int',null,[['param','Bool',0,[]],p(1),p(2)]]])) return slow;
  if(cond[0]!=='lt'||!same(cond[3][0],p(1))||cond[3][1][0]!=='const') return slow;
  const prefix=same(yes,p(1)),constant=prefix?no:yes;
  if((!prefix&&!same(no,p(1)))||constant[0]!=='const') return slow;
  // 6 visits before step 0, then 8 in the step and 3 in the selector.
  // All contributions nonnegative, all intermediate sums fit before seed.
  const cap=Math.floor((10000-6)/11),c=constant[2];
  if(c<0||cap*c+cap*(cap-1)/2>2147483647) return slow;
  const k=Math.max(0,Math.min(cap,cond[3][1][2]));
  const bytes=[],emit=s=>bytes.push(...Buffer.from(s,'hex'));
  const word=n=>bytes.push(n&255,n>>>8&255,n>>>16&255,n>>>24);
  const swap=inputs[0][2]===1;
  emit(swap?'81fe':'81ff');word(cap);
  emit('0f87');const ref=bytes.length;word(0); // unsigned above, args untouched
  if(swap) emit('87fe');
  emit('b9');word(k);emit('39cf0f42cf'); // ecx=min(n,k)
  emit('8d41ff0fafc1d1e8'); // eax=T(ecx), T(m)=m*(m-1)/2
  if(!prefix) emit('8d57ff0fafd7d1ea29c289d0'); // T(n)-T(ecx)
  if(c) {
    if(prefix) emit('29cf89f9'); // ecx=n-ecx
    if(c>127) {emit('69c9');word(c);}
    else if(c!==1) {emit('6bc9');bytes.push(c);}
    emit('01c8');
  }
  // A single checked add is equivalent to all monotone prefixes.
  emit('01f070034898c3b800000080c3');
  const fast=Buffer.from(bytes);
  fast.writeInt32LE(fast.length-ref-4,ref);
  return Buffer.concat([fast,slow]);
};
