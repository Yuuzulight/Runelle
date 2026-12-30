'use strict';
const assert=require('node:assert/strict');
const {tokenizePure}=require('../../runelle/strings');
const {resolve}=require('../float32-source');

// Independently spell AT&T assembly from tokens, reducing operands as calls
// close. No plan, native encoder helpers or COFF writer are used here.
function assembly({source,inputs}) {
  const {arity}=resolve(source);
  const {tokens}=tokenizePure(source);
  const first=tokens.findIndex(t=>t.word==='(')+1;
  const names=Array.from({length:arity},(_,i)=>tokens[first+4*i].word);
  const lines=['.text','push %rbp','sub $224,%rsp','lea 224(%rsp),%rbp',
    '.byte 0x81,0xf9', '.long '+inputs.length, // cmp rows,ecx with imm32
    '{disp32} jae invalid','imul $'+(4*arity)+',%ecx,%ecx',
    'lea data(%rip),%rdx','add %rcx,%rdx','{disp32} jmp inputs','data:'];
  for (const row of inputs) lines.push('.long '+row.map(w=>'0x'+w).join(','));
  lines.push('inputs:');
  for(let i=0;i<arity;i++) lines.push(
    'mov '+4*i+'(%rdx),%eax','mov %eax,%ecx','and $0x7fffffff,%eax','cmp $0x7f800000,%eax',
    '{disp32} ja nan','{disp32} je inf','test %eax,%eax','cmovz %eax,%ecx',
    'mov %ecx,'+(8+4*i)+'(%rsp)');
  lines.push('stmxcsr 72(%rsp)','movl $0x1f80,76(%rsp)','ldmxcsr 76(%rsp)');
  const ops=[],faultLines=[];
  let depth=0;
  for (const {word,line} of tokens.slice(tokens.findIndex(t=>t.word==='{')+2,-1)) {
    if (word==='(' || word===',') continue;
    if (word==='add'||word==='mul') { ops.push({word,line}); continue; }
    if (word!==')') {
      const i=names.indexOf(word);
      assert(i>=0 && depth<32);
      lines.push('mov '+(8+i*4)+'(%rsp),%eax','mov %eax,'+(-4*++depth)+'(%rbp)');
      continue;
    }
    const op=ops.pop();
    assert(depth>=2);
    const b=-4*depth, a=-4*--depth;
    lines.push('movss '+a+'(%rbp),%xmm0',op.word+'ss '+b+'(%rbp),%xmm0',
      'movd %xmm0,%eax','mov %eax,%ecx','and $0x7fffffff,%ecx','cmp $0x7f800000,%ecx',
      'mov $'+(-3-faultLines.length)+',%r9','{disp32} jae failed',
      'test %ecx,%ecx','cmovz %ecx,%eax','mov %eax,'+a+'(%rbp)');
    faultLines.push(op.line);
  }
  assert(depth===1 && !ops.length && faultLines.length<=62);
  lines.push('mov -4(%rbp),%eax','{disp32} jmp restore','failed: mov %r9,%rax',
    'restore: ldmxcsr 72(%rsp)','{disp32} jmp done','nan: mov $-1,%rax','{disp32} jmp done',
    'inf: mov $-2,%rax','{disp32} jmp done','invalid: mov $-65,%rax','{disp32} jmp done',
    // The existing slot frame also emits these unreachable integer exits.
    'mov $1,%r9d','{disp32} jmp fault','mov $2,%r9d','{disp32} jmp fault',
    'xor %r11d,%r11d','mov $3,%r9d','fault: xor %eax,%eax',
    'done: add $224,%rsp','pop %rbp','ret','');
  return {source:lines.join('\n'),faultLines};
}
module.exports={assembly};
