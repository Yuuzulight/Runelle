// Row-count semantics of stdlib/stage6/csv.runelle, including permissive EOF.
#include <stdint.h>
#include <unistd.h>
#include <stdbool.h>

extern uintptr_t r6_tether_ptr(uint64_t);
extern uint64_t r6_len(uint64_t);
extern int64_t r6_tether_exit(uint64_t);

int64_t csv_count_rows(uint64_t h) {
    const uint8_t *p = (const uint8_t *)r6_tether_ptr(h);
    uint64_t n = r6_len(h), pos = 0;
    int64_t rows = 0;
    while (pos < n) {
        if (__builtin_add_overflow(rows, 1, &rows)) _exit(3);
        bool quoted = false, start = true;
        while (pos < n) {
            uint8_t b = p[pos++];
            if (quoted) {
                if (b == '"') {
                    if (pos < n && p[pos] == '"') ++pos;
                    else quoted = false;
                }
            } else if (b == '"' && start) {
                quoted = true;
                start = false;
            } else if (b == '\r' || b == '\n') {
                if (b == '\r' && pos < n && p[pos] == '\n') ++pos;
                break;
            } else {
                start = b == ',';
            }
        }
    }
    r6_tether_exit(h);
    return rows;
}
