.text
.p2align 2
.globl _probe
_probe:
    stp x29, x30, [sp, #-16]!
    mov x29, sp
    stp x19, x20, [sp, #-16]!
    mov x19, #-11
    mov x20, #-12
    bl _runelle_leaf
    // Verify both full-width callee saves and the frame before unpacking.
    add x9, sp, #16
    cmp x9, x29
    b.ne LabiFailure
    cmn x19, #11
    b.ne LabiFailure
    cmn x20, #12
    b.ne LabiFailure
    ldp x19, x20, [sp], #16
    cmp w2, #0
    csel w1, w1, wzr, eq
    orr x0, x0, x2, lsl #32
    ldp x29, x30, [sp], #16
    ret
LabiFailure:
    brk #0
