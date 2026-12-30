.intel_syntax noprefix
.text
.globl _main
_main:
  push rbp
  mov rbp,rsp
  sub rsp,16
  mov DWORD PTR [rbp-4],0
Lread:
  xor edi,edi
  mov eax,[rbp-4]
  lea rsi,[rbp+rax-16]
  mov edx,7
  sub edx,eax
  call QWORD PTR [rip+_read@GOTPCREL]
  test rax,rax
  js Lbad
  je Leof
  add [rbp-4],eax
  cmp DWORD PTR [rbp-4],6
  jbe Lread
  jmp Lbad
Leof:
  cmp DWORD PTR [rbp-4],6
  jne Lbad
  mov edi,[rbp-16]
  movsx esi,WORD PTR [rbp-12]
  call _runelle_demo_parts
  mov [rbp-16],rax
  mov edi,1
  lea rsi,[rbp-16]
  mov edx,8
  call QWORD PTR [rip+_write@GOTPCREL]
  cmp rax,8
  jne Lbad
  xor eax,eax
  jmp Ldone
Lbad:
  mov eax,1
Ldone:
  mov QWORD PTR [rbp-16],0
  leave
  ret
