'use strict';
function driver(args,budgets) {
  const out=['.intel_syntax noprefix','.text','.globl _start','_start:',
    'test rsp,15','jnz .Lbad','sub rsp,16'];
  for (const i of args.keys()) for (const fuel of budgets) {
    // Private probe only. Record = status, value, spent, completed C calls.
    out.push('mov edi,'+fuel,'call .Lcase'+i,'mov [rsp],rax','mov [rsp+8],edx','mov [rsp+12],ecx',
      'mov eax,1','mov edi,1','mov rsi,rsp','mov edx,16','syscall','cmp rax,16','jne .Lbad');
  }
  out.push('pxor xmm0,xmm0','movdqa [rsp],xmm0','xor edi,edi','jmp .Lexit',
    '.Lbad: mov edi,1','.Lexit: mov eax,60','syscall','ud2');
  return out;
}
module.exports=driver;
