# No input. The only services are two private cells and a checked trap.
.intel_syntax noprefix
.text
.global _start
.Limage:
.incbin "verified.bin"
.org 290
_start:
    sub rsp,64
    mov r15,rsp
    mov r12,rsp
    xor ebp,ebp
    mov rdi,rsp
    xor eax,eax
    mov ecx,8
    rep stosq
    lea rax,[rip+.Lget]
    mov [r15+16],rax
    lea rax,[rip+.Lput]
    mov [r15+24],rax
    lea rax,[rip+.Ltrap]
    mov [r15+32],rax
    mov eax,[rip+.Limage+2]
    cmp eax,256
    ja .Lbad
    mov [r15+48],eax
    mov DWORD PTR [rsp-104],0x524e5342
    call .Limage
    cmp rsp,r12
    jne .Lbad
    cmp r15,r12
    jne .Lbad
    test rbp,rbp
    jne .Lbad
    cmp r14d,512
    jne .Lbad
    cmp r13d,[r15+48]
    jne .Lbad
    cmp DWORD PTR [r15+52],7
    jne .Lbad
    cmp eax,[r15+44]
    jne .Lbad
    cmp DWORD PTR [rsp-104],0x524e5342
    jne .Lbad
    mov eax,1
    mov edi,1
    lea rsi,[r15+40]
    mov edx,12
    syscall
    cmp rax,12
    jne .Lbad
    xor edi,edi
    jmp .Lexit

# Match the exact return site, saved register pair and stack depth.
.macro service
    cmp r15,r12
    jne .Lbad
    cmp r14d,511
    jne .Lbad
    cmp [rsp+8],r13
    jne .Lbad
    cmp [rsp+16],r14
    jne .Lbad
    lea r8,[rip+.Limage]
    mov r9,[rsp]
    sub r9,r8
    mov r10,r15
    sub r10,rsp
.endm
.macro at site,cell,phase,depth=40
    cmp r9,\site
    jne .Lbad
    cmp ecx,\cell
    jne .Lbad
    cmp DWORD PTR [r15+52],\phase
    jne .Lbad
    cmp r10,\depth
    jne .Lbad
.endm

.Lget:
    service
    cmp r9,88
    jne 1f
    at 88,0,2
    cmp r13d,[r15+48]
    jne .Lbad
    mov DWORD PTR [r15+52],3
    mov eax,[r15+40]
    ret
1:  cmp r9,135
    jne 1f
    at 135,0,3,48
    cmp DWORD PTR [r15+40],0
    je .Lbad
    dec DWORD PTR [r15+48]
    js .Lbad
    cmp r13d,[r15+48]
    jne .Lbad
    mov DWORD PTR [r15+52],4
    mov eax,[r15+40]
    ret
1:  cmp r9,199
    jne 1f
    at 199,2,5,48
    mov DWORD PTR [r15+52],6
    mov eax,[r15+44]
    ret
1:  at 262,2,3
    cmp DWORD PTR [r15+40],0
    jne .Lbad
    mov DWORD PTR [r15+52],7
    mov eax,[r15+44]
    ret

.Lput:
    service
    cmp r13d,[r15+48]
    jne .Lbad
    cmp r9,41
    jne 1f
    at 41,0,0
    cmp edx,255
    ja .Lbad
    mov [r15+40],edx
    mov DWORD PTR [r15+52],1
    xor eax,eax
    ret
1:  cmp r9,69
    jne 1f
    at 69,2,1
    cmp edx,258
    ja .Lbad
    mov [r15+44],edx
    jmp .Lready
1:  cmp r9,174
    jne 1f
    at 174,0,4
    mov eax,[r15+40]
    dec eax
    cmp eax,edx
    jne .Lbad
    cmp edx,255
    ja .Lbad
    mov [r15+40],edx
    mov DWORD PTR [r15+52],5
    xor eax,eax
    ret
1:  at 238,2,6
    mov eax,[r15+44]
    inc eax
    cmp eax,edx
    jne .Lbad
    cmp edx,258
    ja .Lcap
    mov [r15+44],edx
.Lready:
    mov DWORD PTR [r15+52],2
    xor eax,eax
    ret
.Lcap:
    mov edi,2
    jmp .Lcheck
.Ltrap:
    cmp ecx,6
    jne .Lbad
    cmp r14d,511
    jne .Lbad
    cmp r13d,-1
    jne .Lbad
    cmp DWORD PTR [r15+48],0
    jne .Lbad
    cmp DWORD PTR [r15+40],0
    je .Lbad
    cmp DWORD PTR [r15+52],3
    jne .Lbad
    lea rax,[rsp+24]
    cmp rax,r12
    jne .Lbad
    lea rax,[rip+.Limage+114]
    cmp [rsp],rax
    jne .Lbad
    mov edi,6
.Lcheck:
    cmp r15,r12
    jne .Lbad
    cmp DWORD PTR [r12-104],0x524e5342
    jne .Lbad
    test rbp,rbp
    jne .Lbad
    jmp .Lexit
.Lbad:
    mov edi,99
.Lexit:
    mov eax,60
    syscall
    ud2
.section .note.GNU-stack,"",@progbits
