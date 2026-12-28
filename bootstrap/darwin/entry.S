// Blob registers need never be restored to main. Exit directly via libSystem.
.text
.globl _runelle_start
.p2align 4
_runelle_start:
#if defined(__x86_64__)
    subq $8, %rsp
    leaq Lservices(%rip), %r15
    callq _blobcode
    movl %eax, %edi
    callq __exit
    ud2

// Arbitrary expression depth can leave either alignment at service entry.
.macro bridge target
    pushq %rbp
    movq %rsp, %rbp
    andq $-16, %rsp
    movl %ecx, %edi
    movl %edx, %esi
    callq \target
    leave
    retq
.endmacro
Lread:
    bridge _runelle_read
Lwrite:
    bridge _runelle_write
Lget:
    bridge _runelle_get
Lput:
    bridge _runelle_put
Labort:
    bridge _runelle_abort

.data
.p2align 3
Lservices:
    .quad Lread, Lwrite, Lget, Lput, Labort
#elif defined(__arm64__)
    adrp x28, Lservices@PAGE
    add x28, x28, Lservices@PAGEOFF
    bl _blobcode
    bl __exit
    brk #0

.data
.p2align 3
Lservices:
    .quad _runelle_read, _runelle_write, _runelle_get, _runelle_put, _runelle_abort
#else
#error Unsupported Darwin target
#endif
