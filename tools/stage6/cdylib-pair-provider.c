#include "pairdemo.h"
#include <stdlib.h>

/* A fresh process runs each caller. Check both fields at the actual inbound
   ABI boundary. A NULL output must never reach this provider. */
int64_t rn6_host_pair(rn6_pair value) {
    static const rn6_pair expected[] = {
        {9007199254740993LL, -9007199254740992LL},
        {INT64_MAX, 1},
        {INT64_MIN, -1},
        {-100, 7},
        {17, 25}
    };
    static size_t next;
    if (next >= sizeof expected / sizeof expected[0] ||
        value.first != expected[next].first || value.second != expected[next].second)
        abort();
    ++next;
    /* The library must use the callback result and its own original second
       field. Keep all arithmetic capable of trapping on the Runelle side. */
    if (value.first == -100) return 51;
    return value.first;
}
