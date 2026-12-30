# The linker maps the single verified snapshot read-only at 0x402000.
# No stdin or caller-provided addresses. Slot 8 (write) is never installed.
.intel_syntax noprefix
.section .rodata
.incbin "snapshot.bin"
.text
.global _start
.Limage:
.incbin "verified.bin"
.org 236
_start:
    sub rsp,64
    mov r15,rsp
    mov r12,rsp
    mov rdi,rsp
    xor eax,eax
    mov ecx,8
    rep stosq
    mov ebp,0x402000
    mov ecx,[rbp]
    cmp ecx,256
    ja .Lbad
    cmp DWORD PTR [rbp+4],1
    ja .Lbad
    mov eax,[rbp+8]
    cmp eax,65537
    ja .Lbad
    mov [r15+44],eax
1:  cmp ecx,256
    je 2f
    cmp BYTE PTR [rbp+rcx+12],0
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
    mov eax,[rip+.Limage+2]
    cmp eax,256
    ja .Lbad
    mov [r15+52],eax
    mov DWORD PTR [rsp-104],0x524e5342
    call .Limage
    cmp rsp,r12
    jne .Lbad
    cmp r15,r12
    jne .Lbad
    test eax,eax
    jne .Lbad
    cmp r14d,512
    jne .Lbad
    cmp r13d,[r15+52]
    jne .Lbad
    cmp DWORD PTR [r15+56],5
    jne .Lbad
    mov eax,[rbp+8]
    inc eax
    cmp eax,65537
    ja .Lbad
    cmp eax,[r15+44]
    jne .Lbad
    cmp DWORD PTR [rsp-104],0x524e5342
    jne .Lbad
    mov eax,1
    mov edi,1
    lea rsi,[r15+40]
    mov edx,16
    syscall
    cmp rax,16
    jne .Lbad
    xor edi,edi
    jmp .Lexit

# Words +40 to +60 are ch, count, cursor, budget, phase and pending byte.
.macro service
    cmp r15,r12
    jne .Lbad
    cmp rbp,0x402000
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
.macro at site,depth,level
    cmp r9,\site
    jne .Lbad
    cmp r10,\depth
    jne .Lbad
    cmp r14d,\level
    jne .Lbad
.endm
.Lread:
    service
    at 51,48,511
    cmp DWORD PTR [r15+56],0
    jne .Lbad
    lea rax,[r8+232]
    cmp [rsp+32],rax
    jne .Lbad
    cmp r13d,[r15+52]
    jne .Lbad
    mov eax,[r15+48]
    cmp eax,[rbp]
    ja .Lbad
    je .Lterminal
    movzx eax,BYTE PTR [rbp+rax+12]
    inc DWORD PTR [r15+48]
    jmp .Lpending
.Lterminal:
    cmp DWORD PTR [rbp+4],0
    jne .Lio
    mov eax,-1
.Lpending:
    mov [r15+60],eax
    mov DWORD PTR [r15+56],1
    ret
.Lput:
    service
    cmp r13d,[r15+52]
    jne .Lbad
    test ecx,ecx
    jne .Lcount
    at 68,40,511
    cmp DWORD PTR [r15+56],1
    jne .Lbad
    cmp edx,[r15+60]
    jne .Lbad
    lea eax,[rdx+1]
    cmp eax,256
    ja .Lbad
    # The fixed frame supplies the unread suffix at this checkpoint.
    xor eax,eax
    cmp eax,[rbp]
    jae 1f
    cmp edx,255
    ja .Lbad
    cmp dl,[rbp+rax+12]
    jne .Lbad
    inc eax
    cmp eax,[r15+48]
    jne .Lbad
    jmp 2f
1:  cmp edx,-1
    jne .Lbad
    mov eax,[r15+48]
    cmp eax,[rbp]
    jne .Lbad
2:  mov [r15+40],edx
    mov DWORD PTR [r15+56],2
    xor eax,eax
    ret
.Lcount:
    at 132,40,511
    cmp ecx,2
    jne .Lbad
    cmp DWORD PTR [r15+56],3
    jne .Lbad
    mov eax,[r15+44]
    inc eax
    cmp eax,edx
    jne .Lbad
    cmp edx,65538
    ja .Lbad
    mov [r15+44],edx
    mov DWORD PTR [r15+56],4
    xor eax,eax
    ret
.Lget:
    service
    cmp r13d,[r15+52]
    jne .Lbad
    cmp ecx,2
    jne .Lbad
    mov eax,[r15+44]
    cmp r9,93
    jne 1f
    at 93,48,511
    cmp DWORD PTR [r15+56],2
    jne .Lbad
    cmp eax,[rbp+8]
    jne .Lbad
    mov DWORD PTR [r15+56],3
    ret
1:  at 157,48,511
    cmp DWORD PTR [r15+56],4
    jne .Lbad
    mov DWORD PTR [r15+56],5
    ret
.Ltrap:
    service
    at 32,48,510
    lea rax,[r8+199]
    cmp [rsp+24],rax
    jne .Lbad
    cmp ecx,2
    jne .Lbad
    cmp DWORD PTR [r15+44],65538
    jne .Lbad
    cmp DWORD PTR [r15+56],5
    jne .Lbad
    mov edi,2
    jmp .Lcheck
.Lio:
    cmp DWORD PTR [r15+48],0
    jne .Lbad
    mov eax,[rbp+8]
    cmp eax,[r15+44]
    jne .Lbad
    mov edi,3
.Lcheck:
    cmp r13d,[r15+52]
    jne .Lbad
    cmp r15,r12
    jne .Lbad
    cmp DWORD PTR [r12-104],0x524e5342
    jne .Lbad
    jmp .Lexit
.Lbad:
    mov edi,99
.Lexit:
    mov eax,60
    syscall
    ud2
.section .note.GNU-stack,"",@progbits
