# Closed Linux bootstrap witness. R15+32 is the only non-null service.
.intel_syntax noprefix
.text
.global _start
_start:
    sub rsp,64
    mov r15,rsp
    mov rdi,rsp
    xor eax,eax
    mov ecx,8
    rep stosq
    lea rax,[rip+.Ltrap]
    mov [r15+32],rax
    xor ebp,ebp
    mov r12,rsp
    # Touch the bounded stack pages. The largest trap reaches -12312.
    mov DWORD PTR [rsp-4096],0
    mov DWORD PTR [rsp-8192],0
    mov DWORD PTR [rsp-12320],0x524e5342
    call .Limage
    cmp rsp,r12
    jne .Lbad
    cmp r15,r12
    jne .Lbad
    test rbp,rbp
    jne .Lbad
    cmp r14d,512
    jne .Lbad
    cmp DWORD PTR [r12-12320],0x524e5342
    jne .Lbad
    cmp DWORD PTR [rip+.Lexpected],0
    jne .Lbad
    # With no intervening calls the deepest frame still holds parent RBP.
    mov edx,DWORD PTR [rip+.Lexpected+8]
    mov rsi,r12
    sub rsi,rdx
    lea rdx,[rsi+24]
    cmp [rsi],rdx
    jne .Lbad
    mov [rsp],eax
    mov rsi,rsp
    mov edi,1
    mov eax,1
    mov edx,4
    syscall
    cmp rax,4
    jne .Lbad
    xor edi,edi
    jmp .Lexit
.Ltrap:
    cmp ecx,DWORD PTR [rip+.Lexpected]
    jne .Lbad
    cmp r14d,DWORD PTR [rip+.Lexpected+4]
    jne .Lbad
    cmp r15,r12
    jne .Lbad
    cmp DWORD PTR [r12-12320],0x524e5342
    jne .Lbad
    mov eax,DWORD PTR [rip+.Lexpected+8]
    add rax,rbp
    cmp rax,r12
    jne .Lbad
    lea rax,[rsp+8]
    cmp ecx,3
    je .Lcheck
    cmp ecx,5
    jne .Lbad
    add rax,8
.Lcheck:
    cmp rbp,rax
    jne .Lbad
    mov eax,DWORD PTR [rip+.Lexpected+12]
    lea rdx,[rip+.Limage]
    add rax,rdx
    cmp [rsp],rax
    jne .Lbad
    mov edi,ecx
    jmp .Lexit
.Lbad:
    mov edi,99
.Lexit:
    mov eax,60
    syscall
    ud2
.org 368,0x90
.Lexpected:
    .long status,remaining,frame,site
.Limage:
    .incbin "verified.bin"
.section .note.GNU-stack,"",@progbits
