# Fixed skipped and destination instructions both reuse line 516.
.macro emitbyte value
    startput 4
    literal \value
    saveout 4,xmm9
    invoke .Lemit
.endm
.Lmain:
    invoke .Lbump
    invoke .Lscan
    emitbyte 233
    startput 19
    invoke .Lpc
    putnum 19,xmm7
    startput 6
    literal 0
    putnum 6,xmm6
    invoke .Limm
    emitbyte 195
    testbyte .Ltok,609900366
    condition .Lwrong
    invoke .Lscan
    startput 5
    getnum 19,xmm7
    saveout 5,xmm10
    startput 6
    invoke .Lpc
    push rax
    getnum 19,xmm7
    push rax
    literal 4
    math add
    math sub
    putnum 6,xmm6
    invoke .Lword
    emitbyte 195
    {disp32} jmp .Lcheck
.Lwrong:
    invoke .Lbad
.Lcheck:
    testbyte .Ltok,-1
    condition .Lextra
    {disp32} jmp .Lend
.Lextra:
    invoke .Lbad
.Lend:
    done
