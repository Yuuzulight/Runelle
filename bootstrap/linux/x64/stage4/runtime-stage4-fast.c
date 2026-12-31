#define _POSIX_C_SOURCE 200809L

#include <arpa/inet.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <time.h>
#include <unistd.h>

/* ============================================================================
 * Runelle Stage-5 Fast Runtime (Pure C11 + POSIX, zero JS/Rust, libc.so.6 only)
 *
 * Full ABI superset of `runtime-stage4.c` (kept untouched and frozen).
 * Exports flat BSS slot tables for zero-call RIP-relative inline codegen by
 * `runellec5-opt.runelle` (`rc5opt_3`):
 *   - `r4_fast_slots[131072]`  (16-byte stride: { data, len, gen_alive })
 *   - `r4_fast_f64[65536]`     (IEEE-754 double slots)
 *   - `r4_fast_f64_gen[65536]` (14-bit generation + alive bit)
 *
 * Deterministic trap codes:
 *   exit 2: bounds error, invalid/null handle, use-after-free, double-free,
 *           geis contract violation, invalid argument / recursion limit.
 *   exit 3: arithmetic overflow, div-by-zero, INT_MIN / -1, fatal I/O / OOM,
 *           NaN/Inf/out-of-range f64 -> i32 conversion.
 * ============================================================================
 */

static _Noreturn void r4_trap_safety(void) {
    _exit(2);
}

static _Noreturn void r4_trap_fatal(void) {
    _exit(3);
}

/* ============================================================================
 * 1. Expanded Cell Backing (16,777,216 int32_t cells = 64 MiB virtual)
 * ============================================================================
 */

enum { R4_CELL_COUNT = 16777216U };
static int32_t *g_cells = NULL;

static void ensure_cells(void) {
    if (!g_cells) {
        g_cells = (int32_t *)calloc((size_t)R4_CELL_COUNT, sizeof(int32_t));
        if (!g_cells) r4_trap_fatal();
    }
}

int32_t runelle_read(void) {
    unsigned char byte = 0;
    ssize_t n;
    do {
        n = read(STDIN_FILENO, &byte, 1);
    } while (n < 0 && errno == EINTR);
    if (n < 0) r4_trap_fatal();
    return n ? (int32_t)byte : -1;
}

int32_t runelle_write(uint32_t value) {
    if (value > 255U) r4_trap_safety();
    unsigned char byte = (unsigned char)value;
    ssize_t n;
    do {
        n = write(STDOUT_FILENO, &byte, 1);
    } while (n < 0 && errno == EINTR);
    if (n != 1) r4_trap_fatal();
    return 0;
}

int32_t runelle_get(uint32_t index) {
    if (index >= R4_CELL_COUNT) r4_trap_safety();
    ensure_cells();
    return g_cells[index];
}

int32_t runelle_put(uint32_t index, int32_t value) {
    if (index >= R4_CELL_COUNT) r4_trap_safety();
    ensure_cells();
    g_cells[index] = value;
    return 0;
}

_Noreturn void runelle_abort(int32_t status) {
    _exit(status ? status : 1);
}

int32_t r4_read(void) {
    return runelle_read();
}

int32_t r4_write(int32_t value) {
    return runelle_write((uint32_t)value);
}

int32_t r4_get(int32_t index) {
    if (index < 0) r4_trap_safety();
    return runelle_get((uint32_t)index);
}

int32_t r4_put(int32_t index, int32_t value) {
    if (index < 0) r4_trap_safety();
    return runelle_put((uint32_t)index, value);
}

/* ============================================================================
 * 2. Generation-Checked Managed Heap with Exported 16-Byte Fast Slot Table
 *
 * Handle layout (always strictly positive 31-bit signed int32_t):
 *   bits  0..16 (17 bits): slot index in [1 .. 131071]
 *   bits 17..30 (14 bits): generation in [1 .. 16383]
 *   bit  31              : 0
 *
 * Exported BSS mirror `r4_fast_slots[131072]`:
 *   offset  0 (8 B): uint8_t *data
 *   offset  8 (4 B): uint32_t len
 *   offset 12 (4 B): uint32_t gen_alive = ((uint32_t)gen << 1) | alive (0 if free/unused)
 * ============================================================================
 */

enum {
    R4_SLOT_BITS = 17,
    R4_SLOT_MASK = (1U << R4_SLOT_BITS) - 1U,
    R4_MAX_SLOTS = 131072U,
    R4_GEN_MAX   = 16383U
};

static const uint64_t R4_MAX_HEAP_BYTES = 134217728ULL; /* 128 MiB */

typedef struct {
    uint8_t *data;
    uint32_t len;
    uint32_t gen_alive;
} R4FastSlot;

_Static_assert(sizeof(R4FastSlot) == 16, "R4FastSlot must be 16 bytes");

R4FastSlot r4_fast_slots[131072];

typedef struct {
    uint8_t *data;
    uint32_t len;
    uint32_t cap;
    uint16_t gen;
    uint8_t  alive;
} R4Slot;

