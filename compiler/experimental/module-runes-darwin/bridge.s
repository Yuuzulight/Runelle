.text
.globl _probe
_probe:
    pushq %rbp
    movq %rsp, %rbp
    pushq %rbx
    pushq %r12
    pushq %r13
    pushq %r14
    pushq %r15
    subq $8, %rsp
    movq $-11, %rbx
    movq $-12, %r12
    movq $-13, %r13
    movq $-14, %r14
    movq $-15, %r15
    callq _runelle_slots
    leaq 48(%rsp), %rcx
    cmpq %rcx, %rbp
    jne Lbad
    cmpq $-11, %rbx
    jne Lbad
    cmpq $-12, %r12
    jne Lbad
    cmpq $-13, %r13
    jne Lbad
    cmpq $-14, %r14
    jne Lbad
    cmpq $-15, %r15
    jne Lbad
    addq $8, %rsp
    popq %r15
    popq %r14
    popq %r13
    popq %r12
    popq %rbx
    popq %rbp
    retq
Lbad:
    ud2
