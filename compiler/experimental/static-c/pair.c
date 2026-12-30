#include <stdint.h>
#include <stddef.h>

struct DivParts { int32_t quotient; int16_t remainder; uint16_t status; };
_Static_assert(sizeof(struct DivParts)==8 && _Alignof(struct DivParts)==4, "DivParts");
_Static_assert(offsetof(struct DivParts,quotient)==0 && offsetof(struct DivParts,remainder)==4 &&
               offsetof(struct DivParts,status)==6, "field order");

struct DivParts runelle_demo_parts(int32_t x, int16_t y) {
    if (!y) return (struct DivParts){0, 0, 2};
    if (x == INT32_MIN && y == -1) return (struct DivParts){0, 0, 1};
    return (struct DivParts){x / y, (int16_t)(x % y), 0};
}
