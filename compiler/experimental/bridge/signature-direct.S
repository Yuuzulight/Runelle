# Fixed Linux x64 signature lookup. No indirect transfers or indexed
# cell memory. Each service call must match its pinned site and cell.
.intel_syntax noprefix
.text
.global _start
.Lprobe:
.incbin "direct.bin"
.org 784,0x90
    jmp .Lbad
.org 792,0x90
    jmp .Lbad
.org 800,0x90
    jmp .Lget
.org 808,0x90
    jmp .Lput
.org 816,0x90
    mov edi,ecx
    jmp .Lexit

# SIG1 input at 0..31. Scratch starts at 40. The trace at 64..383
# holds up to forty signed-index/value pairs, negative for stores.
.macro site offset,cell
    cmp r8d,\offset+5
    jne 9f
    cmp ecx,\cell
    jne .Lbad
.endm
.macro phase n
    cmp r12d,\n
    jne .Lbad
    inc r12d
.endm
.macro caller
    lea rax,[rip+.Lprobe]
    mov r8,[rsp]
    sub r8,rax
    cmp r8,784
    jae .Lbad
.endm
.Lget:
    caller
    site 34,7
    cmp r12d,0
    je .Lsp
    phase 9
.Lsp:
    mov eax,[r15+4]
    jmp .Llog
9:
    site 89,r10d
    phase 0
    mov eax,[r15+8]
    jmp .Llog
9:
    site 129,10
    mov eax,[r15+40]
    jmp .Llog
9:
    cmp r8d,145+5
    je .Lcount
    cmp r8d,444+5
    jne 9f
.Lcount:
    cmp ecx,11
    jne .Lbad
    mov eax,2
    jmp .Llog
9:
    .irp pos,185,273,339,483
    site \pos,10
    mov eax,[r15+40]
    cmp eax,1
    ja .Lbad
    jmp .Llog
9:
    .endr
    site 227,12
    mov eax,[r15+44]
    jmp .Llog
9:
    site 538,13
    mov eax,[r15+48]
    test eax,eax
    jz .Llog
    phase 8
    jmp .Llog
9:
    site 399,65
    phase 5
    mov eax,[r15+52]
    jmp .Llog
9:
    site 744,65
    phase 10
    mov eax,[r15+52]
    jmp .Llog
9:
    mov edi,[r15+40]
    cmp edi,1
    ja .Lbad
    lea eax,[rdi+300]
    site 211,eax
    lea eax,[rdi+262]
    jmp .Llog
9:
    lea eax,[rdi+262]
    cmp eax,[r15+44]
    jne .Lbad
    lea eax,[rdi+1400]
    site 299,eax
    imul eax,edi,11
    add eax,11
    jmp .Llog
9:
    lea eax,[rdi+2500]
    site 365,eax
    cmp r12d,4
    jne .Lbad
    mov eax,[r15+16]
    test edi,edi
    cmovne eax,[r15+20]
    jmp .Llog
9:
    jmp .Lbad
.Lput:
    caller
    site 627,12
    phase 1
    cmp edx,[r15+8]
    jne .Lbad
    mov [r15+44],edx
    jmp .Lstore
9:
    site 563,13
    phase 2
    test edx,edx
    jne .Lbad
    mov [r15+48],edx
    jmp .Lstore
9:
    site 114,10
    test edx,edx
    jne .Lbad
    jmp .Lindex
9:
    site 518,10
    mov eax,[r15+40]
    inc eax
    cmp eax,edx
    jne .Lbad
    cmp edx,2
    ja .Lbad
    jmp .Lindex
9:
    site 312,13
    phase 3
    mov [r15+48],edx
    jmp .Lstore
9:
    site 378,65
    phase 4
    mov [r15+52],edx
    jmp .Lstore
9:
    site 423,83
    phase 6
    cmp edx,4
    ja .Lbad
    mov [r15+56],edx
    jmp .Lstore
9:
    site 457,10
    phase 7
    cmp edx,2
    jne .Lbad
.Lindex:
    mov [r15+40],edx
    jmp .Lstore
9:
    site 770,r10d
    phase 11
    mov eax,[r15+52]
    shr eax,3
    cmp edx,eax
    jne .Lbad
    mov [r15+60],edx
    jmp .Lstore
9:
    jmp .Lbad
.Lstore:
    neg ecx
    mov eax,edx
.Llog:
    cmp r13d,320
    jae .Lbad
    mov [r15+r13+64],ecx
    mov [r15+r13+68],eax
    add r13d,8
    test ecx,ecx
    jns 1f
    xor eax,eax
1:  ret

# Each packed word has 0..4 formals. Each six-bit field is Int
# (zero) or a declared tag. Unused high bits must all be zero.
.Lvalidate:
    mov ecx,eax
    and ecx,7
    cmp ecx,4
    ja .Lbad
    shr eax,3
1:  test ecx,ecx
    jz 2f
    mov edx,eax
    and edx,63
    cmp edx,[r15+12]
    ja .Lbad
    shr eax,6
    dec ecx
    jmp 1b
2:  test eax,eax
    jne .Lbad
    ret
_start:
    sub rsp,384
    mov r15,rsp
    mov rdi,rsp
    xor eax,eax
    mov ecx,48
    rep stosq
    mov DWORD PTR [rsp-80],0x53494731
    xor r9d,r9d
.Linput:
    xor eax,eax
    xor edi,edi
    lea rsi,[r15+r9]
    mov edx,33
    sub edx,r9d
    syscall
    test rax,rax
    js .Lio
    jz .Lheader
    add r9d,eax
    cmp r9d,32
    ja .Lbad
    jmp .Linput
.Lheader:
    cmp r9d,32
    jne .Lbad
    cmp DWORD PTR [r15],0x31474953
    jne .Lbad
    mov r10d,[r15+4]
    dec r10d
    cmp r10d,127
    ja .Lbad
    add r10d,100
    mov eax,[r15+8]
    sub eax,262
    cmp eax,2
    ja .Lbad
    cmp DWORD PTR [r15+12],32
    ja .Lbad
    cmp DWORD PTR [r15+24],3
    jne .Lbad
    cmp DWORD PTR [r15+28],0
    jne .Lbad
    mov eax,[r15+16]
    call .Lvalidate
    mov eax,[r15+20]
    call .Lvalidate
    xor r12d,r12d
    xor r13d,r13d
    call .Lprobe
    cmp rsp,r15
    jne .Lbad
    cmp DWORD PTR [rsp-80],0x53494731
    jne .Lbad
    cmp r14d,512
    jne .Lbad
    cmp r12d,12
    jne .Lbad
    test eax,eax
    jne .Lbad
    mov edx,r13d
    lea rsi,[r15+64]
    mov edi,1
    mov eax,1
    syscall
    cmp rax,rdx
    jne .Lio
    xor edi,edi
    jmp .Lexit
.Lbad:
    mov edi,2
    jmp .Lexit
.Lio:
    mov edi,3
.Lexit:
    mov eax,60
    syscall
    ud2
.section .note.GNU-stack,"",@progbits
