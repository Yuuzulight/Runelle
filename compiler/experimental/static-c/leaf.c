#include <stdint.h>
#include <stddef.h>

struct RunelleStatusResult { int32_t status, value; };
_Static_assert(sizeof(struct RunelleStatusResult)==8, "result size");
_Static_assert(_Alignof(struct RunelleStatusResult)==4, "result alignment");
_Static_assert(offsetof(struct RunelleStatusResult,value)==4, "value offset");

struct RunelleStatusResult runelle_demo_div(int32_t x, int32_t y) {
    if (y == 0) return (struct RunelleStatusResult){2, 0};
    if (x == INT32_MIN && y == -1) return (struct RunelleStatusResult){1, 0};
    return (struct RunelleStatusResult){0, x / y};
}