static R4Slot   *g_slots = NULL;
static uint32_t  g_slot_cap = 0;
static uint32_t  g_slot_next = 1; /* slot 0 is permanently invalid */

static uint32_t *g_free_queue = NULL;
static uint32_t  g_free_cap = 0;
static uint32_t  g_free_head = 0;
static uint32_t  g_free_tail = 0;
static uint32_t  g_free_count = 0;

static uint64_t  g_heap_bytes = 0;

static void heap_grow_slots(void) {
    uint32_t new_cap = g_slot_cap ? g_slot_cap * 2U : 1024U;
    if (new_cap > R4_MAX_SLOTS) new_cap = R4_MAX_SLOTS;
    if (new_cap <= g_slot_cap) r4_trap_fatal();
    R4Slot *ns = (R4Slot *)realloc(g_slots, (size_t)new_cap * sizeof(R4Slot));
    if (!ns) r4_trap_fatal();
    memset(ns + g_slot_cap, 0, (size_t)(new_cap - g_slot_cap) * sizeof(R4Slot));
    g_slots = ns;
    g_slot_cap = new_cap;
}

static void free_queue_push(uint32_t slot) {
    if (g_free_count == g_free_cap) {
        uint32_t new_cap = g_free_cap ? g_free_cap * 2U : 1024U;
        if (new_cap > R4_MAX_SLOTS) new_cap = R4_MAX_SLOTS;
        uint32_t *nq = (uint32_t *)malloc((size_t)new_cap * sizeof(uint32_t));
        if (!nq) r4_trap_fatal();
        for (uint32_t i = 0; i < g_free_count; i++) {
            nq[i] = g_free_queue[(g_free_head + i) % g_free_cap];
        }
        free(g_free_queue);
        g_free_queue = nq;
        g_free_cap = new_cap;
        g_free_head = 0;
        g_free_tail = g_free_count;
    }
    g_free_queue[g_free_tail] = slot;
    g_free_tail = (g_free_tail + 1U) % g_free_cap;
    g_free_count++;
}

static uint32_t free_queue_pop(void) {
    uint32_t slot = g_free_queue[g_free_head];
    g_free_head = (g_free_head + 1U) % g_free_cap;
    g_free_count--;
    return slot;
}

static inline void sync_fast_slot_live(uint32_t slot, const R4Slot *s) {
    r4_fast_slots[slot].data = s->data;
    r4_fast_slots[slot].len = s->len;
    r4_fast_slots[slot].gen_alive = ((uint32_t)s->gen << 1) | (uint32_t)s->alive;
}

static inline void sync_fast_slot_dead(uint32_t slot) {
    r4_fast_slots[slot].data = NULL;
    r4_fast_slots[slot].len = 0;
    r4_fast_slots[slot].gen_alive = 0;
}

static R4Slot *resolve_handle(int32_t h) {
    if (h <= 0) r4_trap_safety();
    uint32_t uh = (uint32_t)h;
    uint32_t slot = uh & R4_SLOT_MASK;
    uint32_t gen = uh >> R4_SLOT_BITS;
    if (slot == 0 || slot >= g_slot_next || gen == 0 || gen > R4_GEN_MAX) {
        r4_trap_safety();
    }
    R4Slot *s = &g_slots[slot];
    if (!s->alive || (uint32_t)s->gen != gen) {
        r4_trap_safety();
    }
    return s;
}

int32_t r4_alloc(int32_t bytes) {
    if (bytes < 0) r4_trap_safety();
    uint32_t ubytes = (uint32_t)bytes;
    uint32_t alloc_cap = ubytes ? ubytes : 1U;
    if (g_heap_bytes + (uint64_t)alloc_cap > R4_MAX_HEAP_BYTES) {
        r4_trap_fatal();
    }

    uint32_t slot = 0;
    if (g_free_count > 0) {
        slot = free_queue_pop();
    } else {
        if (g_slot_next >= g_slot_cap) heap_grow_slots();
        slot = g_slot_next++;
        g_slots[slot].gen = 1;
    }

    uint8_t *mem = (uint8_t *)calloc(1, (size_t)alloc_cap);
    if (!mem) r4_trap_fatal();

    R4Slot *s = &g_slots[slot];
    if (s->gen == 0) s->gen = 1;
    s->data = mem;
    s->len = ubytes;
    s->cap = alloc_cap;
    s->alive = 1;
    g_heap_bytes += (uint64_t)alloc_cap;
    sync_fast_slot_live(slot, s);

    return (int32_t)(((uint32_t)s->gen << R4_SLOT_BITS) | slot);
}

int32_t r4_str_lit(const uint8_t *ptr, int32_t len) {
    if (len < 0) r4_trap_safety();
    int32_t h = r4_alloc(len);
    if (len > 0 && ptr != NULL) {
        R4Slot *s = resolve_handle(h);
        memcpy(s->data, ptr, (size_t)len);
    }
    return h;
}

