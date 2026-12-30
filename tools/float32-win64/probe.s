# Linux x86-64 process. One exact 12-byte frame, one 4-byte result.
.text
.global _start
_start:
    subq $64, %rsp
    xorl %r8d, %r8d
.Lread:
    xorl %eax, %eax
    xorl %edi, %edi
    leaq (%rsp,%r8), %rsi
    movl $13, %edx
    subl %r8d, %edx
    syscall
    testq %rax, %rax
    js .Lio
    jz .Leof
    addl %eax, %r8d
    cmpl $12, %r8d
    jbe .Lread
.Lio:
    movl $1, %edi
    jmp .Lexit
.Leof:
    cmpl $12, %r8d
    jne .Lio

    movl (%rsp), %ecx
    movl 4(%rsp), %edx
    movl 8(%rsp), %r8d
    # Require restoration even with non-default rounding, FTZ and sticky flags.
    movl $0xffa1, 32(%rsp)
    ldmxcsr 32(%rsp)
    movq %rsp, %rbx
    call leaf
    cmpq %rsp, %rbx
    jne .Labi
    stmxcsr 36(%rsp)
    cmpl $0xffa1, 36(%rsp)
    jne .Labi
    testq %rax, %rax
    js .Lfault
    movl %eax, %ecx
    cmpq %rcx, %rax
    jne .Labi
    movl %eax, (%rsp)
    movl $1, %eax
    movl $1, %edi
    movq %rsp, %rsi
    movl $4, %edx
    syscall
    cmpq $4, %rax
    jne .Lio
    xorl %edi, %edi
    jmp .Lexit
.Lfault:
    cmpq $-4, %rax
    jl .Labi
    negq %rax
    leal 1(%rax), %edi
.Lexit:
    movl $60, %eax
    syscall
.Labi:
    ud2
leaf:
    .incbin "leaf.bin"
.section .note.GNU-stack,"",@progbits
