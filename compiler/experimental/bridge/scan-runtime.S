# Private Linux x64 scanner harness. The ELF gate checks the fixed image,
# every call target and the separate read-only snapshot before execution.
.intel_syntax noprefix
.section .rodata
.incbin "snapshot.bin"
.text
.global _start
.Limage:
.incbin "verified.bin"
.org 2318
_start:
    sub rsp,128
    mov r15,rsp
    mov r12,rsp
    mov rdi,rsp
    xor eax,eax
    mov ecx,16
    rep stosq
    mov ebp,0x402000
    mov ecx,[rbp]
    cmp ecx,256
    ja .Lbad
    cmp DWORD PTR [rbp+4],1
    ja .Lbad
1:  cmp ecx,256
    je 2f
    cmp BYTE PTR [rbp+rcx+8],0
    jne .Lbad
    inc ecx
    jmp 1b
2:  lea rax,[rip+.Lread]
    mov [r15],rax
    lea rax,[rip+.Lget]
    mov [r15+16],rax
    lea rax,[rip+.Lput]
    mov [r15+24],rax
    lea rax,[rip+.Ltrap]
    mov [r15+32],rax
    mov DWORD PTR [rsp-112],0x524e5342
    call .Limage
    cmp rsp,r12
    jne .Lbad
    cmp r15,r12
    jne .Lbad
    cmp r14d,512
    jne .Lbad
    cmp r13d,[rip+.Limage+2]
    ja .Lbad
    cmp eax,[r15+56]
    jne .Lbad
    cmp DWORD PTR [r15+60],0
    je .Lbad
    cmp DWORD PTR [r15+104],0
    jne .Lbad
    cmp DWORD PTR [rsp-112],0x524e5342
    jne .Lbad
    mov [r15+52],r13d
    mov eax,1
    mov edi,1
    lea rsi,[r15+40]
    mov edx,64
    syscall
    cmp rax,64
    jne .Lbad
    xor edi,edi
    jmp .Lexit

# Depth accounts for main, up to four checked calls, two pending
# operands and the three words of the private service convention.
.macro service
    cmp r15,r12
    jne .Lbad
    cmp rbp,0x402000
    jne .Lbad
    cmp [rsp+8],r13
    jne .Lbad
    cmp [rsp+16],r14
    jne .Lbad
    cmp r13d,[rip+.Limage+2]
    ja .Lbad
    mov eax,512
    sub eax,r14d
    cmp eax,4
    ja .Lbad
    lea rax,[rsp+rax*8+32]
    mov r10,r12
    sub r10,rax
    cmp r10,16
    ja .Lbad
    lea r8,[rip+.Limage]
    mov r9,[rsp]
    sub r9,r8
.endm

# +40 lookahead, +44 completed reads, +48 cursor, +52 fuel,
# +56 token, +60 store count, +64..103 store trace, +104 read phase.
.Lread:
    service
    cmp r9,91
    jne .Lbad
    cmp r10,8
    jne .Lbad
    cmp QWORD PTR [rsp+24],0
    jne .Lbad
    cmp DWORD PTR [r15+104],0
    jne .Lbad
    mov eax,[r15+48]
    cmp eax,[r15+44]
    jne .Lbad
    cmp eax,[rbp]
    ja .Lbad
    je .Lterminal
    movzx eax,BYTE PTR [rbp+rax+8]
    inc DWORD PTR [r15+48]
    jmp .Lpending
.Lterminal:
    cmp DWORD PTR [rbp+4],0
    jne .Lio
    mov eax,-1
.Lpending:
    mov [r15+108],eax
    mov DWORD PTR [r15+104],1
    ret
.Lget:
    service
    cmp r9,52
    je .Lch
    cmp r9,72
    je .Ltok
    cmp ecx,2
    jne .Lbad
    cmp r9,133
    jne 1f
    cmp DWORD PTR [r15+104],2
    jne .Lbad
    mov DWORD PTR [r15+104],3
    jmp 2f
1:  cmp r9,197
    jne .Lbad
    cmp DWORD PTR [r15+104],4
    jne .Lbad
    mov DWORD PTR [r15+104],0
2:  mov eax,[r15+44]
    ret
.Lch:
    test ecx,ecx
    jne .Lbad
    cmp DWORD PTR [r15+104],0
    jne .Lbad
    mov eax,[r15+40]
    ret
.Ltok:
    cmp ecx,1
    jne .Lbad
    cmp DWORD PTR [r15+60],0
    je .Lbad
    mov eax,[r15+56]
    ret
.Lput:
    service
    test r10,r10
    jne .Lbad
    cmp r9,108
    je .Llook
    cmp r9,172
    je .Lcount
    cmp ecx,1
    jne .Lbad
    cmp DWORD PTR [r15+104],0
    jne .Lbad
    mov eax,[r15+60]
    cmp eax,10
    jae .Lbad
    mov [r15+64+rax*4],edx
    inc DWORD PTR [r15+60]
    mov [r15+56],edx
    xor eax,eax
    ret
.Llook:
    test ecx,ecx
    jne .Lbad
    cmp DWORD PTR [r15+104],1
    jne .Lbad
    cmp edx,[r15+108]
    jne .Lbad
    mov [r15+40],edx
    mov DWORD PTR [r15+104],2
    xor eax,eax
    ret
.Lcount:
    cmp ecx,2
    jne .Lbad
    cmp DWORD PTR [r15+104],3
    jne .Lbad
    mov eax,[r15+44]
    inc eax
    cmp eax,257
    ja .Lbad
    cmp edx,eax
    jne .Lbad
    mov [r15+44],edx
    mov DWORD PTR [r15+104],4
    xor eax,eax
    ret
.Ltrap:
    cmp ecx,2
    jne .Ltick
    service
    cmp r9,32
    jne .Lbad
    mov edi,2
    jmp .Lfault
.Ltick:
    cmp ecx,6
    jne .Lbad
    cmp r13d,-1
    jne .Lbad
    lea rax,[rip+.Limage]
    mov rdx,[rsp]
    sub rdx,rax
    cmp rdx,675
    jne 1f
    cmp r14d,510
    jne .Lbad
    lea rax,[rsp+32]
    jmp 2f
1:  cmp rdx,1346
    jne .Lbad
    cmp r14d,511
    jne .Lbad
    lea rax,[rsp+24]
2:  cmp rax,r12
    jne .Lbad
    mov edi,6
    jmp .Lfault
.Lio:
    mov edi,3
.Lfault:
    cmp r15,r12
    jne .Lbad
    cmp DWORD PTR [r12-112],0x524e5342
    jne .Lbad
    jmp .Lexit
.Lbad:
    mov edi,99
.Lexit:
    mov eax,60
    syscall
    ud2
.section .note.GNU-stack,"",@progbits