int32_t r4_realloc(int32_t h, int32_t new_bytes) {
    if (new_bytes < 0) r4_trap_safety();
    R4Slot *s = resolve_handle(h);
    uint32_t slot = ((uint32_t)h) & R4_SLOT_MASK;
    uint32_t ubytes = (uint32_t)new_bytes;
    uint32_t new_cap = ubytes ? ubytes : 1U;

    if (new_cap > s->cap) {
        uint64_t delta = (uint64_t)(new_cap - s->cap);
        if (g_heap_bytes + delta > R4_MAX_HEAP_BYTES) r4_trap_fatal();
        uint8_t *nm = (uint8_t *)realloc(s->data, (size_t)new_cap);
        if (!nm) r4_trap_fatal();
        memset(nm + s->len, 0, (size_t)(new_cap - s->len));
        s->data = nm;
        s->cap = new_cap;
        g_heap_bytes += delta;
    } else if (ubytes > s->len) {
        memset(s->data + s->len, 0, (size_t)(ubytes - s->len));
    }
    s->len = ubytes;
    sync_fast_slot_live(slot, s);
    return h;
}

int32_t r4_free(int32_t h) {
    R4Slot *s = resolve_handle(h);
    uint32_t slot = ((uint32_t)h) & R4_SLOT_MASK;
    free(s->data);
    s->data = NULL;
    g_heap_bytes -= (uint64_t)s->cap;
    s->len = 0;
    s->cap = 0;
    s->alive = 0;
    s->gen = (uint16_t)(s->gen >= R4_GEN_MAX ? 1U : (uint32_t)s->gen + 1U);
    sync_fast_slot_dead(slot);
    free_queue_push(slot);
    return 0;
}

int32_t r4_len(int32_t h) {
    R4Slot *s = resolve_handle(h);
    return (int32_t)s->len;
}

int32_t r4_get8(int32_t h, int32_t idx) {
    R4Slot *s = resolve_handle(h);
    if (idx < 0 || (uint32_t)idx >= s->len) r4_trap_safety();
    return (int32_t)s->data[(uint32_t)idx];
}

int32_t r4_set8(int32_t h, int32_t idx, int32_t v) {
    R4Slot *s = resolve_handle(h);
    if (idx < 0 || (uint32_t)idx >= s->len) r4_trap_safety();
    s->data[(uint32_t)idx] = (uint8_t)(v & 0xFF);
    return 0;
}

int32_t r4_get32(int32_t h, int32_t idx) {
    R4Slot *s = resolve_handle(h);
    if (idx < 0) r4_trap_safety();
    uint64_t off = (uint64_t)(uint32_t)idx * 4ULL;
    if (off + 4ULL > (uint64_t)s->len) r4_trap_safety();
    uint32_t raw = 0;
    memcpy(&raw, s->data + off, 4);
    return (int32_t)raw;
}

int32_t r4_set32(int32_t h, int32_t idx, int32_t v) {
    R4Slot *s = resolve_handle(h);
    if (idx < 0) r4_trap_safety();
    uint64_t off = (uint64_t)(uint32_t)idx * 4ULL;
    if (off + 4ULL > (uint64_t)s->len) r4_trap_safety();
    uint32_t raw = (uint32_t)v;
    memcpy(s->data + off, &raw, 4);
    return 0;
}

int32_t r4_copy(int32_t dst, int32_t dst_off, int32_t src, int32_t src_off, int32_t n) {
    R4Slot *ds = resolve_handle(dst);
    R4Slot *ss = resolve_handle(src);
    if (dst_off < 0 || src_off < 0 || n < 0) r4_trap_safety();
    if ((uint64_t)(uint32_t)dst_off + (uint64_t)(uint32_t)n > (uint64_t)ds->len) {
        r4_trap_safety();
    }
    if ((uint64_t)(uint32_t)src_off + (uint64_t)(uint32_t)n > (uint64_t)ss->len) {
        r4_trap_safety();
    }
    if (n > 0) {
        memmove(ds->data + (uint32_t)dst_off, ss->data + (uint32_t)src_off, (size_t)n);
    }
    return 0;
}

