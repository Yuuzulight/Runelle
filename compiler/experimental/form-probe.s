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
  .ifdef INPUT_FRAME
  # Forward the SysV MEMORY argument by value. The incoming copy starts
  # after six saves, alignment and the return address. Guard the tail.
  sub rsp,272
  mov QWORD PTR [rsp+264],-8
  .set off,0
  .rept 33
    mov rax,[rsp+272+64+off]
    mov [rsp+off],rax
    .set off,off+8
  .endr
  .endif
  call execute
  .ifdef TEXT_RESULT
  # Test-only, process-local capture of the four private return lanes.
  .hidden text_copy
  movdqu [rip+text_copy],xmm1
  movdqu [rip+text_copy+16],xmm2
  movdqu [rip+text_copy+32],xmm3
  movdqu [rip+text_copy+48],xmm4
  .endif
  .ifdef INPUT_FRAME
  cmp QWORD PTR [rsp+264],-8
  jne fail
  .set off,0
  .rept 33
    mov rcx,[rsp+272+64+off]
    cmp [rsp+off],rcx
    jne fail
    .set off,off+8
  .endr
  add rsp,272
  .endif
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
