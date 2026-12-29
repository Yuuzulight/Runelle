.macro fetchout cell,reg
.if RAW
    fetch \cell
.else
    literal \cell
    mov ecx,eax
    movd eax,\reg
    nop
    nop
    nop
.endif
.endm
.macro saveout cell,reg
.if RAW
    store \cell
.else
    mov edx,eax
    pop rax
    mov ecx,eax
    movd \reg,edx
    xor eax,eax
    nop
.endif
.endm
.macro append
.if RAW
    store 0
.else
    mov edx,eax
    pop rax
    mov ecx,eax
    call .Lappend
    nop
    nop
    nop
.endif
.endm
.Lpc:
    fetchout 3,xmm8
    ret
.Lemit:
    literal 4096
    push rax
    invoke .Lpc
    math add
    push rax
    fetchout 4,xmm9
    # The preceding sum is the first argument of put.
    append
    startput 3
    invoke .Lpc
    push rax
    literal 1
    math add
    saveout 3,xmm8
    ret
.Lword:
.irp i,0,1,2,3
    literal (4096+\i)
    push rax
    fetchout 5,xmm10
    math add
    push rax
    getnum 6,xmm6
.if \i
    push rax
    literal (8*\i)
    mov edx,eax
    pop rax
    mov ecx,edx
    shr eax,cl
.endif
.if \i != 3
    push rax
    literal 255
    mov edx,eax
    pop rax
    and eax,edx
.endif
    append
.endr
    ret
.Limm:
    startput 5
    invoke .Lpc
    saveout 5,xmm10
    invoke .Lword
    startput 3
    invoke .Lpc
    push rax
    literal 4
    math add
    saveout 3,xmm8
    ret
# Insert the pinned digits body here.
.Lnumberfn:
    invoke .Ldigits
    startput 4
    literal 184
    saveout 4,xmm9
    invoke .Lemit
    invoke .Limm
    invoke .Lscan
    ret
.Lmain:
    invoke .Lbump
    invoke .Lscan
    invoke .Lnumberfn
    ret