static int write_all_fd(int fd, const uint8_t *buf, size_t len) {
    size_t off = 0;
    while (off < len) {
        ssize_t n = write(fd, buf + off, len - off);
        if (n < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        off += (size_t)n;
    }
    return 0;
}

int32_t r4_print_h(int32_t h) {
    R4Slot *s = resolve_handle(h);
    if (s->len > 0 && write_all_fd(STDOUT_FILENO, s->data, (size_t)s->len) != 0) {
        r4_trap_fatal();
    }
    return (int32_t)s->len;
}

int32_t r4_eprint_h(int32_t h) {
    R4Slot *s = resolve_handle(h);
    if (s->len > 0 && write_all_fd(STDERR_FILENO, s->data, (size_t)s->len) != 0) {
        r4_trap_fatal();
    }
    return (int32_t)s->len;
}

/* ============================================================================
 * 2B. Generation-Checked IEEE-754 f64 Handle Table (SSE2 Fast Table)
 *
 * Handle layout (always strictly positive 30-bit signed int32_t):
 *   bits  0..15 (16 bits): slot index in [1 .. 65535] (slot 0 invalid)
 *   bits 16..29 (14 bits): generation in [1 .. 16383]
 *   bits 30..31          : 0
 *
 * `r4_fast_f64_gen[slot] = ((uint32_t)gen << 1) | alive` (0 when free/unused).
 * ============================================================================
 */

enum {
    R4_F64_SLOT_BITS = 16,
    R4_F64_SLOT_MASK = (1U << R4_F64_SLOT_BITS) - 1U,
    R4_F64_MAX_SLOTS = 65536U,
    R4_F64_GEN_MAX   = 16383U
};

double   r4_fast_f64[65536];
uint32_t r4_fast_f64_gen[65536];

static uint16_t  g_f64_next_gen[65536];
static uint32_t  g_f64_next = 1; /* slot 0 permanently invalid */
static uint32_t  g_f64_free_q[65536];
static uint32_t  g_f64_free_head = 0;
static uint32_t  g_f64_free_tail = 0;
static uint32_t  g_f64_free_count = 0;

static inline uint32_t f64_resolve_slot(int32_t h) {
    if (h <= 0) r4_trap_safety();
    uint32_t uh = (uint32_t)h;
    uint32_t slot = uh & R4_F64_SLOT_MASK;
    uint32_t gen = uh >> R4_F64_SLOT_BITS;
    uint32_t expect = (gen << 1) | 1U;
    if (slot == 0 || gen == 0 || gen > R4_F64_GEN_MAX || r4_fast_f64_gen[slot] != expect) {
        r4_trap_safety();
    }
    return slot;
}

static int32_t f64_alloc_init(double init_val) {
    uint32_t slot = 0;
    uint32_t gen = 1;
    if (g_f64_free_count > 0) {
        slot = g_f64_free_q[g_f64_free_head];
        g_f64_free_head = (g_f64_free_head + 1U) & 65535U;
        g_f64_free_count--;
        gen = g_f64_next_gen[slot];
        if (gen == 0 || gen > R4_F64_GEN_MAX) gen = 1U;
    } else {
        if (g_f64_next >= R4_F64_MAX_SLOTS) r4_trap_fatal();
        slot = g_f64_next++;
        gen = 1U;
    }
    g_f64_next_gen[slot] = (uint16_t)gen;
    r4_fast_f64[slot] = init_val;
    r4_fast_f64_gen[slot] = (gen << 1) | 1U;
    return (int32_t)((gen << R4_F64_SLOT_BITS) | slot);
}

static inline int32_t f64_checked_to_i32(double d) {
    /* Traps on NaN, +Inf, -Inf, < -2147483648.0, or >= 2147483648.0 (matches cvttsd2si). */
    if (!(d >= -2147483648.0 && d < 2147483648.0)) r4_trap_fatal();
    return (int32_t)d;
}

static inline double f64_hw_sqrt(double x) {
#if defined(__x86_64__) || defined(_M_X64)
    double r;
    __asm__("sqrtsd %1, %0" : "=x"(r) : "x"(x));
    return r;
#else
    return __builtin_sqrt(x);
#endif
}

int32_t r4_f64_new(void) {
    return f64_alloc_init(0.0);
}

int32_t r4_f64_from_i32(int32_t v) {
    return f64_alloc_init((double)v);
}

int32_t r4_f64_to_i32(int32_t h) {
    uint32_t slot = f64_resolve_slot(h);
    return f64_checked_to_i32(r4_fast_f64[slot]);
}

int32_t r4_f64_get(int32_t h) {
    uint32_t slot = f64_resolve_slot(h);
    return f64_checked_to_i32(r4_fast_f64[slot]);
}

int32_t r4_f64_set(int32_t h, int32_t v) {
    uint32_t slot = f64_resolve_slot(h);
    r4_fast_f64[slot] = (double)v;
    return 0;
}

int32_t r4_f64_add(int32_t dst, int32_t a, int32_t b) {
    uint32_t ds = f64_resolve_slot(dst);
    uint32_t as = f64_resolve_slot(a);
    uint32_t bs = f64_resolve_slot(b);
    r4_fast_f64[ds] = r4_fast_f64[as] + r4_fast_f64[bs];
    return dst;
}

int32_t r4_f64_sub(int32_t dst, int32_t a, int32_t b) {
    uint32_t ds = f64_resolve_slot(dst);
    uint32_t as = f64_resolve_slot(a);
    uint32_t bs = f64_resolve_slot(b);
    r4_fast_f64[ds] = r4_fast_f64[as] - r4_fast_f64[bs];
    return dst;
}

int32_t r4_f64_mul(int32_t dst, int32_t a, int32_t b) {
    uint32_t ds = f64_resolve_slot(dst);
    uint32_t as = f64_resolve_slot(a);
    uint32_t bs = f64_resolve_slot(b);
    r4_fast_f64[ds] = r4_fast_f64[as] * r4_fast_f64[bs];
    return dst;
}

int32_t r4_f64_div(int32_t dst, int32_t a, int32_t b) {
    uint32_t ds = f64_resolve_slot(dst);
    uint32_t as = f64_resolve_slot(a);
    uint32_t bs = f64_resolve_slot(b);
    r4_fast_f64[ds] = r4_fast_f64[as] / r4_fast_f64[bs];
    return dst;
}

int32_t r4_f64_sqrt(int32_t dst, int32_t a) {
    uint32_t ds = f64_resolve_slot(dst);
    uint32_t as = f64_resolve_slot(a);
    r4_fast_f64[ds] = f64_hw_sqrt(r4_fast_f64[as]);
    return dst;
}

int32_t r4_f64_lt(int32_t a, int32_t b) {
    uint32_t as = f64_resolve_slot(a);
    uint32_t bs = f64_resolve_slot(b);
    return (r4_fast_f64[as] < r4_fast_f64[bs]) ? 1 : 0;
}

int32_t r4_f64_eq(int32_t a, int32_t b) {
    uint32_t as = f64_resolve_slot(a);
    uint32_t bs = f64_resolve_slot(b);
    return (r4_fast_f64[as] == r4_fast_f64[bs]) ? 1 : 0;
}

int32_t r4_f64_free(int32_t h) {
    uint32_t slot = f64_resolve_slot(h);
    uint32_t gen = ((uint32_t)h) >> R4_F64_SLOT_BITS;
    r4_fast_f64[slot] = 0.0;
    r4_fast_f64_gen[slot] = 0U;
    g_f64_next_gen[slot] = (uint16_t)(gen >= R4_F64_GEN_MAX ? 1U : gen + 1U);
    g_f64_free_q[g_f64_free_tail] = slot;
    g_f64_free_tail = (g_f64_free_tail + 1U) & 65535U;
    g_f64_free_count++;
    return 0;
}

/* ============================================================================
 * 3. OS / File / Env / Args / Clock FFI
 * ============================================================================
 */

static int    g_argc = 0;
static char **g_argv = NULL;
static struct timespec g_start_ts;

static char *handle_to_cstr(int32_t h) {
    R4Slot *s = resolve_handle(h);
    for (uint32_t i = 0; i < s->len; i++) {
        if (s->data[i] == 0) return NULL;
    }
    char *out = (char *)malloc((size_t)s->len + 1U);
    if (!out) r4_trap_fatal();
    if (s->len > 0) memcpy(out, s->data, (size_t)s->len);
    out[s->len] = '\0';
    return out;
}

static int32_t cstr_to_handle(const char *str) {
    size_t n = strlen(str);
    if (n > 67108864U) r4_trap_fatal();
    int32_t h = r4_alloc((int32_t)n);
    if (n > 0) {
        R4Slot *s = resolve_handle(h);
        memcpy(s->data, str, n);
    }
    return h;
}

int32_t r4_argc(void) {
    return (int32_t)g_argc;
}

int32_t r4_argv(int32_t i) {
    if (i < 0 || i >= g_argc) r4_trap_safety();
    return cstr_to_handle(g_argv[i]);
}

int32_t r4_env(int32_t name_h) {
    char *name = handle_to_cstr(name_h);
    if (!name) return -1;
    const char *val = getenv(name);
    free(name);
    if (!val) return -1;
    return cstr_to_handle(val);
}

int32_t r4_file_read(int32_t path_h) {
    char *path = handle_to_cstr(path_h);
    if (!path) return -1;
    int fd = open(path, O_RDONLY);
    free(path);
    if (fd < 0) return -1;

    struct stat st;
    if (fstat(fd, &st) != 0) {
        close(fd);
        return -1;
    }

    size_t cap = (st.st_size > 0 && st.st_size <= 67108864L) ? (size_t)st.st_size : 4096U;
    uint8_t *buf = (uint8_t *)malloc(cap ? cap : 1U);
    if (!buf) {
        close(fd);
        r4_trap_fatal();
    }
    size_t total = 0;
    for (;;) {
        if (total == cap) {
            size_t ncap = cap * 2U;
            if (ncap > 67108864U) {
                free(buf);
                close(fd);
                return -1;
            }
            uint8_t *nb = (uint8_t *)realloc(buf, ncap);
            if (!nb) {
                free(buf);
                close(fd);
                r4_trap_fatal();
            }
            buf = nb;
            cap = ncap;
        }
        ssize_t n = read(fd, buf + total, cap - total);
        if (n < 0) {
            if (errno == EINTR) continue;
            free(buf);
            close(fd);
            return -1;
        }
        if (n == 0) break;
        total += (size_t)n;
    }
    close(fd);

    int32_t h = r4_alloc((int32_t)total);
    if (total > 0) {
        R4Slot *s = resolve_handle(h);
        memcpy(s->data, buf, total);
    }
    free(buf);
    return h;
}

int32_t r4_file_write(int32_t path_h, int32_t data_h) {
    R4Slot *ds = resolve_handle(data_h);
    char *path = handle_to_cstr(path_h);
    if (!path) return -1;
    int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    free(path);
    if (fd < 0) return -1;
    int rc = 0;
    if (ds->len > 0) {
        rc = write_all_fd(fd, ds->data, (size_t)ds->len);
    }
    if (close(fd) != 0) rc = -1;
    return rc == 0 ? 0 : -1;
}

int32_t r4_file_exists(int32_t path_h) {
    char *path = handle_to_cstr(path_h);
    if (!path) return 0;
    struct stat st;
    int ok = (stat(path, &st) == 0) ? 1 : 0;
    free(path);
    return ok;
}

int32_t r4_mkdir(int32_t path_h) {
    char *path = handle_to_cstr(path_h);
    if (!path) return -1;
    int rc = mkdir(path, 0755);
    free(path);
    return rc == 0 ? 0 : -1;
}

int32_t r4_clock_ms(void) {
    struct timespec now;
    if (clock_gettime(CLOCK_MONOTONIC, &now) != 0) return 0;
    int64_t sec = (int64_t)(now.tv_sec - g_start_ts.tv_sec);
    int64_t nsec = (int64_t)(now.tv_nsec - g_start_ts.tv_nsec);
    int64_t ms = sec * 1000LL + nsec / 1000000LL;
    if (ms < 0) ms = 0;
    return (int32_t)(ms & 0x7FFFFFFFLL);
}

int32_t r4_sleep_ms(int32_t ms) {
    if (ms < 0) r4_trap_safety();
    if (ms == 0) return 0;
    struct timespec req, rem;
    req.tv_sec = (time_t)(ms / 1000);
    req.tv_nsec = (long)(ms % 1000) * 1000000L;
    while (nanosleep(&req, &rem) < 0 && errno == EINTR) {
        req = rem;
    }
    return 0;
}

/* ============================================================================
 * 4. POSIX TCP Networking FFI
 * ============================================================================
 */

enum { R4_MAX_SOCKS = 1024 };
static int g_socks[R4_MAX_SOCKS];
static uint8_t g_sock_used[R4_MAX_SOCKS];

static int32_t sock_register(int os_fd) {
    for (int i = 1; i < R4_MAX_SOCKS; i++) {
        if (!g_sock_used[i]) {
            g_sock_used[i] = 1;
            g_socks[i] = os_fd;
            return (int32_t)i;
        }
    }
    close(os_fd);
    return -1;
}

static int sock_resolve(int32_t s) {
    if (s <= 0 || s >= R4_MAX_SOCKS || !g_sock_used[s]) return -1;
    return g_socks[s];
}

int32_t r4_tcp_listen(int32_t port) {
    if (port < 0 || port > 65535) return -1;
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) return -1;
    int yes = 1;
    (void)setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = htons((uint16_t)port);

    if (bind(fd, (struct sockaddr *)&addr, sizeof(addr)) != 0) {
        close(fd);
        return -1;
    }
    if (listen(fd, 16) != 0) {
        close(fd);
        return -1;
    }
    return sock_register(fd);
}

