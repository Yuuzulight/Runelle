# Bootstrap digits() with only two additional private cell assignments.
.macro getnum cell,reg
.if RAW
    fetch \cell
.else
    literal \cell
    mov ecx,eax
    movd eax,\reg
    .rept 4
    nop
    .endr
.endif
.endm
.macro putnum cell,reg
.if RAW
    store \cell
.else
    mov edx,eax
    pop rax
    mov ecx,eax
    movd \reg,edx
    xor eax,eax
    nop
    nop
.endif
.endm
.Ldigits:
    startput 9
    testbyte .Ltok,45
    putnum 9,xmm7
    getnum 9,xmm7
    condition .Lnumber
    invoke .Lscan
    {disp32} jmp .Lnumber
.Lnumber:
    testbyte .Ltok,0
    condition .Lmissing
    {disp32} jmp .Linit
.Lmissing:
    invoke .Lbad
.Linit:
    startput 6
    literal 0
    putnum 6,xmm6
.Lmore:
    invoke .Ldigit
    condition .Lsign
    getnum 6,xmm6
    push rax
    literal -214748364
    compare setl
    reject
    getnum 6,xmm6
    push rax
    literal -214748364
    compare sete
    condition .Laccumulate
    literal 55
    push rax
    getnum 9,xmm7
    math add
    push rax
    invoke .Lch
    compare setl
    reject
    {disp32} jmp .Laccumulate
.Laccumulate:
    startput 6
    getnum 6,xmm6
    push rax
    literal 10
    math imul
    push rax
    invoke .Lch
    push rax
    literal 48
    math sub
    math sub
    putnum 6,xmm6
    invoke .Lbump
    {disp32} jmp .Lmore
.Lsign:
    getnum 9,xmm7
    condition .Lpositive
    {disp32} jmp .Lfinishnum
.Lpositive:
    startput 6
    literal 0
    push rax
    getnum 6,xmm6
    math sub
    putnum 6,xmm6
.Lfinishnum:
    done
.Lmain:
    invoke .Lbump
    invoke .Lscan
    invoke .Ldigits
    invoke .Lscan
    ret
