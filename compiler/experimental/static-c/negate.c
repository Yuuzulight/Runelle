#include <stdbool.h>

_Static_assert(sizeof(bool)==1 && _Alignof(bool)==1, "Bool ABI");

bool runelle_demo_not(bool flag) {
    return !flag;
}
