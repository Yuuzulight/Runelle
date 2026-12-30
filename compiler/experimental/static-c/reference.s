# Independent instruction allowlist for the freestanding GCC 14.2 fixture.
.intel_syntax noprefix
.text
.p2align 4
.globl runelle_demo_div
.type runelle_demo_div,@function
runelle_demo_div:
  mov edx,2
  test esi,esi
  je .Lfault
  cmp edi,0x80000000
  jne .Lok
  cmp esi,-1
  jne .Lok
  mov edx,1
  xor esi,esi
.Lfault:
  mov eax,edx
  shl rsi,32
  and eax,3
  or rax,rsi
  ret
  .p2align 4
.Lok:
  mov eax,edi
  cdq
  idiv esi
  xor edx,edx
  mov esi,eax
  mov eax,edx
  shl rsi,32
  and eax,3
  or rax,rsi
  ret
.size runelle_demo_div,.-runelle_demo_div
.section .note.GNU-stack,"",@progbits
