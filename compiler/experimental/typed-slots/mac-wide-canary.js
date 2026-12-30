'use strict';
// Fixed assembly only. Both probes forward the original budget and return
// two 64-bit words. Trap before returning on any preservation failure.
function canary(arm){
  const lines=['.text','.p2align 2','.globl _guard','_guard:'];
  const emit=(...args)=>lines.push(...args);
  if(arm){
    emit('stp x29, x30, [sp, #-16]!','mov x29, sp');
    const regs=[...Array.from({length:10},(_,i)=>'x'+(i+19)),
      ...Array.from({length:8},(_,i)=>'d'+(i+8))];
    for(let i=0;i<regs.length;i+=2)emit('stp '+regs[i]+', '+regs[i+1]+', [sp, #-16]!');
    for(const [i,r] of regs.entries()){
      emit('mov x9, #-'+(i+11),(i<10?'mov ':'fmov ')+r+', x9');
    }
    emit('mov x9, sp','tst x9, #15','b.ne Lbad','bl _runelle_leaf',
      'add x9, sp, #144','cmp x9, x29','b.ne Lbad');
    for(const [i,r] of regs.entries()){
      if(i>=10)emit('fmov x9, '+r);
      emit('cmn '+(i<10?r:'x9')+', #'+(i+11),'b.ne Lbad');
    }
    for(let i=regs.length-2;i>=0;i-=2)emit('ldp '+regs[i]+', '+regs[i+1]+', [sp], #16');
    emit('orr x0, x0, x2, lsl #32','ldp x29, x30, [sp], #16','ret','Lbad:','brk #0');
  }else{
    const regs=['%rbx','%rbp','%r12','%r13','%r14','%r15'];
    for(const r of regs)emit('pushq '+r);
    emit('subq $8, %rsp','movq %rsp, (%rsp)','testq $15, %rsp','jne Lbad');
    for(const [i,r] of regs.entries())emit('movq $-'+(i+11)+', '+r);
    emit('callq _runelle_slots','cmpq %rsp, (%rsp)','jne Lbad');
    for(const [i,r] of regs.entries())emit('cmpq $-'+(i+11)+', '+r,'jne Lbad');
    emit('addq $8, %rsp');
    for(const r of regs.reverse())emit('popq '+r);
    emit('retq','Lbad:','ud2');
  }
  return lines.join('\n')+'\n';
}
module.exports={canary};
