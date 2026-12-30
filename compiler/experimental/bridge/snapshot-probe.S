# Linux x64 test only. The harness substitutes two fixed decimal constants.
.intel_syntax noprefix
.text
.global _start
.type _start,@function
_start:
.if TRACE
    sub rsp,160
.else
    sub rsp,32
.endif
    mov r12,rsp
    call .Lentry
    cmp rsp,r12
    jne .Lbroken
    mov [rsp],rax
    mov [rsp+8],rdx
.if TRACE
    movdqa [rsp+32],xmm3
    movdqa [rsp+48],xmm2
    movdqa [rsp+64],xmm1
    movdqa [rsp+80],xmm0
.endif
    call .Lentry
    cmp rsp,r12
    jne .Lbroken
    mov [rsp+16],rax
    mov [rsp+24],rdx
.if TRACE
    movdqa [rsp+96],xmm3
    movdqa [rsp+112],xmm2
    movdqa [rsp+128],xmm1
    movdqa [rsp+144],xmm0
.endif
    mov eax,1
    mov edi,1
    mov rsi,rsp
.if TRACE
    mov edx,160
    syscall
    cmp rax,160
.else
    mov edx,32
    syscall
    cmp rax,32
.endif
    jne .Lbroken
    xor edi,edi
    mov eax,60
    syscall
.Lbroken:
    ud2
.size _start,.-_start

# No arguments. Return two SysV INTEGER words. Only caller-saved registers
# are written. The fixed RIP-relative reference is the sole relocation.
.global snapshot
.type snapshot,@function
snapshot:
.Lentry:
    lea rdi,[rip+.Lframe]
    cmp DWORD PTR [rdi],0x42534e52
    {disp32} jne .Linvalid
    cmp WORD PTR [rdi+4],(1+256*PROFILE)
    {disp32} jne .Linvalid
    movzx eax,WORD PTR [rdi+6]
    test eax,eax
    je .Llength
    cmp eax,3
    {disp32} jne .Linvalid
.Llength:
    mov esi,DWORD PTR [rdi+8]
.if PROFILE == 3
    cmp esi,65538
    {disp32} ja .Linvalid
.elseif PROFILE == 1
    cmp esi,8194
    {disp32} ja .Linvalid
    cmp esi,8193
    jbe .Lzero
    movzx eax,BYTE PTR [rdi+12]
    dec eax
    cmp eax,2
    {disp32} ja .Linvalid
.else
    cmp esi,265
    {disp32} ja .Linvalid
.endif
.Lzero:
    mov ecx,esi
.Lpad:
    cmp BYTE PTR [rdi+rcx+12],0
    {disp32} jne .Linvalid
    inc ecx
.if PROFILE == 3
    cmp ecx,(65552-12)
.elseif PROFILE == 1
    cmp ecx,(8208-12)
.else
    cmp ecx,(288-12)
.endif
    jb .Lpad
    xor ecx,ecx
    xor r8d,r8d
    xor r9d,r9d
    xor r10d,r10d
    xor r11d,r11d
.if TRACE
    pxor xmm0,xmm0
    pxor xmm1,xmm1
    pxor xmm2,xmm2
    pxor xmm3,xmm3
.if TRACE >= 2
    pxor xmm6,xmm6
    pxor xmm7,xmm7
.endif
.if TRACE == 3
    pxor xmm8,xmm8
    pxor xmm9,xmm9
    pxor xmm10,xmm10
    pxor xmm11,xmm11
    pxor xmm12,xmm12
    mov eax,CAPACITY
    movd xmm13,eax
.if OUTLEN == 7
    pxor xmm15,xmm15
.endif
.endif
.endif
.if PROFILE == 1 || PROFILE == 3
# bump consumes first, including the excess byte. Only byte one may
# reset the source count. EOF and failure do not advance the cursor.
.Lbump:
    inc r9d
    cmp ecx,esi
    jae .Lend
    movzx r11d,BYTE PTR [rdi+rcx+12]
    inc ecx
    cmp r8d,8192
    je .Lreject
    inc r8d
    cmp ecx,1
    jne .Lbump
    lea eax,[r11-1]
    cmp eax,2
    ja .Lbump
    mov r10d,r11d
    xor r8d,r8d
    jmp .Lbump
.Lend:
    cmp BYTE PTR [rdi+6],0
    jne .Lerror
    mov r11d,-1
    inc r9d
.else
# byte checks the count first. A failed read preserves the previous
# lookahead, a required EOF stores -1. The trailing read changes neither.
.Lbyte:
    mov eax,DEMAND
    cmp r8d,eax
    je .Ltail
    cmp r8d,264
    je .Lreject
    inc r8d
    inc r9d
    cmp ecx,esi
    jae .Lmissing
    movzx r11d,BYTE PTR [rdi+rcx+12]
    inc ecx
    jmp .Lbyte
.Lmissing:
    cmp BYTE PTR [rdi+6],0
    jne .Lerror
    mov r11d,-1
    jmp .Lreject
.Ltail:
    inc r9d
    cmp ecx,esi
    jae .Lterminal
    inc ecx
    jmp .Lreject
.Lterminal:
    cmp BYTE PTR [rdi+6],0
    jne .Lerror
.endif
    xor eax,eax
    jmp .Lresult
.Lreject:
    mov eax,2
    jmp .Lresult
.Lerror:
    mov eax,3
.Lresult:
.if TRACE == 3
    # Low half is diagnostic state. High half is the committed byte string.
    movd esi,xmm8
    movd edi,xmm12
    movd edx,xmm10
    shl edx,8
    or edx,edi
    shl edx,8
    or edx,esi
    shl edx,8
    movd esi,xmm7
    or edx,esi
    movd xmm3,edx
    movdqa xmm4,xmm6
    punpckldq xmm4,xmm3
    pxor xmm3,xmm3
    test eax,eax
    jne .Ldiscard
    cmp edi,OUTLEN
    jne .Linvalid
    movd esi,xmm8
    cmp esi,OUTLEN
    jne .Linvalid
.if OUTLEN == 7
    movd edi,xmm15
    cmp edi,4
    jne .Linvalid
.endif
    movq rdx,xmm11
    bswap rdx
    shr rdx,(64-8*OUTLEN)
    mov esi,OUTLEN
    shl rsi,(8*OUTLEN)
    or rdx,rsi
    movq xmm3,rdx
.Ldiscard:
.if OUTLEN == 7
    movdqa xmm2,xmm15
.endif
    pxor xmm11,xmm11
    pxor xmm14,xmm14
    punpcklqdq xmm4,xmm3
    movdqa xmm3,xmm4
.elseif TRACE == 2
    # digits has at most three scans. Use the free lane for cells 6,9.
    movdqa xmm3,xmm6
    punpckldq xmm3,xmm7
.endif
.if PROFILE == 3
    shl r11d,16
    or eax,r11d
    sub r9d,r8d
    shl r9d,8
    or eax,r9d
    shl r8,32
    or rax,r8
    mov edx,ecx
    shl rdx,32
    or rdx,r10
.else
    shl r11,32
    or rax,r11
    mov edx,r10d
    shl rdx,16
    or rdx,r9
    shl rdx,16
    or rdx,rcx
    shl rdx,16
    or rdx,r8
.endif
    ret
.Linvalid:
    ud2
.size snapshot,.-snapshot
.section .rodata,"a",@progbits
.Lframe:
    .incbin "frame.bin"
.section .note.GNU-stack,"",@progbits
