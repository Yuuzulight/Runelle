'use strict';
const symbol='runelle_demo_parts';
function windows([x,y]) {
  const out=['.intel_syntax noprefix','.text'];
  for(const entry of ['low','high']) {
    out.push('.globl '+entry,'.seh_proc '+entry,entry+':','sub rsp,40',
      '.seh_stackalloc 40','.seh_endprologue','mov ecx,'+x,'mov edx,'+y,'call '+symbol);
    if(entry==='high') out.push('shr rax,32');
    out.push('add rsp,40','ret','.seh_endproc');
  }
  return out.join('\n')+'\n';
}
function linux(rows) {
  const out=['.intel_syntax noprefix','.text','.globl _start','_start:',
    'test rsp,15','jnz Lbad','sub rsp,16'];
  for(const [x,y] of rows) {
    out.push('mov edi,'+x,'mov esi,'+y,'call '+symbol,'mov [rsp],rax',
      'mov eax,1','mov edi,1','mov rsi,rsp','mov edx,8','syscall','cmp rax,8','jne Lbad');
  }
  out.push('mov QWORD PTR [rsp],0','xor edi,edi','jmp Lexit','Lbad: mov edi,1',
    'Lexit: mov eax,60','syscall','ud2','.section .note.GNU-stack,"",@progbits');
  return out.join('\n')+'\n';
}
module.exports={symbol,windows,linux};
