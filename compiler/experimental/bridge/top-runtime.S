# Private Linux x64 fixture. No stdin, arguments, or host service table.
# Only the status trap at +32 is defined. All other slots are null.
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
    mov DWORD PTR [rsp-80],0x524e5342
    call .Limage
    cmp rsp,r12
    jne .Lbad
    cmp r15,r12
    jne .Lbad
    test rbp,rbp
    jne .Lbad
    cmp r14d,512
    jne .Lbad
    cmp DWORD PTR [r12-80],0x524e5342
    jne .Lbad
    cmp WORD PTR [rip+.Lexpected],0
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
    cmp ecx,3
    jne .Lbad
    cmp r14d,511
    jne .Lbad
    cmp r15,r12
    jne .Lbad
    lea rax,[r12-32]
    cmp rbp,rax
    jne .Lbad
    cmp DWORD PTR [r12-80],0x524e5342
    jne .Lbad
    movzx eax,BYTE PTR [rip+.Lexpected]
    add rax,rsp
    cmp rax,r12
    jne .Lbad
    movzx eax,BYTE PTR [rip+.Lexpected+1]
    lea rdx,[rip+.Limage]
    add rax,rdx
    cmp [rsp],rax
    jne .Lbad
    mov edi,3
    jmp .Lexit
.Lbad:
    mov edi,99
.Lexit:
    mov eax,60
    syscall
    ud2
.org 254,0x90
.Lexpected:
    .byte depth,site
.Limage:
    .incbin "verified.bin"
.section .note.GNU-stack,"",@progbits
