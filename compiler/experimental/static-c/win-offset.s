.intel_syntax noprefix
.text
.p2align 4
.globl runelle_demo_offset
runelle_demo_offset:
  mov edx,[rcx+4]
  imul edx,[rcx+8]
  mov eax,1
  jo .Lfault
  add edx,[rcx]
  jo .Lfault
  shl rdx,32
  mov rax,rdx
.Lfault:
  ret
