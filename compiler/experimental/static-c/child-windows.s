.intel_syntax noprefix
.text
.globl start
.seh_proc start
start:
  sub rsp,72
  .seh_stackalloc 72
  .seh_endprologue
  # 32: fifth argument, 40: stdin, 48: private buffer, 56: count, 60: total
  mov ecx,-10
  call QWORD PTR [rip+__imp_GetStdHandle]
  mov [rsp+40],rax
  mov DWORD PTR [rsp+60],0
.Lread:
  mov rcx,[rsp+40]
  mov eax,[rsp+60]
  lea rdx,[rsp+rax+48]
  mov r8d,7
  sub r8d,eax
  lea r9,[rsp+56]
  mov QWORD PTR [rsp+32],0
  call QWORD PTR [rip+__imp_ReadFile]
  test eax,eax
  jz .Lclosed
  mov eax,[rsp+56]
  test eax,eax
  jz .Leof
  add [rsp+60],eax
  cmp DWORD PTR [rsp+60],6
  jbe .Lread
  jmp .Lbad
.Lclosed:
  call QWORD PTR [rip+__imp_GetLastError]
  cmp eax,109
  jne .Lbad
.Leof:
  cmp DWORD PTR [rsp+60],6
  jne .Lbad
  mov ecx,[rsp+48]
  movsx edx,WORD PTR [rsp+52]
  call runelle_demo_parts
  mov [rsp+48],rax
  mov ecx,-11
  call QWORD PTR [rip+__imp_GetStdHandle]
  mov rcx,rax
  lea rdx,[rsp+48]
  mov r8d,8
  lea r9,[rsp+56]
  mov QWORD PTR [rsp+32],0
  call QWORD PTR [rip+__imp_WriteFile]
  test eax,eax
  jz .Lbad
  cmp DWORD PTR [rsp+56],8
  jne .Lbad
  xor eax,eax
  jmp .Ldone
.Lbad:
  mov eax,1
.Ldone:
  mov QWORD PTR [rsp+48],0
  add rsp,72
  ret
.seh_endproc
