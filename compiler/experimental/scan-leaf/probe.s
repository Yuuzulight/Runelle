# Test-only SysV caller. The original 260 bytes start at rsp+320 after
# six pushes and 264 bytes of outgoing arguments. Compare the whole copy.
.intel_syntax noprefix
.text
.globl probe256
.type probe256,@function
probe256:
  push rbp
  push rbx
  push r12
  push r13
  push r14
  push r15
  sub rsp,264
  mov rdi,rsp
  lea rsi,[rsp+320]
  mov ecx,65
  rep movsd
  mov rbp,rsp
  mov ebx,72
  mov r12d,73
  mov r13d,74
  mov r14d,75
  mov r15d,76
  call read256
  cmp rsp,rbp
  jne failed
  cmp rbx,72
  jne failed
  cmp r12,73
  jne failed
  cmp r13,74
  jne failed
  cmp r14,75
  jne failed
  cmp r15,76
  jne failed
  mov rdi,rsp
  lea rsi,[rsp+320]
  mov ecx,65
  repe cmpsd
  jne failed
  add rsp,264
  pop r15
  pop r14
  pop r13
  pop r12
  pop rbx
  pop rbp
  ret
failed:
  ud2
.size probe256,.-probe256
.section .note.GNU-stack,"",@progbits
