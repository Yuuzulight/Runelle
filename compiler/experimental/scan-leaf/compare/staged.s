# One prepared outgoing argument. Only for qualified immutable leaf functions.
# Called with a by-value argument and a fixed repetition count in edi.
.intel_syntax noprefix
.text
.globl staged
.type staged,@function
staged:
    push r12
    push r13
    push r14
    sub rsp,272
    mov r12d,edi
    xor r13d,r13d
    xor r14d,r14d
    lea rsi,[rsp+304]
    mov rdi,rsp
    mov ecx,65
    rep movsd
again:
    call read256
    add r13,rax
    add r14,rdx
    dec r12d
    jne again
    lea rsi,[rsp+304]
    mov rdi,rsp
    mov ecx,65
    repe cmpsd
    jne failed
    mov rax,r13
    mov rdx,r14
    add rsp,272
    pop r14
    pop r13
    pop r12
    ret
failed:
    ud2
.size staged,.-staged
# Same argument convention, independent translation unit, no scanner work.
.globl envelope
.type envelope,@function
envelope:
    mov eax,[rsp+8]
    movzx edx,byte ptr [rsp+12]
    ret
.size envelope,.-envelope
.section .note.GNU-stack,"",@progbits
