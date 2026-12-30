# Fixed Linux x64 signature lookup. No indirect transfers or indexed
# cell memory. Each service call must match its pinned site and cell.
.intel_syntax noprefix
.text
.global _start
.ifdef PUSHES
.set endcode,1107
.set delta,211
.set allocation,512
.set trace,96
.set version,0x32474953
.else
.set endcode,784
.set delta,0
.set allocation,384
.set trace,64
.set version,0x31474953
.endif
.Lprobe:
.incbin "direct.bin"
.org endcode+0,0x90
    jmp .Lbad
.org endcode+8,0x90
    jmp .Lbad
.org endcode+16,0x90
    jmp .Lget
.org endcode+24,0x90
    jmp .Lput
.org endcode+32,0x90
.ifdef PUSHES
    # bad() must be reached via the pinned abort site. Distinguish
    # lookup failure and either capacity failure from adapter errors.
    cmp ecx,2
    jne .Lbad
    cmp r12d,3
    je 1f
    cmp DWORD PTR [r15+64],128
    jne .Lbad
    cmp r12d,15
    je 1f
    cmp r12d,23
    jne .Lbad
1:
.endif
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
    cmp r8,endcode
    jae .Lbad
.endm
.Lget:
    caller
    site 34,7
    cmp r12d,0
    je .Lsp
.ifdef PUSHES
    .irp stage,14,15,18,22,23,26
    cmp r12d,\stage
    je .LpushDepth
    .endr
.endif
    phase 9
.Lsp:
    mov eax,[r15+4]
    jmp .Llog
9:
.ifdef PUSHES
    site 1002,13
    phase 12
    mov eax,[r15+48]
    jmp .Llog
9:
    site 1058,83
    phase 20
    mov eax,[r15+56]
    jmp .Llog
9:
    site 720,8
    cmp r12d,16
    je 1f
    cmp r12d,24
    jne .Lbad
1:  inc r12d
    mov eax,[r15+68]
    jmp .Llog
.LpushDepth:
    inc r12d
    mov eax,[r15+64]
    jmp .Llog
9:
.endif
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
    site 744+delta,65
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
.ifdef PUSHES
    movzx esi,BYTE PTR [r15+28]
    movzx edx,BYTE PTR [r15+29]
    test edi,edi
    cmovne esi,edx
    shl esi,24
    or eax,esi
.endif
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
    site 627+delta,12
    phase 1
    cmp edx,[r15+8]
    jne .Lbad
    mov [r15+44],edx
    jmp .Lstore
9:
.ifdef PUSHES
    site 1015,8
    phase 13
    cmp edx,[r15+48]
    jne .Lbad
    jmp .Lstage
9:
    site 1071,8
    phase 21
    cmp edx,[r15+56]
    jne .Lbad
.Lstage:
    mov [r15+68],edx
    jmp .Lstore
9:
    mov eax,[r15+64]
    add eax,100
    site 733,eax
    cmp ecx,227
    ja .Lbad
    cmp edx,[r15+68]
    jne .Lbad
    cmp r12d,17
    jne 1f
    mov [r15+72],edx
    jmp 2f
1:  cmp r12d,25
    jne .Lbad
    mov [r15+76],edx
2:  inc r12d
    jmp .Lstore
9:
    site 796,7
    cmp r12d,19
    je 1f
    cmp r12d,27
    jne .Lbad
1:  inc r12d
    mov eax,[r15+64]
    inc eax
    cmp edx,eax
    jne .Lbad
    cmp edx,128
    ja .Lbad
    mov [r15+64],edx
    jmp .Lstore
9:
.endif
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
    site 770+delta,r10d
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
    cmp r13d,allocation-trace
    jae .Lbad
    mov [r15+r13+trace],ecx
    mov [r15+r13+trace+4],eax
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
    sub rsp,allocation
    mov r15,rsp
    mov rdi,rsp
    xor eax,eax
    mov ecx,allocation/8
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
    cmp DWORD PTR [r15],version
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
.ifdef PUSHES
    # Two declared result tags only. The low 24 descriptor bits
    # remain fixed opaque fixture PCs, never jump destinations.
    cmp WORD PTR [r15+30],0
    jne .Lbad
    .irp offset,28,29
    movzx eax,BYTE PTR [r15+\offset]
    cmp eax,[r15+12]
    ja .Lbad
    .endr
    mov eax,[r15+4]
    mov [r15+64],eax
.else
    cmp DWORD PTR [r15+28],0
    jne .Lbad
.endif
    mov eax,[r15+16]
    call .Lvalidate
    mov eax,[r15+20]
    call .Lvalidate
    xor r12d,r12d
    xor r13d,r13d
.ifdef PUSHES
    mov r9d,1024
.endif
    call .Lprobe
    cmp rsp,r15
    jne .Lbad
    cmp DWORD PTR [rsp-80],0x53494731
    jne .Lbad
    cmp r14d,512
    jne .Lbad
.ifdef PUSHES
    cmp r12d,28
    jne .Lbad
    mov edx,[r15+4]
    add edx,2
    cmp edx,[r15+64]
    jne .Lbad
    mov edx,[r15+48]
    cmp edx,[r15+72]
    jne .Lbad
    mov edx,[r15+56]
    cmp edx,[r15+76]
    jne .Lbad
.else
    cmp r12d,12
    jne .Lbad
.endif
    test eax,eax
    jne .Lbad
    mov edx,r13d
    lea rsi,[r15+trace]
    mov edi,1
    mov eax,1
    syscall
    cmp rax,rdx
    jne .Lio
    xor edi,edi
    jmp .Lexit
.Lbad:
.ifdef PUSHES
    cmp r9d,1024
    jne 1f
    mov edi,99
    jmp .Lexit
1:
.endif
    mov edi,2
    jmp .Lexit
.Lio:
    mov edi,3
.Lexit:
    mov eax,60
    syscall
    ud2
.section .note.GNU-stack,"",@progbits
