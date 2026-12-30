# Win64 leaf instruction allowlist. Both leaves use only volatile registers.
.intel_syntax noprefix
.text
.p2align 4
.globl runelle_demo_div
runelle_demo_div:
  test edx,edx
  je zero
  # Low 32 bits equal zero exactly for INT32_MIN. ~y is zero only for -1.
  lea r8d,[rcx-2147483648]
  mov r9d,edx
  not r9d
  mov eax,1
  or r9d,r8d
  je done
  mov eax,ecx
  mov ecx,edx
  cdq
  idiv ecx
  shl rax,32
done:
  ret
zero:
  mov eax,2
  ret
.p2align 4,0xcc
.globl runelle_demo_not
runelle_demo_not:
  mov eax,ecx
  xor al,1
  ret
