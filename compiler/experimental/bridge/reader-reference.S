# Independent assembly oracle for the fixed Runelle helper slice only.
# RAW uses the original bootstrap service ABI. Neither variant is executed.
.intel_syntax noprefix
.text
.macro trap status
.if RAW
    mov ecx,\status
    call [r15+32]
.else
    push \status
    pop rax
    nop
    {disp32} jmp .Labort
.endif
.endm
.macro invoke target
    dec r14d
    jns 1f
    trap 5
1:  call \target
    inc r14d
.endm
.macro service slot,cell=0
.if RAW
    push r14
    # force the disp8 form even for read at offset zero
    .byte 0x41,0xff,0x57,\slot
    pop r14
.else
.if \slot == 0
    call .Lread
    .rept 3
    nop
    .endr
.elseif \slot == 16
.if \cell == 0
    mov eax,r11d
.elseif (\cell == 1) && TOKEN
    mov eax,r10d
.else
    mov eax,r8d
.endif
    .rept 5
    nop
    .endr
.elseif \slot == 24
.if \cell == 0
    mov r11d,edx
.elseif (\cell == 1 + TOKEN)
    mov r8d,edx
.else
    mov r10d,edx
.endif
    xor eax,eax
    .rept 3
    nop
    .endr
.else
    {disp32} jmp .Labort
    .rept 3
    nop
    .endr
.endif
.endif
.endm
.macro store cell
    mov edx,eax
    pop rax
    mov ecx,eax
    service 24,\cell
.endm
.macro fetch cell
    mov eax,\cell
    mov ecx,eax
    service 16,\cell
.endm
.macro compare op
    mov edx,eax
    pop rax
    cmp eax,edx
    \op al
    movzx eax,al
.endm
    mov r14d,512
    {disp32} jmp .Lmain
.Lbad:
    mov eax,2
    mov ecx,eax
    service 32
    ret
.Lch:
    fetch 0
    ret
.Lbump:
    mov eax,0
    push rax
    service 0
    store 0
    invoke .Lch
    push rax
    mov eax,-1
    compare sete
    test eax,eax
    {disp32} je .Ldata
    {disp32} jmp .Ldone
.Ldata:
    fetch 1
    push rax
    mov eax,8192
    compare setl
    test eax,eax
    {disp32} je .Lreject
    {disp32} jmp .Lcount
.Lreject:
    invoke .Lbad
.Lcount:
    mov eax,1
    push rax
    fetch 1
    push rax
    mov eax,1
    mov edx,eax
    pop rax
    add eax,edx
    jno .Lstore
    trap 3
.Lstore:
    store 1
.Ldone:
    mov eax,0
    ret
.ifdef SKIP
.macro equalbyte value
    invoke .Lch
    push rax
    mov eax,\value
    compare sete
.endm
.macro sum
    mov edx,eax
    pop rax
    add eax,edx
    jno 1f
    trap 3
1:
.endm
.Lspace:
    equalbyte 32
    push rax
    equalbyte 9
    sum
    push rax
.if SKIP == 1
    equalbyte 10
    push rax
    equalbyte 13
.else
    equalbyte 13
    push rax
    equalbyte 10
.endif
    sum
    sum
    ret
.Lskip:
    invoke .Lspace
    test eax,eax
    {disp32} je .Lstop
    invoke .Lbump
    {disp32} jmp .Lskip
.Lstop:
    mov eax,0
    ret
.endif
.Lmain:
    invoke .Lbump
    mov eax,0
    push rax
    invoke .Lch
    compare setl
    push rax
    invoke .Lch
    push rax
    mov eax,4
    compare setl
    mov edx,eax
    pop rax
    and eax,edx
    test eax,eax
    {disp32} je .Lloop
    mov eax,29
    push rax
    invoke .Lch
    store 29
    mov eax,1
    push rax
    mov eax,0
    store 1
    invoke .Lbump
    {disp32} jmp .Lloop
.Lloop:
.ifdef SKIP
    invoke .Lskip
.else
    mov eax,-1
    push rax
    invoke .Lch
    compare setl
    test eax,eax
    {disp32} je .Leof
    invoke .Lbump
    {disp32} jmp .Lloop
.Leof:
    invoke .Lbump
.endif
    mov eax,0
    ret
.if !RAW
.Labort:
    mov rsp,rbp
    ret
.Lread:
    inc r9d
    cmp r13d,esi
    jae .Lterminal
    movzx eax,BYTE PTR [rdi+r13+12]
    inc r13d
    ret
.Lterminal:
    cmp BYTE PTR [rdi+6],0
    jne .Lio
    mov eax,-1
    ret
.Lio:
    mov eax,3
    jmp .Labort
.endif
