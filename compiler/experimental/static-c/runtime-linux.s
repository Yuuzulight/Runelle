.intel_syntax noprefix
.text
.globl _start
_start:
  test rsp,15
  jnz .Lbad
  sub rsp,16
  xor r8d,r8d
.Lread:
  xor eax,eax
  xor edi,edi
  lea rsi,[rsp+r8]
  mov edx,7
  sub edx,r8d
  syscall
  test rax,rax
  js .Lbad
  jz .Leof
  add r8d,eax
  cmp r8d,6
  jbe .Lread
  jmp .Lbad
.Leof:
  cmp r8d,6
  jne .Lbad
  mov edi,[rsp]
  movsx esi,WORD PTR [rsp+4]
  call runelle_demo_parts
  mov [rsp],rax
  mov eax,1
  mov edi,1
  mov rsi,rsp
  mov edx,8
  syscall
  cmp rax,8
  jne .Lbad
  mov QWORD PTR [rsp],0
  xor edi,edi
  jmp .Lexit
.Lbad:
  mov edi,1
.Lexit:
  mov eax,60
  syscall
  ud2
.section .note.GNU-stack,"",@progbits
