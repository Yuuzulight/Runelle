# Successful scan returns record a register-only trace. No state is
# recorded for a scan that exits via the common fault path.
.if RAW
    done
.else
    {disp32} jmp .Ltrace
    nop
.endif
.Lfield:
    invoke .Lscan
    testbyte .Ltok,58
    condition .Lcolon
    invoke .Lscan
    {disp32} jmp .Lint
.Lcolon:
    invoke .Lbad
.Lint:
    testbyte .Ltok,255
    condition .Lwrong
    invoke .Lscan
    {disp32} jmp .Lreturn
.Lwrong:
    invoke .Lbad
.Lreturn:
    done
.Lmain:
    invoke .Lbump
    invoke .Lscan
    invoke .Ltok
    push rax
    literal 257
    compare setl
    reject
    invoke .Lfield
    done
# The common abort and read tail precedes the trace.
.if !RAW
.Ltrace:
    movdqa xmm3,xmm2
    movdqa xmm2,xmm1
    movdqa xmm1,xmm0
    movd xmm0,r10d
    movd xmm4,r11d
    punpckldq xmm0,xmm4
    movd xmm4,r8d
    movd xmm5,r13d
    punpckldq xmm4,xmm5
    punpcklqdq xmm0,xmm4
    xor eax,eax
    ret
.endif
