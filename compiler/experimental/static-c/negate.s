# SysV Boolean input in dil. Only al is defined on return.
.intel_syntax noprefix
.text
.p2align 4
.globl runelle_demo_not
.type runelle_demo_not,@function
runelle_demo_not:
  mov eax,edi
  xor eax,1
  ret
.size runelle_demo_not,.-runelle_demo_not
.section .note.GNU-stack,"",@progbits
