'use strict';
// Independent Stage C correspondence checker. No import of proof-compact's
// decoder, mapping or copying code. Revalidate the Stage B certificate and
// reconstruct both instruction sequences from actual original/candidate bytes.
const assert=require('node:assert/strict');
const {verify,verifySummaries}=require('./proof-flow-checker');
const {checkAnchor}=require('./proof-native-anchor');
function scan(bytes){
  assert.ok(bytes.length>=26&&bytes.length<=262144,'candidate proof-size cap');
  const h=bytes.toString('hex');
  assert.ok(/^41bd[0-9a-f]{8}41be00020000e9[0-9a-f]{8}b90300000041ff5720/.test(h),'invalid exact profile header');
  assert.ok(bytes.readInt32LE(2)>=0,'invalid fuel constant');
  const out=[];
  const item=(at,size,rel=null,arithmetic=null)=>{
    if(rel){
      const d=rel.width===1?bytes.readInt8(at+rel.off):bytes.readInt32LE(at+rel.off);
      rel={...rel,target:at+rel.next+d};
    }
    out.push({at,size,rel,arithmetic,text:h.slice(2*at,2*(at+size))});
  };
  item(0,6);item(6,6);item(12,5,{off:1,width:4,next:5,kind:'entry'});item(17,9);
  // Exact concrete grouped subset. Cache wrappers, call/tick skip guards,
  // compare materialization, condition branches and cache declarations
  // are indivisible; generic memory/relative opcodes are not accepted.
  const pattern=/(?:5356574156415541ff57(?:00|08|10|18|20)415d415e5f5e5b|41ffce7909b90500000041ff5720|41ffcd7909b90600000041ff5720|(?:39d00f(?:85|8d)|85c00f84)[0-9a-f]{8}|39d00f(?:94|9c)c00fb6c0|(?:e8|e9|0f80|b8)[0-9a-f]{8}|5389c3|5689c6|5789c7|(?:05|2d|25|69c0)[0-9a-f]{8}|(?:01|29|21)(?:d0|d8|f0|f8)|0faf(?:c2|c3|c6|c7)|(?:03|2b|23|0faf)45(?:80|88|90|98|a0|a8|b0|b8|c0|c8|d0|d8|e0|e8|f0|f8)|8b45(?:10|18|20|28|80|88|90|98|a0|a8|b0|b8|c0|c8|d0|d8|e0|e8|f0|f8)|8945(?:80|88|90|98|a0|a8|b0|b8|c0|c8|d0|d8|e0|e8|f0|f8)|89(?:c1|c2|d1|c3|c6|c7|d8|f0|f8)|4889e5|d3e8|41ffc6|c2(?:0800|1000|1800|2000)|50|55|58|59|5b|5d|5e|5f|c3)/gy;
  let p=26;
  while(p<bytes.length){
    pattern.lastIndex=p*2;const m=pattern.exec(h);
    assert.ok(m,'unsupported, truncated or unguarded candidate group at '+p);
    const ins=m[0],size=ins.length/2;let rel=null,arith=null;
    if(/^41ff(?:ce|cd)7909/.test(ins))rel={off:4,width:1,next:5,kind:'bounded-skip'};
    else if(/^(?:39d00f(?:85|8d)|85c00f84)/.test(ins))rel={off:4,width:4,next:8,kind:'condition'};
    else if(ins.startsWith('e8')||ins.startsWith('e9'))rel={off:1,width:4,next:5,kind:ins.startsWith('e8')?'call':'jump'};
    else if(ins.startsWith('0f80'))rel={off:2,width:4,next:6,kind:'overflow'};
    if(/^(?:05|01(?:d0|d8|f0|f8)|0345)/.test(ins))arith='add';
    else if(/^(?:2d|29(?:d0|d8|f0|f8)|2b45)/.test(ins))arith='sub';
    else if(/^(?:69c0|0faf)/.test(ins))arith='mul';
    if(rel?.kind==='overflow')assert.ok(out.at(-1)?.arithmetic,'overflow without exact arithmetic predecessor');
    item(p,size,rel,arith);p+=size;
  }
  assert.equal(p,bytes.length,'complete candidate decode');
  const starts=new Map(out.map((r,i)=>[r.at,i]));
  for(const r of out)if(r.rel){
    const t=r.rel.target;
    assert.ok(starts.has(t),'candidate edge into instruction interior or outside code: '+t);
    if(r.rel.kind==='overflow')assert.equal(t,17,'overflow edge does not target exact trap');
    else if(r.rel.kind==='bounded-skip')assert.equal(t,r.at+r.size,'bounded guard skip target changed');
    else assert.ok(t>=26,'control edge aliases reserved header/trap');
  }
  return{groups:out,starts};
}
function verifyCompactChecked(source,original,events,certificate,candidate,anchor,checkProof){
  checkAnchor(anchor,source,original,events);
  checkProof(source,original,events,certificate,anchor);
  assert.ok(certificate.candidates.length>0,'no eligible retained guards');
  const A=scan(original),B=scan(candidate),drop=new Map();
  for(const claim of certificate.candidates){
    assert.ok(!drop.has(claim.pc),'duplicate guard PC');
    const ix=A.starts.get(claim.pc),r=A.groups[ix],prev=A.groups[ix-1];
    assert.equal(r?.rel?.kind,'overflow','proved site not actual retained overflow branch');
    assert.equal(r.size,6);assert.equal(r.rel.target,17);
    assert.equal(prev?.arithmetic,claim.op,'proved arithmetic predecessor mismatch');
    assert.equal(prev.at+prev.size,r.at);
    drop.set(claim.pc,claim.guard);
  }
  for(const r of A.groups)if(r.rel)assert.ok(!drop.has(r.rel.target),'original control target aliases removed guard');
  const kept=A.groups.filter(r=>!drop.has(r.at));
  assert.equal(candidate.length,original.length-drop.size*6,'wrong compact byte length');
  assert.equal(B.groups.length,kept.length,'wrong compact group count');
  const map=new Map();
  for(let i=0;i<kept.length;i++){
    const old=kept[i],fresh=B.groups[i];
    map.set(old.at,fresh.at);
    assert.equal(old.size,fresh.size,'kept group length changed');
    assert.equal(old.arithmetic,fresh.arithmetic,'arithmetic operation changed');
    if(old.rel){
      assert.ok(fresh.rel,'relative control group disappeared');
      assert.deepEqual([fresh.rel.off,fresh.rel.width,fresh.rel.next,fresh.rel.kind],
        [old.rel.off,old.rel.width,old.rel.next,old.rel.kind],'relative operand family changed');
      const begin=old.rel.off*2,end=(old.rel.off+old.rel.width)*2;
      assert.equal(old.text.slice(0,begin)+old.text.slice(end),
        fresh.text.slice(0,begin)+fresh.text.slice(end),'nonrelative group bytes changed');
    }else{
      assert.ok(!fresh.rel,'new relative instruction');
      assert.equal(fresh.text,old.text,'kept instruction bytes changed');
    }
  }
  let edges=0;
  for(let i=0;i<kept.length;i++){
    const old=kept[i],fresh=B.groups[i];
    if(old.rel){
      assert.ok(map.has(old.rel.target),'original target omitted');
      assert.equal(fresh.rel.target,map.get(old.rel.target),'control destination not exact mapped target');
      edges++;
    }
  }
  return{removed:drop.size,keptGroups:kept.length,edges,originalBytes:original.length,candidateBytes:candidate.length};
}
function verifyCompact(source,original,events,certificate,candidate,anchor){
  return verifyCompactChecked(source,original,events,certificate,candidate,anchor,verify);
}
function verifyCompactSummaries(source,original,events,certificate,candidate,anchor){
  return verifyCompactChecked(source,original,events,certificate,candidate,anchor,verifySummaries);
}
module.exports={verifyCompact,verifyCompactSummaries};
