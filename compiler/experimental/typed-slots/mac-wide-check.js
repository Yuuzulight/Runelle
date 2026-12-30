'use strict';
const assert=require('node:assert/strict');
const hash=b=>require('node:crypto').createHash('sha256').update(b).digest('hex');

// Resolve the sole branch from the pinned canary object to the entry.
// Linked __text is checked separately against the resulting bytes.
function guardText(object,arm){
  const u=p=>object.readUInt32LE(p);
  assert.deepEqual([u(0),u(4),u(12)],[0xfeedfacf,arm?0x100000c:0x1000007,1]);
  assert.deepEqual([u(32),u(96),u(164)],[25,1,1]);
  assert.equal(object.toString('ascii',104,110),'__text');
  const offset=u(152),size=arm?444:133,rel=u(160);
  assert.equal(object.readBigUInt64LE(144),BigInt(size));
  assert.equal(u(rel),arm?200:70);
  assert.equal(u(rel+4)>>>24,0x2d);
  const text=object.subarray(offset,offset+size);
  assert.equal(hash(text),arm?'ad66fc5e15c4c0fe5fa43170938734adac6292474bbcee8e6d9b4890a86d32dd':
    '5ac2545266793c166996b22d1acbb0f3c97ff4d405febea479c294253eddfe75');
  return text;
}
function resolveGuard(text,arm,guard,entry){
  const b=Buffer.from(text);
  const delta=entry-guard-(arm?200n:74n);
  if(arm){
    assert(delta%4n===0n && delta>=-(1n<<27n) && delta<(1n<<27n));
    b.writeUInt32LE(0x94000000+Number(BigInt.asUintN(26,delta/4n)),200);
  }else b.writeInt32LE(Number(delta),70);
  return b;
}

// Independently enumerate each SSA call and its actual argument slots.
function armStack(mod,assembly){
  const frames=assembly.split(/^LF\d+:\n/m).slice(1);
  const ids=[mod.entry,...mod.functions.slice(0,mod.entry).keys()];
  assert.equal(frames.length,ids.length);
  for(const [i,id] of ids.entries()){
    const lines=frames[i].trim().split('\n');
    assert.deepEqual(lines.slice(0,3),['stp x29, x30, [sp, #-16]!','mov x29, sp','sub sp, sp, #240']);
    assert.deepEqual(lines.slice(-3),['add sp, sp, #240','ldp x29, x30, [sp], #16','ret']);
    const fn=mod.functions[id];
    let p=3;
    for(let j=0;j<fn.params.length;j++){
      if(j>=8)assert.equal(lines[p++],'ldr w9, [x29, #'+(16+4*(j-8))+']');
      assert.equal(lines[p++],'str w'+Math.min(j+1,9)+', [sp, #'+(32+4*j)+']');
    }
    const calls=[],offset=new Map();
    function visit(block){
      for(const s of block.instructions){
        if(s.op==='if'){visit(s.then);visit(s.else);}
        if(s.op==='call'||s.op==='repeat')calls.push(s);
        if(s.op!=='charge')offset.set(s.id,96+4*offset.size);
      }
    }
    visit(fn.body);
    for(let j=p;j<lines.length-3;j++){
      const line=lines[j];
      assert.doesNotMatch(line,/\b[wx](?:1[2-9]|2\d|30)\b|^(?:add|sub|mov) sp|\]!/);
      if(!line.startsWith('bl '))continue;
      const s=calls.shift();
      assert.equal(line,'bl LF'+s.callee);
      assert.equal(lines[j+1],'cbnz w2, LF'+id+'_return');
      if(s.op==='repeat'){
        assert.deepEqual(lines.slice(j-5,j-3),['ldr w1, [sp, #224]','ldr w2, [sp, #228]']);
      }else{
        const setup=[];
        s.args.forEach((v,k)=>{
          setup.push('ldr w'+Math.min(k+1,9)+', [sp, #'+offset.get(v)+']');
          if(k>=8)setup.push('str w9, [sp, #'+4*(k-8)+']');
        });
        assert.deepEqual(lines.slice(j-setup.length,j),setup);
      }
    }
    assert.equal(calls.length,0);
  }
}
module.exports={armStack,guardText,resolveGuard,hash};
