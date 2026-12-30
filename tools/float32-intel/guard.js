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

function canary(){
  const lines=['.text','.p2align 2','.globl _guard','_guard:'];
  const emit=(...args)=>lines.push(...args);
    const regs=['%rbx','%rbp','%r12','%r13','%r14','%r15'];
    for(const r of regs)emit('pushq '+r);
    emit('subq $8, %rsp','movq %rsp, (%rsp)','testq $15, %rsp','jne Lbad');
    for(const [i,r] of regs.entries())emit('movq $-'+(i+11)+', '+r);
    emit('callq _runelle_slots','cmpq %rsp, (%rsp)','jne Lbad');
    for(const [i,r] of regs.entries())emit('cmpq $-'+(i+11)+', '+r,'jne Lbad');
    emit('addq $8, %rsp');
    for(const r of regs.reverse())emit('popq '+r);
    emit('retq','Lbad:','ud2');
  return lines.join('\n')+'\n';
}
module.exports={canary,guardText,resolveGuard,hash};
