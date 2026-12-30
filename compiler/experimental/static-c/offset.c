#include <stdint.h>
#include <stddef.h>

struct OffsetInput { int32_t base, count, stride; };
struct RunelleStatusResult { int32_t status, value; };
_Static_assert(sizeof(struct OffsetInput)==12 && _Alignof(struct OffsetInput)==4, "input");
_Static_assert(offsetof(struct OffsetInput,count)==4 && offsetof(struct OffsetInput,stride)==8, "fields");
_Static_assert(sizeof(struct RunelleStatusResult)==8 && _Alignof(struct RunelleStatusResult)==4, "result");
_Static_assert(offsetof(struct RunelleStatusResult,value)==4, "value");

struct RunelleStatusResult runelle_demo_offset(struct OffsetInput x) {
    int32_t product, value;
    if (__builtin_mul_overflow(x.count, x.stride, &product) ||
        __builtin_add_overflow(x.base, product, &value))
        return (struct RunelleStatusResult){1, 0};
    return (struct RunelleStatusResult){0, value};
}
