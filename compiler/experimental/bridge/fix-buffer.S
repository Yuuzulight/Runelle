.if !RAW
.Lappend:
    sub ecx,4096
    movd eax,xmm12
    cmp eax,6
    jne .Lnext
    cmp ecx,6
    jne .Lpatch
    movd eax,xmm15
    cmp eax,4
    jne .Lfull
    mov eax,6
.Lnext:
    cmp eax,ecx
    jne .Lfull
    cmp eax,7
    jae .Lfull
    movd ecx,xmm13
    cmp eax,ecx
    jae .Lfull
    # E9 then exactly four zero bytes, then only C3.
    test eax,eax
    jne .Lreserved
    cmp edx,233
    jne .Lfull
    jmp .Lpush
.Lreserved:
    cmp eax,5
    jae .Lreturnbyte
    test edx,edx
    jne .Lfull
    jmp .Lpush
.Lreturnbyte:
    cmp edx,195
    jne .Lfull
.Lpush:
    inc eax
    movd xmm12,eax
    psllq xmm11,8
    movd xmm14,edx
    por xmm11,xmm14
    xor eax,eax
    ret
.Lfull:
    mov eax,2
    {disp32} jmp .Labort
.Lpatch:
    # Only the completed reservation at [1,5) targeting pc 6.
    movd eax,xmm8
    cmp eax,6
    jne .Lfull
    movd eax,xmm7
    cmp eax,1
    jne .Lfull
    movd eax,xmm10
    cmp eax,1
    jne .Lfull
    movd eax,xmm6
    cmp eax,1
    jne .Lfull
    movd eax,xmm15
    cmp eax,4
    jae .Lfull
    inc eax
    cmp eax,ecx
    jne .Lfull
    # Only byte 1 may change. Bytes 2..4 must stay zero.
    cmp ecx,1
    jne .Lhigh
    cmp edx,1
    jne .Lfull
    movd xmm14,edx
    psllq xmm14,32
    por xmm11,xmm14
    jmp .Laccepted
.Lhigh:
    test edx,edx
    jne .Lfull
.Laccepted:
    movd xmm15,eax
    xor eax,eax
    ret
.endif
