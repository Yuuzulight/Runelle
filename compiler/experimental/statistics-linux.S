.intel_syntax noprefix
.text
.globl _start
.type _start,@function
_start:
  # Linux entry RSP is 16-byte aligned. Reserve the 264-byte SysV
  # by-value argument and a sentinel. The only input is the CLI frame.
  sub rsp,272
  mov QWORD PTR [rsp+264],-9
  mov rsi,rsp
  mov edx,264
read_frame:
  xor eax,eax
  xor edi,edi
  syscall
  test rax,rax
  jle refuse
  add rsi,rax
  sub edx,eax
  jne read_frame
  cmp DWORD PTR [rsp],1
  jne refuse
  mov eax,[rsp+4]
  cmp eax,256
  ja refuse
padding:
  cmp eax,256
  je ready
  cmp BYTE PTR [rsp+rax+8],0
  jne refuse
  inc eax
  jmp padding
ready:
  mov edi,10000
  call probe
  cmp QWORD PTR [rsp+264],-9
  jne refuse
  mov [rip+record],rax
  mov [rip+record+8],rdx
  mov eax,1
  mov edi,1
  lea rsi,[rip+record]
  mov edx,80
  syscall
  cmp rax,80
  jne refuse
  xor edi,edi
  jmp finish
refuse:
  mov edi,1
finish:
  mov eax,60
  syscall
  ud2
.size _start,.-_start
.bss
.balign 16
record:
  .zero 16
.globl text_copy
text_copy:
  .zero 64
.section .note.GNU-stack,"",@progbits