int32_t r4_tcp_local_port(int32_t s) {
    int fd = sock_resolve(s);
    if (fd < 0) return -1;
    struct sockaddr_in addr;
    socklen_t alen = sizeof(addr);
    memset(&addr, 0, sizeof(addr));
    if (getsockname(fd, (struct sockaddr *)&addr, &alen) != 0) return -1;
    return (int32_t)ntohs(addr.sin_port);
}

int32_t r4_tcp_accept(int32_t listen_s) {
    int fd = sock_resolve(listen_s);
    if (fd < 0) return -1;
    int cfd;
    do {
        cfd = accept(fd, NULL, NULL);
    } while (cfd < 0 && errno == EINTR);
    if (cfd < 0) return -1;
    return sock_register(cfd);
}

int32_t r4_tcp_connect_loopback(int32_t port) {
    if (port <= 0 || port > 65535) return -1;
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) return -1;
    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = htons((uint16_t)port);
    int rc;
    do {
        rc = connect(fd, (struct sockaddr *)&addr, sizeof(addr));
    } while (rc < 0 && errno == EINTR);
    if (rc != 0) {
        close(fd);
        return -1;
    }
    return sock_register(fd);
}

int32_t r4_tcp_send(int32_t s, int32_t data_h) {
    int fd = sock_resolve(s);
    R4Slot *ds = resolve_handle(data_h);
    if (fd < 0) return -1;
    size_t off = 0;
    while (off < (size_t)ds->len) {
        ssize_t n = send(fd, ds->data + off, (size_t)ds->len - off, MSG_NOSIGNAL);
        if (n < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        off += (size_t)n;
    }
    return (int32_t)off;
}

int32_t r4_tcp_recv(int32_t s, int32_t max_bytes) {
    if (max_bytes < 0) r4_trap_safety();
    int fd = sock_resolve(s);
    if (fd < 0) return -1;
    if (max_bytes == 0) return r4_alloc(0);
    if (max_bytes > 16777216) max_bytes = 16777216;
    uint8_t *tmp = (uint8_t *)malloc((size_t)max_bytes);
    if (!tmp) r4_trap_fatal();
    ssize_t n;
    do {
        n = recv(fd, tmp, (size_t)max_bytes, 0);
    } while (n < 0 && errno == EINTR);
    if (n < 0) {
        free(tmp);
        return -1;
    }
    int32_t h = r4_alloc((int32_t)n);
    if (n > 0) {
        R4Slot *ds = resolve_handle(h);
        memcpy(ds->data, tmp, (size_t)n);
    }
    free(tmp);
    return h;
}

int32_t r4_tcp_close(int32_t s) {
    int fd = sock_resolve(s);
    if (fd < 0) return -1;
    close(fd);
    g_sock_used[s] = 0;
    g_socks[s] = -1;
    return 0;
}

/* ============================================================================
 * 5. Audio (WAV PCM16) & RGBA Framebuffer / PPM / Optional SDL2 Probe FFI
 * ============================================================================
 */

static void put_u16le(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
}

static void put_u32le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
    p[2] = (uint8_t)((v >> 16) & 0xFFU);
    p[3] = (uint8_t)((v >> 24) & 0xFFU);
}

