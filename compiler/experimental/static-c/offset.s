# SysV AMD64. First eightbyte = base | count << 32. Second = stride.
.intel_syntax noprefix
.text
.p2align 4
.globl runelle_demo_offset
.type runelle_demo_offset,@function
runelle_demo_offset:
  mov [rsp-16],rdi
  shr rdi,32
  xor eax,eax
  imul edi,esi
  mov [rsp-8],esi
  seto al
  jo .LproductFault
  xor edx,edx
  add edi,[rsp-16]
  cmovno eax,edi
  seto dl
  shl rax,32
  or rax,rdx
  ret
  .p2align 4
.LproductFault:
  mov edx,eax
  xor eax,eax
  shl rax,32
  or rax,rdx
  ret
.size runelle_demo_offset,.-runelle_demo_offset
.section .note.GNU-stack,"",@progbits
