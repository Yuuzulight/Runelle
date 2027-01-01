/* Compiled and linked independently as both C11 and C++17. */
#include "pairdemo.h"
#include <assert.h>
#include <stddef.h>
#include <stdio.h>

#ifdef __cplusplus
#include <type_traits>
static_assert(std::is_standard_layout<rn6_pair>::value, "C layout");
static_assert(std::is_same<decltype(rn6_pair::first), int64_t>::value, "first type");
static_assert(std::is_same<decltype(rn6_pair::second), int64_t>::value, "second type");
static_assert(alignof(rn6_pair) == 8, "pair alignment");
#else
_Static_assert(_Alignof(rn6_pair) == 8, "pair alignment");
#ifndef static_assert
#define static_assert _Static_assert
#endif
#endif
static_assert(sizeof(rn6_pair) == 16, "pair size");
static_assert(offsetof(rn6_pair, first) == 0, "first offset");
static_assert(offsetof(rn6_pair, second) == 8, "second offset");

int main(void) {
    int32_t (*combine)(rn6_pair, int64_t *) = rn6_combine;
    int64_t out = -99;
    rn6_pair skipped = {3, 5};
    rn6_pair exact = {9007199254740993LL, -9007199254740992LL};
    rn6_pair upper = {INT64_MAX, 1};
    rn6_pair lower = {INT64_MIN, -1};
    rn6_pair recovery = {-100, 7};
    rn6_pair final_value = {17, 25};

    assert(combine(skipped, NULL) == 2);
    assert(combine(exact, &out) == 0 && out == 1);
    assert(exact.first == 9007199254740993LL && exact.second == -9007199254740992LL);
    out = -99;
    assert(combine(upper, &out) == 3 && out == -99);
    assert(combine(lower, &out) == 3 && out == -99);
    assert(combine(recovery, &out) == 0 && out == 58);
    assert(combine(final_value, &final_value.second) == 0);
    assert(final_value.first == 17 && final_value.second == 42);
    puts("cdylib pair OK");
    return 0;
}
