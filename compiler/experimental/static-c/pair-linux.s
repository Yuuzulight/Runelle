.intel_syntax noprefix
.text
.p2align 4
.globl runelle_demo_parts
.type runelle_demo_parts,@function
runelle_demo_parts:
  mov edx,esi
  test si,si
  je .Lzero
  cmp edi,0x80000000
  jne .Ldivide
  cmp si,-1
  jne .Ldivide
  xor eax,eax
  xor edx,edx
  mov ecx,1
.Lpack:
  movzx edx,dx
  mov eax,eax
  shl rcx,48
  shl rdx,32
  or rax,rdx
  or rax,rcx
  ret
  .p2align 3
.Ldivide:
  mov eax,edi
  movsx esi,si
  xor ecx,ecx
  cdq
  idiv esi
  jmp .Lpack
  .p2align 3
.Lzero:
  xor eax,eax
  mov ecx,2
  jmp .Lpack
.size runelle_demo_parts,.-runelle_demo_parts
.section .note.GNU-stack,"",@progbits