int32_t r4_wav_write_pcm16(int32_t path_h, int32_t samples_i32_h, int32_t sample_rate) {
    R4Slot *ss = resolve_handle(samples_i32_h);
    char *path = handle_to_cstr(path_h);
    if (!path) return -1;
    if (sample_rate <= 0 || sample_rate > 192000 || ss->len == 0 || (ss->len % 4U) != 0) {
        free(path);
        return -1;
    }

    uint32_t count = ss->len / 4U;
    uint32_t data_bytes = count * 2U;
    uint32_t total_bytes = 44U + data_bytes;
    uint8_t *out = (uint8_t *)malloc((size_t)total_bytes);
    if (!out) {
        free(path);
        r4_trap_fatal();
    }

    memcpy(out + 0, "RIFF", 4);
    put_u32le(out + 4, total_bytes - 8U);
    memcpy(out + 8, "WAVEfmt ", 8);
    put_u32le(out + 16, 16U);
    put_u16le(out + 20, 1U);
    put_u16le(out + 22, 1U);
    put_u32le(out + 24, (uint32_t)sample_rate);
    put_u32le(out + 28, (uint32_t)sample_rate * 2U);
    put_u16le(out + 32, 2U);
    put_u16le(out + 34, 16U);
    memcpy(out + 36, "data", 4);
    put_u32le(out + 40, data_bytes);

    for (uint32_t i = 0; i < count; i++) {
        uint32_t raw = 0;
        memcpy(&raw, ss->data + (size_t)i * 4U, 4);
        int32_t sv = (int32_t)raw;
        if (sv < -32768 || sv > 32767) {
            free(out);
            free(path);
            return -1;
        }
        put_u16le(out + 44U + (size_t)i * 2U, (uint16_t)(int16_t)sv);
    }

    int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    free(path);
    if (fd < 0) {
        free(out);
        return -1;
    }
    int rc = write_all_fd(fd, out, (size_t)total_bytes);
    if (close(fd) != 0) rc = -1;
    free(out);
    return rc == 0 ? 0 : -1;
}

