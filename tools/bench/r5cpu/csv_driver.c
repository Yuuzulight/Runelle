#define _POSIX_C_SOURCE 200809L
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

extern uint64_t r6_alloc(uint64_t);
extern uintptr_t r6_tether_ptr(uint64_t);
extern int64_t r6_tether_exit(uint64_t);
extern int64_t r6_free(uint64_t);
extern uint64_t r6_vheap_live_handles(void);
extern uint64_t r6_vheap_live_bytes(void);
extern int64_t csv_count_rows(uint64_t);

enum { CASES = 32, PASSES = 16 };
static struct sample { uint64_t h, n; int64_t rows; } doc[CASES];
static int64_t results[PASSES+1][CASES];

static uint64_t ns(void) {
    struct timespec t;
    if (clock_gettime(CLOCK_MONOTONIC, &t)) exit(1);
    return t.tv_sec * UINT64_C(1000000000) + t.tv_nsec;
}

static uint32_t next(uint32_t *s) {
    uint32_t x = *s;
    x ^= x << 13;
    x ^= x >> 17;
    return *s = x ^ (x << 5);
}

static uint64_t mix(uint64_t hash, uint64_t x) {
    return (hash ^ x) * UINT64_C(1099511628211);
}

static uint64_t snapshot(const uint8_t *p, size_t n, uint64_t hash) {
    hash = mix(hash, n);
    for (size_t i = 0; i < n; ++i) hash = mix(hash, p[i]);
    return hash;
}

static uint64_t store(const uint8_t *p, size_t n) {
    uint64_t h = r6_alloc(n);
    memcpy((void *)r6_tether_ptr(h), p, n);
    r6_tether_exit(h);
    return h;
}

// Independent DFA over five character classes. A second quote immediately
// after a closing quote reopens the field. CRLF folds only outside quotes.
static int64_t oracle(const uint8_t *p, size_t n) {
    enum { FIELD, TEXT, QUOTED, CLOSE, CR, LF };
    static const int transitions[][5] = {
        { TEXT, FIELD, QUOTED, CR, LF }, // FIELD
        { TEXT, FIELD, TEXT,   CR, LF }, // TEXT
        { QUOTED, QUOTED, CLOSE, QUOTED, QUOTED },
        { TEXT, FIELD, QUOTED, CR, LF }, // CLOSE
        { TEXT, FIELD, QUOTED, CR, LF }, // CR
        { TEXT, FIELD, QUOTED, CR, LF }, // LF
    };
    int state = FIELD;
    int64_t rows = 0;
    for (size_t i = 0; i < n; ++i) {
        int b = p[i];
        int col = b == ',' ? 1 : b == '"' ? 2 : b == '\r' ? 3 : b == '\n' ? 4 : 0;
        int old = state;
        state = transitions[state][col];
        rows += state == CR || (state == LF && old != CR);
    }
    return rows + (n && state != CR && state != LF);
}

static int check(void) {
    // Include malformed inputs such as unterminated quotes, stray quotes
    // in unquoted text, CR at EOF and escaped quotes adjacent to CRLF.
    const uint8_t alphabet[] = {'x', ',', '"', '\r', '\n'};
    uint8_t p[6];
    unsigned limit = 1;
    for (size_t n = 0; n <= sizeof p; ++n, limit *= 5) {
        for (unsigned code = 0; code < limit; ++code) {
            unsigned q = code;
            for (size_t i = 0; i < n; ++i, q /= 5) p[i] = alphabet[q % 5];
            uint64_t h = store(p, n);
            int64_t actual = csv_count_rows(h);
            r6_free(h);
            if (actual != oracle(p, n)) return 1;
        }
    }
    return r6_vheap_live_handles() || r6_vheap_live_bytes();
}

// The generator knows each document's exact record count independently
// of parsing. A row occupies at most 6 * (24 + 9 + 1) + 2 bytes.
static uint64_t prepare(int quoted, uint32_t seed) {
    uint8_t p[65536];
    uint64_t hash = 0;
    for (int j = 0; j < CASES; ++j) {
        size_t n = 0;
        int rows = 192 + next(&seed) % 121;
        for (int i = 0; i < rows; ++i) {
            int fields = 2 + next(&seed) % 5;
            for (int f = 0; f < fields; ++f) {
                if (f) p[n++] = ',';
                int wrap = quoted && (f == 0 || next(&seed) % 2);
                if (wrap) p[n++] = '"';
                int len = next(&seed) % 25;
                for (int k = 0; k < len; ++k) p[n++] = 'a' + next(&seed) % 26;
                if (wrap) {
                    static const char suffix[] = ",\"\"x\r\ny\"";
                    memcpy(p+n, suffix, sizeof suffix - 1);
                    n += sizeof suffix - 1;
                }
            }
            if (i+1 < rows || j%2) {
                if (next(&seed) % 2) p[n++] = '\r';
                p[n++] = '\n';
            }
        }
        if (n > sizeof p || oracle(p, n) != rows) exit(1);
        doc[j] = (struct sample){store(p, n), n, rows};
        hash = snapshot(p, n, hash);
    }
    return hash;
}

static void scan(int pass) {
    for (int j = 0; j < CASES; ++j) results[pass][j] = csv_count_rows(doc[j].h);
}

int main(int argc, char **argv) {
    if (argc == 1) return 0;
    if (argc == 2 && !strcmp(argv[1], "check")) return check();
    if (argc != 3 || (strcmp(argv[1], "0") && strcmp(argv[1], "1"))) return 1;
    uint32_t seed = strtoul(argv[2], NULL, 10);
    if (!seed) return 1;
    uint64_t t0 = ns(), input = prepare(argv[1][0] == '1', seed), t1 = ns();
    scan(PASSES);
    uint64_t t2 = ns();
    for (int k = 0; k < PASSES; ++k) scan(k);
    uint64_t t3 = ns(), output = 0, after = 0, bytes = 0;
    for (int j = 0; j < CASES; ++j) {
        uint64_t h = doc[j].h;
        after = snapshot((const uint8_t *)r6_tether_ptr(h), doc[j].n, after);
        r6_tether_exit(h);
        r6_free(h);
        bytes += doc[j].n;
        for (int k = 0; k <= PASSES; ++k) {
            if (results[k][j] != doc[j].rows) return 1;
            output = mix(output, results[k][j]);
        }
    }
    if (input != after || r6_vheap_live_handles() || r6_vheap_live_bytes()) return 1;
    printf("%" PRIu64 " %" PRIu64 " %" PRIu64 " %" PRIu64 " %" PRIu64 " %" PRIu64 "\n",
           input, output, bytes * PASSES, t1-t0, t2-t1, t3-t2);
    return 0;
}
