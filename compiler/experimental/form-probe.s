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
  mov rbx,rsp
  mov rbp,-2
  mov r12,-3
  mov r13,-4
  mov r14,-5
  mov r15,-6
  mov QWORD PTR [rsp],-7
  call execute
  cmp rbx,rsp
  jne fail
  cmp rbp,-2
  jne fail
  cmp r12,-3
  jne fail
  cmp r13,-4
  jne fail
  cmp r14,-5
  jne fail
  cmp r15,-6
  jne fail
  cmp QWORD PTR [rsp],-7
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
