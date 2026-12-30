'use strict';
const {verify}=require('../../scalar');
const {sysvDecisionText}=require('../../x64');
const {isDeepStrictEqual:same}=require('node:util');

// x and y are Int32 bit representations of uint32. Only this fully
// guarded quotient has a total, unsigned product interpretation.
function productText(ir) {
  verify(ir);
  const c=k=>['const','Int',k,[]], p=i=>['param','Int',i,[]];
  const test=(op,a,b)=>[op,'Bool',null,[a,b]];
  const choose=(cond,v,other)=>['if','Int',null,[cond,c(v),other]];
  if (ir.length!==2 || !same(ir[1],[[],'Int',['call','Int',0,[c(0),c(0)]]]))
    return sysvDecisionText(ir);
  let t=ir[0][2];
  for (let i=0;i<4 && t[0]==='if';i++) t=t[3][2];
  const k=t[3][0]?.[3][0]?.[3][0]?.[2];
  if (!Number.isInteger(k) || k<0) return sysvDecisionText(ir);
  for (const i of [0,1]) {
    const x=p(i),y=p(1-i);
    let body=choose(test('lt',['div','Int',null,[c(k),x]],y),1,c(0));
    for (const a of [y,x]) body=choose(test('lt',a,c(0)),1,body);
    for (const a of [y,x]) body=choose(test('eq',a,c(0)),0,body);
    if (!same(ir[0],[['Int','Int'],'Int',body])) continue;
    // Clear dirty high halves. IMUL low 64 bits are exact for u32*u32,
    // even above INT64_MAX. CMP overwrites flags before unsigned SETA.
    const imm=Buffer.alloc(4);
    imm.writeInt32LE(k);
    return Buffer.concat([Buffer.from('89f889f1480fafc1','hex'),
      k<=127 ? Buffer.from([0x48,0x83,0xf8,k]) : Buffer.concat([Buffer.from([0x48,0x3d]),imm]),
      Buffer.from('0f97c00fb6c0c3','hex')]);
  }
  return sysvDecisionText(ir);
}
module.exports={productText};
