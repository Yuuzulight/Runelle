.text
.p2align 2
.globl _probe
_probe:
    stp x29, x30, [sp, #-16]!
    mov x29, sp
    bl _runelle_leaf
    cmp w2, #0
    csel w1, w1, wzr, eq
    orr x0, x0, x2, lsl #32
    ldp x29, x30, [sp], #16
    ret
