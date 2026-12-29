#include <stdint.h>
#define LIMIT 2147483650LL
#define TICK() do { if (!fuel) return LIMIT; --fuel; } while (0)

int64_t execute(void) {
    uint32_t fuel = 10000;
    TICK(); // repeat
    TICK();
    int32_t count = 1200;
    TICK();
    int32_t x = 0;
    if ((uint32_t)count > 10000) return LIMIT;
    for (int32_t i = 0; i < count; ++i) {
        TICK(); TICK(); // add, x
        TICK(); TICK(); TICK(); TICK(); // if, lt, i, 600
        int below = i < 600;
        TICK(); // selected arm
        if (__builtin_add_overflow(x, below ? i : 0, &x)) return 2147483648LL;
    }
    return x;
}
