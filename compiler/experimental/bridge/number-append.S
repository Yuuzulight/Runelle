.if !RAW
.Lappend:
    # ECX is a checked logical cell index, never an address.
    sub ecx,4096
    movd eax,xmm12
    cmp eax,ecx
    jne .Lfull
    cmp eax,5
    jae .Lfull
    movd ecx,xmm13
    cmp eax,ecx
    jae .Lfull
    cmp edx,255
    ja .Lfull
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
.endif