static void fb_inspect(R4Slot *s, int32_t *out_w, int32_t *out_h) {
    if (s->len < 8U) r4_trap_safety();
    uint32_t rw = 0, rh = 0;
    memcpy(&rw, s->data + 0, 4);
    memcpy(&rh, s->data + 4, 4);
    int32_t w = (int32_t)rw;
    int32_t h = (int32_t)rh;
    if (w <= 0 || h <= 0 || w > 4096 || h > 4096) r4_trap_safety();
    uint64_t need = 8ULL + (uint64_t)(uint32_t)w * (uint64_t)(uint32_t)h * 4ULL;
    if ((uint64_t)s->len != need) r4_trap_safety();
    *out_w = w;
    *out_h = h;
}

int32_t r4_fb_create(int32_t w, int32_t h) {
    if (w <= 0 || h <= 0 || w > 4096 || h > 4096) r4_trap_safety();
    uint64_t bytes = 8ULL + (uint64_t)(uint32_t)w * (uint64_t)(uint32_t)h * 4ULL;
    if (bytes > 67108864ULL) r4_trap_safety();
    int32_t fb = r4_alloc((int32_t)bytes);
    R4Slot *s = resolve_handle(fb);
    uint32_t uw = (uint32_t)w;
    uint32_t uh = (uint32_t)h;
    memcpy(s->data + 0, &uw, 4);
    memcpy(s->data + 4, &uh, 4);
    return fb;
}

