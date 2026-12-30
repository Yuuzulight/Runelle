.intel_syntax noprefix
.text
.p2align 4
.globl runelle_demo_parts
runelle_demo_parts:
  test dx,dx
  je .Lzero
  mov eax,ecx
  neg eax
  seto al
  cmp dx,-1
  sete r8b
  test al,r8b
  je .Ldivide
  movabs rcx,0x1000000000000
  jmp .Lfault
.Lzero:
  movabs rcx,0x2000000000000
.Lfault:
  xor eax,eax
  or rax,rcx
  ret
.Ldivide:
  movsx r8d,dx
  mov eax,ecx
  cdq
  idiv r8d
  movzx ecx,dx
  shl rcx,32
  or rax,rcx
  ret
