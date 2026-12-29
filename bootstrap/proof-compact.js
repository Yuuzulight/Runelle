'use strict';
// Stage C diagnostic only. Remove exactly the independently certified
// retained JO groups from a *separate* candidate. Never mutate fallback.
const assert=require('node:assert/strict');
const {verify,verifySummaries}=require('./proof-flow-checker');
const {checkAnchor}=require('./proof-native-anchor');
const {verifyCompact,verifyCompactSummaries}=require('./proof-compact-checker');
const negativeSlots=new Set([0x80,0x88,0x90,0x98,0xa0,0xa8,0xb0,0xb8,0xc0,0xc8,0xd0,0xd8,0xe0,0xe8,0xf0,0xf8]);
const positiveParams=new Set([0x10,0x18,0x20,0x28]);
function decode(raw){
  assert.ok(raw.length>=26&&raw.length<=262144,'raw proof-size cap');
  const hex=(p,n)=>raw.subarray(p,p+n).toString('hex');
  const at=(p,s)=>hex(p,s.length/2)===s;
  assert.ok(at(0,'41bd')&&raw.readInt32LE(2)>=0&&at(6,'41be00020000')&&raw[12]===0xe9&&at(17,'b90300000041ff5720'),'exact experimental header/trap');
  const groups=[];
  const add=(pc,size,kind,rel=null,arith=null)=>{
    assert.ok(size>0&&pc+size<=raw.length,'truncated '+kind);
    if(rel){
      const delta=rel.width===1?raw.readInt8(pc+rel.off):raw.readInt32LE(pc+rel.off);
      rel={...rel,target:pc+rel.next+delta};
    }
    groups.push({pc,size,kind,rel,arith});
  };
  add(0,6,'fuel');add(6,6,'depth');add(12,5,'entry',{off:1,width:4,next:5});add(17,9,'overflow-trap');
  let p=26;
  while(p<raw.length){
    const a=raw[p],b=raw[p+1],c=raw[p+2];let n=0,k=null,rel=null,arith=null;
    if(at(p,'5356574156415541ff57')&&[0,8,16,24,32].includes(raw[p+10])&&at(p+11,'415d415e5f5e5b')){n=18;k='service';}
    else if(at(p,'41ffce7909b90500000041ff5720')){n=14;k='depth-guard';rel={off:4,width:1,next:5};}
    else if(at(p,'41ffcd7909b90600000041ff5720')){n=14;k='fuel-guard';rel={off:4,width:1,next:5};}
    else if(at(p,'39d00f85')||at(p,'39d00f8d')||at(p,'85c00f84')){n=8;k='condition';rel={off:4,width:4,next:8};}
    else if(at(p,'39d00f94c00fb6c0')||at(p,'39d00f9cc00fb6c0')){n=8;k='compare-value';}
    else if(a===0xe8||a===0xe9){n=5;k=a===0xe8?'call':'jump';rel={off:1,width:4,next:5};}
    else if(at(p,'0f80')){n=6;k='overflow';rel={off:2,width:4,next:6};}
    else if(at(p,'5389c3')||at(p,'5689c6')||at(p,'5789c7')){n=3;k='cache-decl';}
    else if(a===0xb8){n=5;k='literal';}
    else if(a===0x05||a===0x2d||a===0x25){n=5;k='immediate';arith=a===0x05?'add':a===0x2d?'sub':null;}
    else if(at(p,'69c0')){n=6;k='immediate';arith='mul';}
    else if([0x01,0x29,0x21].includes(a)&&[0xd0,0xd8,0xf0,0xf8].includes(b)){n=2;k='register-arithmetic';arith=a===0x01?'add':a===0x29?'sub':null;}
    else if([0x03,0x2b,0x23].includes(a)&&b===0x45&&negativeSlots.has(c)){n=3;k='memory-arithmetic';arith=a===0x03?'add':a===0x2b?'sub':null;}
    else if(a===0x0f&&b===0xaf&&[0xc2,0xc3,0xc6,0xc7].includes(c)){n=3;k='register-arithmetic';arith='mul';}
    else if(a===0x0f&&b===0xaf&&c===0x45&&negativeSlots.has(raw[p+3])){n=4;k='memory-arithmetic';arith='mul';}
    else if(a===0x8b&&b===0x45&&(negativeSlots.has(c)||positiveParams.has(c))){n=3;k='load';}
    else if(a===0x89&&b===0x45&&negativeSlots.has(c)){n=3;k='store';}
    else if(a===0x89&&[0xc1,0xc2,0xd1,0xc3,0xc6,0xc7,0xd8,0xf0,0xf8].includes(b)){n=2;k='move';}
    else if(at(p,'4889e5')){n=3;k='frame';}
    else if(at(p,'d3e8')){n=2;k='shift';}
    else if(at(p,'41ffc6')){n=3;k='depth-restore';}
    else if([0x50,0x55,0x58,0x59,0x5b,0x5d,0x5e,0x5f].includes(a)){n=1;k='stack';}
    else if(a===0xc3){n=1;k='return';}
    else if(a===0xc2&&p+3<=raw.length&&[8,16,24,32].includes(raw.readUInt16LE(p+1))){n=3;k='return-args';}
    else throw Error('unsupported exact scalar group at '+p);
    if(k==='overflow')assert.ok(groups.at(-1)?.arith,'detached overflow guard');
    add(p,n,k,rel,arith);p+=n;
  }
  assert.equal(p,raw.length,'complete decode');
  const starts=new Set(groups.map(g=>g.pc));
  for(const g of groups)if(g.rel){
    const target=g.rel.target;assert.ok(starts.has(target),'interior/out-of-range target '+target);
    if(g.kind==='overflow')assert.equal(target,17,'wrong overflow trap');
    else if(g.kind==='depth-guard'||g.kind==='fuel-guard')assert.equal(target,g.pc+g.size,'wrong exact guard skip');
    else assert.ok(target>=26,'branch or call aliases reserved entry/trap');
  }
  return groups;
}
function compactChecked(source,raw,events,certificate,anchor,checkProof,checkLayout,{maxBytes=262144}={}){
  // Make fallback first. No mutation of raw is ever permitted.
  const fallback=reason=>({status:'fallback',reason,raw:Buffer.from(raw),removed:0});
  try{
    assert.ok(Number.isInteger(maxBytes)&&maxBytes>=0&&maxBytes<=262144&&raw.length<=maxBytes,'compaction cap');
    checkAnchor(anchor,source,raw,events);
    checkProof(source,raw,events,certificate,anchor);
    if(!certificate.candidates.length)return fallback('no eligible retained guards');
    const groups=decode(raw),byPc=new Map(groups.map((g,i)=>[g.pc,i])),remove=new Set();
    for(const claim of certificate.candidates){
      assert.ok(!remove.has(claim.pc),'duplicate claimed PC');
      const i=byPc.get(claim.pc),g=groups[i],prev=groups[i-1];
      assert.equal(g?.kind,'overflow','claim must identify a retained JO group');
      assert.equal(g.size,6);assert.equal(g.rel.target,17);
      assert.equal(prev?.arith,claim.op,'checked arithmetic predecessor identity');
      assert.equal(prev.pc+prev.size,g.pc);
      remove.add(g.pc);
    }
    for(const g of groups)if(g.rel)assert.ok(!remove.has(g.rel.target),'control edge targets removed JO');
    const map=new Map();let size=0;
    for(const g of groups)if(!remove.has(g.pc)){map.set(g.pc,size);size+=g.size;}
    assert.equal(size,raw.length-6*remove.size);
    const candidate=Buffer.alloc(size);
    for(const g of groups)if(!remove.has(g.pc)){
      const to=map.get(g.pc);raw.copy(candidate,to,g.pc,g.pc+g.size);
      if(g.rel){
        assert.ok(map.has(g.rel.target),'missing mapped target');
        const delta=map.get(g.rel.target)-(to+g.rel.next);
        if(g.rel.width===1){assert.ok(delta>=-128&&delta<=127,'rel8 range');candidate.writeInt8(delta,to+g.rel.off);}
        else{assert.ok(delta>=-2147483648&&delta<=2147483647,'rel32 range');candidate.writeInt32LE(delta,to+g.rel.off);}
      }
    }
    // Do not publish or run a candidate until a second, separate decoder
    // reconstructs correspondence and validates the complete byte mapping.
    checkLayout(source,raw,events,certificate,candidate,anchor);
    return{status:'compacted',raw:candidate,removed:remove.size};
  }catch(e){return fallback(e.message);}
}
// Keep the original v1 entry point strictly v1-only. The separate
// diagnostic v2 path requires the anchored independent summary verifier.
function compact(source,raw,events,certificate,anchor,options){
  return compactChecked(source,raw,events,certificate,anchor,verify,verifyCompact,options);
}
function compactSummaries(source,raw,events,certificate,anchor,options){
  return compactChecked(source,raw,events,certificate,anchor,verifySummaries,verifyCompactSummaries,options);
}
module.exports={compact,compactSummaries};
