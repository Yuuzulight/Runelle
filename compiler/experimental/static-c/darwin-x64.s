.intel_syntax noprefix
.text
.p2align 4
.globl _runelle_demo_offset
_runelle_demo_offset:
  push rbp
  mov rbp,rsp
  mov rcx,rdi
  shr rcx,32
  imul ecx,esi
  mov eax,1
  jo Ldone
  add edi,ecx
  jo Ldone
  shl rdi,32
  mov rax,rdi
Ldone:
  pop rbp
  ret
