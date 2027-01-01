#ifndef RUNELLE_STAGE6_GPU_LAYOUT_H
#define RUNELLE_STAGE6_GPU_LAYOUT_H
#include <stdint.h>

/* All units are bytes except the opaque allocation ID. Supply a nonzero
 * identity from the live backing allocation, never a view or descriptor ID.
 * The caller owns lifetime, address alignment and device-specific limits.
 * Do not use separately imported aliases or externally rebound storage. */
typedef struct {
    uint64_t allocation_id;
    uint64_t allocation_bytes;
    uint64_t offset_bytes;
    uint64_t binding_bytes;
} R6GpuBinding;

static inline int r6_gpu_rows_fit(R6GpuBinding b, uint64_t rows, uint64_t stride) {
    /* Subtract only after checking the offset. Compare capacity in rows
     * to avoid both offset + length and rows * stride wraparound. */
    return b.allocation_id != 0 && b.offset_bytes % 8 == 0 &&
           b.offset_bytes <= b.allocation_bytes &&
           b.binding_bytes <= b.allocation_bytes - b.offset_bytes &&
           b.binding_bytes != 0 && stride != 0 && b.binding_bytes % stride == 0 &&
           rows <= b.binding_bytes / stride;
}

/* A zero-row launch still requires two valid nonempty whole-row bindings.
 * The common u32 count bound does not supersede narrower backend limits. */
static inline int r6_gpu_layout_ok(R6GpuBinding input, R6GpuBinding output,
                                   uint64_t rows, uint64_t arity) {
    return arity >= 1 && arity <= 16 && rows <= UINT32_MAX &&
           input.allocation_id != output.allocation_id &&
           r6_gpu_rows_fit(input, rows, arity * 8) &&
           r6_gpu_rows_fit(output, rows, 16);
}

/* Select whole rows within one live view. Check using subtraction before
 * forming byte products. The caller supplies the device offset alignment.
 * Leave the previous result intact on every refusal. */
static inline int r6_gpu_slice(R6GpuBinding parent, uint64_t first, uint64_t rows,
                               uint64_t stride, uint64_t alignment, R6GpuBinding *view) {
    if (!view || !alignment || !rows || rows > UINT32_MAX ||
        stride < 8 || stride > 128 || stride % 8 ||
        !r6_gpu_rows_fit(parent, first, stride) ||
        rows > parent.binding_bytes / stride - first) return 0;
    parent.offset_bytes += first * stride;
    if (parent.offset_bytes % alignment) return 0;
    parent.binding_bytes = rows * stride;
    *view = parent;
    return 1;
}
#endif
