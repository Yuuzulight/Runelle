# Trusted SysV caller. Dirty both upper halves and check nonvolatile
# registers and stack restoration on success and nonlocal faults.
.intel_syntax noprefix
.text
.globl probe
.type probe,@function
probe:
  push rbp
  push rbx
  push r12
  push r13
  push r14
  push r15
  sub rsp,8
  mov [rsp],rsp
  mov ebp,71
  mov ebx,72
  mov r12d,73
  mov r13d,74
  mov r14d,75
  mov r15d,76
  mov edi,edi
  mov esi,esi
  movabs rax,0xcafe123400000000
  or rdi,rax
  movabs rax,0x9876abcd00000000
  or rsi,rax
  call pairi32
  cmp rsp,[rsp]
  jne fail
  cmp rbp,71
  jne fail
  cmp rbx,72
  jne fail
  cmp r12,73
  jne fail
  cmp r13,74
  jne fail
  cmp r14,75
  jne fail
  cmp r15,76
  jne fail
  add rsp,8
  pop r15
  pop r14
  pop r13
  pop r12
  pop rbx
  pop rbp
  ret
fail:
  ud2
.size probe,.-probe
.section .note.GNU-stack,"",@progbits
