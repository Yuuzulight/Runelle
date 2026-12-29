# Independent GNU oracle for bootstrap scanner lines 2,3,5-10,13,30.
.intel_syntax noprefix
.text
.macro trap status
.if RAW
    mov ecx,\status
    call [r15+32]
.else
    push \status
    pop rcx
    nop
    {disp32} jmp .Lbase+661
.endif
.endm
.macro service slot
.if RAW
    push r14
    push r13
    .byte 0x41,0xff,0x57,\slot
    pop r13
    pop r14
.else
    call .Lbase+629+\slot
    .rept 7
    nop
    .endr
.endif
.endm
.macro invoke target
    dec r14d
    jns 1f
    trap 5
1:  call \target
    inc r14d
.endm
.macro fetch cell
    mov eax,\cell
    mov ecx,eax
    service 16
.endm
.macro store
    mov edx,eax
    pop rax
    mov ecx,eax
    service 24
.endm
.macro sum
    mov edx,eax
    pop rax
    add eax,edx
    jno 2f
    trap 3
2:
.endm
.macro equals byte
    invoke .Lch
    push rax
    mov eax,\byte
    mov edx,eax
    pop rax
    cmp eax,edx
    sete al
    movzx eax,al
.endm
.Lbase:
    mov r13d,budget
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
    store
    mov eax,2
    push rax
    fetch 2
    push rax
    mov eax,1
    sum
    store
    mov eax,65537
    push rax
    fetch 2
    mov edx,eax
    pop rax
    cmp eax,edx
    setl al
    movzx eax,al
    test eax,eax
    {disp32} je .Lend
    invoke .Lbad
    {disp32} jmp .Lend
.Lend:
    mov eax,0
    ret
.Lspace:
    equals 32
    push rax
    equals 9
    sum
    push rax
    equals 13
    push rax
    equals 10
    sum
    sum
    ret
.Lskip:
    invoke .Lspace
    test eax,eax
    {disp32} je .Ldone
    dec r13d
    jns 3f
    trap 6
3:  invoke .Lbump
    {disp32} jmp .Lskip
.Ldone:
    mov eax,0
    ret
.Lmain:
    invoke .Lbump
    invoke .Lskip
    invoke .Lbump
    invoke .Lskip
    invoke .Lch
    ret
