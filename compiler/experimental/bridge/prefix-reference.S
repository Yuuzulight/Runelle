# The pinned compiler main's optional numeric prefix, after dispatch.
.macro requiretrue
    condition 4f
    {disp32} jmp 5f
4:  invoke .Lbad
5:
.endm
.Lmain:
    invoke .Lbump
    invoke .Lspace
    requiretrue
    invoke .Lscan
    testbyte .Ltok,0
    requiretrue
    invoke .Ldigits
    invoke .Lspace
    requiretrue
    startput 4
    literal 65
    saveout 4,xmm9
    invoke .Lemit
    startput 4
    literal 189
    saveout 4,xmm9
    invoke .Lemit
    invoke .Limm
    invoke .Lscan
    done
