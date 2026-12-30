# The linker maps the single verified snapshot read-only at 0x402000.
# No stdin or caller-provided addresses. Slot 8 (write) is never installed.
.intel_syntax noprefix
.section .rodata
.incbin "snapshot.bin"
.text
.global _start
.Limage:
.incbin "verified.bin"
.org 303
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
    cmp eax,1
    ja .Lbad
    mov [r15+44],eax
    cmp r14d,512
    jne .Lbad
    cmp r13d,[r15+52]
    jne .Lbad
    cmp DWORD PTR [r15+56],6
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

# Words +40 to +60 are ch, predicate, cursor, budget, phase and pending byte.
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
    at 259,40,512
    cmp DWORD PTR [r15+56],0
    jne .Lbad
    cmp r13d,[r15+52]
    jne .Lbad
    mov eax,[r15+48]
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
    mov [r15+60],eax
    mov DWORD PTR [r15+56],1
    ret
.Lput:
    service
    cmp r13d,[r15+52]
    jne .Lbad
    test ecx,ecx
    jne .Lbad
    at 276,32,512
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
    cmp dl,[rbp+rax+8]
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
# Four ch calls in source order. The number of saved operands
# distinguishes the right child of each add from its left child.
.macro observe phase,pc,pending
    cmp DWORD PTR [r15+56],\phase
    jne 1f
    at 32,(48+\pending),510
    lea rax,[r8+\pc]
    cmp [rsp+24],rax
    jne .Lbad
    lea rax,[r8+299]
    cmp [rsp+32+\pending],rax
    jne .Lbad
    inc DWORD PTR [r15+56]
    mov eax,[r15+40]
    ret
1:
.endm
.Lget:
    service
    cmp r13d,[r15+52]
    jne .Lbad
    test ecx,ecx
    jne .Lbad
    observe 2,56,0
    observe 3,96,8
    observe 4,152,8
    observe 5,192,16
.Ltrap:
    # These four indicators are mutually exclusive. Neither checked
    # addition nor the two-deep calls can exhaust their bounds.
    jmp .Lbad
.Lio:
    cmp DWORD PTR [r15+48],0
    jne .Lbad
    cmp DWORD PTR [r15+40],0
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
