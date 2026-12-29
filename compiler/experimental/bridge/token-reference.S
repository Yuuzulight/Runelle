# Independent oracle for compiler.runelle 1-55 plus one bump and scan.
# Uses the common reader-reference.S macros and abort/read tail.
.macro literal value
    mov eax,\value
.endm
.macro startput index
    literal \index
    push rax
.endm
.macro math op
    mov edx,eax
    pop rax
    \op eax,edx
    jno 2f
    trap 3
2:
.endm
.macro testbyte fn,value
    invoke \fn
    push rax
    literal \value
    compare sete
.endm
.macro condition other
    test eax,eax
    {disp32} je \other
.endm
.macro range lo,hi
    literal \lo
    push rax
    invoke .Lch
    compare setl
    push rax
    invoke .Lch
    push rax
    literal \hi
    compare setl
    mov edx,eax
    pop rax
    and eax,edx
.endm
.macro reject
    condition 2f
    invoke .Lbad
    {disp32} jmp 2f
2:
.endm
.macro expect value
    testbyte .Lch,\value
    condition 2f
    invoke .Lbump
    {disp32} jmp 3f
2:  invoke .Lbad
3:
.endm
.macro token value
    startput 1
    literal \value
    store 1
.endm
.macro done
    literal 0
    ret
.endm
    mov r14d,512
    {disp32} jmp .Lmain
.Lbad:
    literal 2
    mov ecx,eax
    service 32
    ret
.Lch:
    fetch 0
    ret
.Ltok:
    fetch 1
    ret
.Lbump:
    startput 0
    service 0
    store 0
    startput 2
    fetch 2
    push rax
    literal 1
    math add
    store 2
    literal 65537
    push rax
    fetch 2
    compare setl
    reject
    done
.Lalpha:
    range 96,123
    ret
.Ldigit:
    range 47,58
    ret
.Lspace:
    testbyte .Lch,32
    push rax
    testbyte .Lch,9
    math add
    push rax
    testbyte .Lch,13
    push rax
    testbyte .Lch,10
    math add
    math add
    ret
.Lsuffix:
    invoke .Lalpha
    condition .Lfinish
    testbyte .Ltok,240588353
    condition .Lnormal
    expect 116
    expect 101
    invoke .Lalpha
    reject
    token -258
    {disp32} jmp .Lback
.Lnormal:
    literal 33554431
    push rax
    invoke .Ltok
    compare setl
    reject
    startput 1
    invoke .Ltok
    push rax
    literal 32
    math imul
    push rax
    invoke .Lch
    push rax
    literal 96
    math sub
    math add
    store 1
    invoke .Lbump
.Lback:
    {disp32} jmp .Lsuffix
.Lfinish:
    startput 1
    invoke .Ltok
    push rax
    literal 256
    math add
    store 1
    ret
.Lscan:
    invoke .Lspace
    condition .Lstart
    invoke .Lbump
    {disp32} jmp .Lscan
.Lstart:
    invoke .Lalpha
    condition .Lother
    token 0
    invoke .Lsuffix
    {disp32} jmp .Ldone
.Lother:
    invoke .Ldigit
    condition .Lletter
    token 0
    {disp32} jmp .Ldone
.Lletter:
    range 64,91
    condition .Lsymbol
    startput 1
    invoke .Lch
    push rax
    literal 64
    math sub
    store 1
    invoke .Lbump
    invoke .Lsuffix
    testbyte .Ltok,9940
    condition .Ltype
    token 255
    {disp32} jmp .Lendtype
.Ltype:
    invoke .Ltok
    push rax
    literal 257
    compare setl
    reject
    startput 1
    literal 0
    push rax
    invoke .Ltok
    math sub
    store 1
.Lendtype:
    {disp32} jmp .Ldone
.Lsymbol:
    testbyte .Lch,-1
    condition .Lprint
    token -1
    {disp32} jmp .Ldone
.Lprint:
    invoke .Lch
    push rax
    literal 33
    compare setl
    reject
    literal 126
    push rax
    invoke .Lch
    compare setl
    reject
    startput 1
    invoke .Lch
    store 1
    invoke .Lbump
.Ldone:
    done
.Lmain:
    invoke .Lbump
    invoke .Lscan
    done
