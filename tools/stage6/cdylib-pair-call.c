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

static void mixed_inputs(void) {
    rn6_pair p = {3, -5};
    rn6_pair large = {1, 9007199254740993LL};
    rn6_pair high = {INT64_MAX, 1};
    rn6_pair low = {INT64_MIN, -1};
    int64_t out = 99;
    assert(rn6_affine(p, -7, NULL) == 2);
    assert(rn6_residual(-7, p, NULL) == 2);
    assert(rn6_affine(p, -7, &out) == 0 && out == -26);
    assert(rn6_residual(-7, p, &out) == 0 && out == 8);
    assert(rn6_affine(large, -9007199254740992LL, &out) == 0 && out == 1);
    assert(rn6_residual(9007199254740992LL, large, &out) == 0 && out == -1);
    out = 81;
    assert(rn6_affine(high, 1, &out) == 3 && out == 81);
    assert(rn6_affine(low, 1, &out) == 3 && out == 81);
    assert(rn6_residual(INT64_MIN, high, &out) == 3 && out == 81);
    assert(rn6_residual(0, low, &out) == 3 && out == 81);
    assert(rn6_affine(p, 4, &p.first) == 0 && p.first == 7 && p.second == -5);
    assert(rn6_residual(1, p, &p.second) == 0 && p.second == 36);
}

static void two_pairs(void) {
    int32_t (*det)(rn6_pair, rn6_pair, int64_t *) = rn6_determinant;
    rn6_pair left = {2, 3};
    rn6_pair right = {5, 7};
    rn6_pair exact = {9007199254740993LL, 9007199254740992LL};
    rn6_pair ones = {1, 1};
    rn6_pair high = {INT64_MAX, -1};
    rn6_pair low = {INT64_MIN, 1};
    rn6_pair twice = {2, 2};
    rn6_pair huge = {INT64_MAX, INT64_MAX};
    int64_t out = 99;
    assert(det(left, right, NULL) == 2);
    assert(det(left, right, &out) == 0 && out == -1);
    assert(det(right, left, &out) == 0 && out == 1);
    assert(det(left, left, &out) == 0 && out == 0);
    assert(det(exact, ones, &out) == 0 && out == 1);
    out = -81;
    assert(det(high, ones, &out) == 3 && out == -81);
    assert(det(low, ones, &out) == 3 && out == -81);
    /* Equal products would cancel, but the first overflow still traps. */
    assert(det(huge, twice, &out) == 3 && out == -81);
    assert(det(left, right, &right.first) == 0);
    assert(right.first == -1 && right.second == 7 && left.first == 2 && left.second == 3);
}

int main(void) {
    mixed_inputs();
    two_pairs();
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