int32_t r4_fb_set_pixel(int32_t fb, int32_t x, int32_t y, int32_t rgba) {
    R4Slot *s = resolve_handle(fb);
    int32_t w = 0, h = 0;
    fb_inspect(s, &w, &h);
    if (x < 0 || x >= w || y < 0 || y >= h) r4_trap_safety();
    uint32_t px = (uint32_t)rgba;
    size_t off = 8U + ((size_t)(uint32_t)y * (size_t)(uint32_t)w + (size_t)(uint32_t)x) * 4U;
    memcpy(s->data + off, &px, 4);
    return 0;
}

int32_t r4_fb_get_pixel(int32_t fb, int32_t x, int32_t y) {
    R4Slot *s = resolve_handle(fb);
    int32_t w = 0, h = 0;
    fb_inspect(s, &w, &h);
    if (x < 0 || x >= w || y < 0 || y >= h) r4_trap_safety();
    uint32_t px = 0;
    size_t off = 8U + ((size_t)(uint32_t)y * (size_t)(uint32_t)w + (size_t)(uint32_t)x) * 4U;
    memcpy(&px, s->data + off, 4);
    return (int32_t)px;
}

int32_t r4_fb_fill_rect(int32_t fb, int32_t x, int32_t y, int32_t rw, int32_t rh, int32_t rgba) {
    R4Slot *s = resolve_handle(fb);
    int32_t w = 0, h = 0;
    fb_inspect(s, &w, &h);
    if (rw < 0 || rh < 0) r4_trap_safety();
    int64_t x0 = x < 0 ? 0 : x;
    int64_t y0 = y < 0 ? 0 : y;
    int64_t x1 = (int64_t)x + (int64_t)rw;
    int64_t y1 = (int64_t)y + (int64_t)rh;
    if (x1 > w) x1 = w;
    if (y1 > h) y1 = h;
    uint32_t px = (uint32_t)rgba;
    for (int64_t py = y0; py < y1; py++) {
        for (int64_t px_i = x0; px_i < x1; px_i++) {
            size_t off = 8U + ((size_t)py * (size_t)w + (size_t)px_i) * 4U;
            memcpy(s->data + off, &px, 4);
        }
    }
    return 0;
}

int32_t r4_fb_write_ppm(int32_t fb, int32_t path_h) {
    R4Slot *s = resolve_handle(fb);
    int32_t w = 0, h = 0;
    fb_inspect(s, &w, &h);
    char *path = handle_to_cstr(path_h);
    if (!path) return -1;

    char hdr[64];
    int hlen = snprintf(hdr, sizeof(hdr), "P6\n%d %d\n255\n", (int)w, (int)h);
    if (hlen <= 0 || hlen >= (int)sizeof(hdr)) {
        free(path);
        return -1;
    }

    size_t npix = (size_t)(uint32_t)w * (size_t)(uint32_t)h;
    size_t total = (size_t)hlen + npix * 3U;
    uint8_t *out = (uint8_t *)malloc(total);
    if (!out) {
        free(path);
        r4_trap_fatal();
    }
    memcpy(out, hdr, (size_t)hlen);
    uint8_t *dst = out + hlen;
    for (size_t i = 0; i < npix; i++) {
        uint32_t px = 0;
        memcpy(&px, s->data + 8U + i * 4U, 4);
        dst[i * 3U + 0] = (uint8_t)((px >> 24) & 0xFFU);
        dst[i * 3U + 1] = (uint8_t)((px >> 16) & 0xFFU);
        dst[i * 3U + 2] = (uint8_t)((px >> 8) & 0xFFU);
    }

    int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    free(path);
    if (fd < 0) {
        free(out);
        return -1;
    }
    int rc = write_all_fd(fd, out, total);
    if (close(fd) != 0) rc = -1;
    free(out);
    return rc == 0 ? 0 : -1;
}

int32_t r4_sdl_available(void) {
    void *lib = dlopen("libSDL2-2.0.so.0", RTLD_LAZY);
    if (lib) {
        dlclose(lib);
        return 1;
    }
    return 0;
}

/* ============================================================================
 * 6. Entrypoint Dispatch
 * ============================================================================
 */

extern int32_t runelle_stage4_entry(void) __attribute__((weak));
extern _Noreturn void runelle_start(void) __attribute__((weak));

int main(int argc, char **argv) {
    g_argc = argc;
    g_argv = argv;
    if (signal(SIGPIPE, SIG_IGN) == SIG_ERR) return 3;
    (void)clock_gettime(CLOCK_MONOTONIC, &g_start_ts);

    if (runelle_stage4_entry) {
        int32_t rc = runelle_stage4_entry();
        return (int)rc;
    }
    if (runelle_start) {
        runelle_start();
    }
    return 2;
}
