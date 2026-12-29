'use strict';
const assert=require('node:assert/strict');

// Check the independently assembled reference after byte equality.
// The batch also indexes the checked length table and advances frame cursors.
module.exports=function bounds(disassembly,batch=false) {
  const ins=disassembly.split('\n').map(s=>s.match(/^\s*([0-9a-f]+):\s+(.+)$/))
    .filter(Boolean).map(m=>[parseInt(m[1],16),m[2].replace(/\s+/g,' ')]);
  const ops=ins.map(x=>x[1]),targets=new Set();
  if (batch) {
    assert.deepEqual(ops.slice(0,6),['push r12','push r13','push r14',
      'mov r12,rdi','mov r13,rsi','xor r14d,r14d']);
    assert.deepEqual(ops.slice(-4),['pop r14','pop r13','pop r12','ret']);
    assert.deepEqual(ops.filter(op=>/^(push|pop|ret)/.test(op)),[...ops.slice(0,3),...ops.slice(-4)]);
    const index=ops.indexOf('movzx r8d,WORD PTR [r12+r14*2+0x8]');
    assert.equal(ops[index-2],'cmp r14d,DWORD PTR [r12+0x4]');
    assert.match(ops[index-1],/^jae .*<finish>$/);
    const next=ops.indexOf('sub edx,r9d');
    assert.deepEqual(ops.slice(next+1,next+4),['lea rdi,[rdi+r8*2]','add rsi,0x1c','inc r14d']);
    assert.equal(parseInt(ops[next+4].split(' ')[1],16),ins[index-2][0]);
    const guard=ops.indexOf('lea rax,[rdi+r8*2]');
    assert.deepEqual(ops.slice(guard+1,guard+3),['lea r10,[r12+0x200]','cmp rax,r10']);
    assert.match(ops[guard+3],/^ja .*<refuse>$/);
    assert.equal(ops.filter(op=>op==='mov rsi,r13').length,3);
    assert.equal(ops.filter(op=>op==='movdqu XMMWORD PTR [rsi+0x1c],xmm0').length,1);
    for (let i=0;i<4;i++) {
      assert(8+2*i+2<=16);
      assert(28*i+28+16<=128);
      for (let k=0;k<24;k++) assert(28*i+20+k<16+28*(i+1));
    }
    for (let base=0;base<=256;base++) for (let n=0;n<=128 && base+n<=256;n++)
      assert(16+2*(base+n)<=528);
  }
  for (const op of ops) {
    if (batch) assert.doesNotMatch(op,/\b(call|rsp|rbp|rbx|r15|rip)\b/);
    else assert.doesNotMatch(op,/\b(call|push|pop|rsp|rbp|rbx|r1[2-5]|rip)\b/);
    if (op.startsWith('j')) {
      const addr=parseInt(op.split(' ')[1],16);
      assert(ins.some(([pc])=>pc===addr));
      targets.add(addr);
    }
  }
  if (batch) {
    const i=ops.indexOf('movzx r8d,WORD PTR [r12+r14*2+0x8]');
    assert(!targets.has(ins[i][0]) && !targets.has(ins[i-1][0]));
  }
  const extra=new Set(['cmp r14d,DWORD PTR [r12+0x4]','movzx r8d,WORD PTR [r12+r14*2+0x8]',
    'lea rax,[rdi+r8*2]','lea r10,[r12+0x200]','lea rdi,[rdi+r8*2]',
    'movzx r9d,WORD PTR [rsi+0x8]']);
  const first=ops.indexOf('xor r11d,r11d'),last=ops.indexOf('sub edx,r9d');
  let reads=0,writes=0;
  for (const [i,[pc,op]] of ins.entries()) {
    if (batch && extra.has(op)) continue;
    if (!op.includes('[') || op==='lea eax,[r9+0x1]') continue;
    if (op==='movzx eax,WORD PTR [rdi+r9*2+0x10]') {
      reads++;
      assert.equal(ops[i-2],'cmp r9d,edx');
      assert.match(ops[i-1],/^jae .*<limit>$/);
      assert.equal(ops[i+1],'inc r9d');
      assert(!targets.has(pc) && !targets.has(ins[i-1][0]));
    } else if (op==='mov BYTE PTR [rsi+r11*1+0x14],al') {
      writes++;
      assert.equal(ops[i-4],'cmp r11d,ecx');
      assert.equal(ops[i-3].split(' ')[0],'jae');
      assert.equal(parseInt(ops[i-3].split(' ')[1],16),ins[i+1][0]);
      assert.equal(ops[i+1],'inc r11d');
      for (let j=i-3;j<=i;j++) assert(!targets.has(ins[j][0]));
    } else {
      const m=op.match(/^(cmp|movzx r8d,|movdqu|mov) ?(XMMWORD|DWORD|WORD|BYTE) PTR \[(rdi|rsi)(?:\+(0x[0-9a-f]+))?\]/);
      assert(m,op);
      const input=m[3]==='rdi';
      assert.equal(input,m[1].startsWith('cmp')||m[1].startsWith('movzx'));
      const width={XMMWORD:16,DWORD:4,WORD:2,BYTE:1}[m[2]];
      assert(Number(m[4]||0)+width<=(input?10:batch && i>=first && i<last?44:128));
    }
  }
  assert.equal(reads,2);
  assert.equal(writes,6);
  // Enumerate loop invariants for every valid span length and prefix cap.
  for (let n=0;n<=128;n+=4) for (let j=0;j<n;j+=4) {
    for (let r=j;r<j+4;r++) assert(16+2*r+1<16+2*n && 16+2*n<=528);
    for (let k=0;k<=24;k++) for (let i=3*j/4;i<3*j/4+3;i++) {
      assert(i<96);
      if (i<k) assert(20+i<44);
    }
  }
};
