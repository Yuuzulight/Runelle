.intel_syntax noprefix
.text
.p2align 4
.globl _runelle_demo_parts
_runelle_demo_parts:
  push rbp
  mov rbp,rsp
  test si,si
  je Lzero
  mov eax,edi
  neg eax
  seto al
  cmp si,-1
  sete cl
  test al,cl
  je Ldivide
  movabs rcx,0x1000000000000
  xor eax,eax
  jmp Lpack
Lzero:
  movabs rcx,0x2000000000000
  xor eax,eax
  jmp Lpack
Ldivide:
  movsx ecx,si
  mov eax,edi
  cdq
  idiv ecx
  movzx ecx,dx
  shl rcx,32
Lpack:
  or rax,rcx
  pop rbp
  ret
.subsections_via_symbols
