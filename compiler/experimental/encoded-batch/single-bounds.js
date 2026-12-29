'use strict';
const assert=require('node:assert/strict');

// Check the independently assembled reference after byte equality.
// The only dynamic addresses are the two guarded loads and six stores.
module.exports=function bounds(disassembly) {
  const ins=disassembly.split('\n').map(s=>s.match(/^\s*([0-9a-f]+):\s+(.+)$/))
    .filter(Boolean).map(m=>[parseInt(m[1],16),m[2].replace(/\s+/g,' ')]);
  const ops=ins.map(x=>x[1]),targets=new Set();
  for (const op of ops) {
    assert.doesNotMatch(op,/\b(call|push|pop|rsp|rbp|rbx|r1[2-5]|rip)\b/);
    if (op.startsWith('j')) {
      const addr=parseInt(op.split(' ')[1],16);
      assert(ins.some(([pc])=>pc===addr));
      targets.add(addr);
    }
  }
  let reads=0,writes=0;
  for (const [i,[pc,op]] of ins.entries()) {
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
      assert(Number(m[4]||0)+width<=(input?10:128));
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
