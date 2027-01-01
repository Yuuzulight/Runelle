#define _DEFAULT_SOURCE

#include <errno.h>
#include <inttypes.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#else
#include <sys/mman.h>
#include <unistd.h>
#endif

/* ============================================================================
 * Runelle Stage-6 Segmented Virtual Heap, Scope Tethering & Region Runtime
 *
 * Pure C11, zero external libraries (no libm, no JS, no Rust, no LLVM).
 * Compiles cleanly with -std=c11 -O2 -Wall -Wextra -Werror -Wpedantic.
 *
 * Deterministic trap codes:
 *   exit 2: invalid/null/stale handle, use-after-free, double-free, OOB,
 *           free/realloc while scope-tethered, geis violation, invalid region mark.
 *   exit 3: arithmetic overflow, div-by-zero, INT64_MIN / -1, OOM, fatal I/O.
 *
 * 64-bit generational handle layout:
 *   bits  0..39 (40 bits): slot index in [1 .. 67,108,863]
 *   bits 40..63 (24 bits): generation in [1 .. 16,777,215]
 *
 * 2-level demand-paged slot directory:
 *   1024 segments x 65,536 slots/segment = 67,108,864 addressable slots.
 *   Initial static footprint is 8 KiB (1024 segment pointers); segments allocate
 *   lazily on first use.
 *
 * Backing allocation policy:
 *   - cap >= 65,536 bytes: OS virtual memory (mmap / VirtualAlloc), NO 128 MiB cap.
 *   - cap <  65,536 bytes: calloc(), avoiding per-handle OS VMA limits
 *     (e.g. Linux vm.max_map_count = 65,530) when holding 200,000+ live handles.
 * ============================================================================
 */

static _Noreturn void r6_trap_safety(void) {
#ifdef _WIN32
    ExitProcess(2U);
#else
    _exit(2);
#endif
}

static _Noreturn void r6_trap_fatal(void) {
#ifdef _WIN32
    ExitProcess(3U);
#else
    _exit(3);
#endif
}

static uint8_t *os_vm_alloc(uint64_t bytes) {
    size_t sz = (size_t)bytes;
    if ((uint64_t)sz != bytes || sz == 0) r6_trap_fatal();
#ifdef _WIN32
    void *p = VirtualAlloc(NULL, sz, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE);
    if (!p) r6_trap_fatal();
    return (uint8_t *)p;
#else
    void *p = mmap(NULL, sz, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (p == MAP_FAILED) r6_trap_fatal();
    return (uint8_t *)p;
#endif
}

static void os_vm_free(uint8_t *ptr, uint64_t bytes) {
    if (!ptr) return;
#ifdef _WIN32
    (void)bytes;
    if (!VirtualFree(ptr, 0, MEM_RELEASE)) r6_trap_fatal();
#else
    if (munmap(ptr, (size_t)bytes) != 0) r6_trap_fatal();
#endif
}

/* ============================================================================
 * 1. 64-Bit Generational Segmented Handle Directory
 * ============================================================================
 */

static const uint64_t R6_SLOT_MASK      = (1ULL << 40) - 1ULL;
static const uint64_t R6_SLOT_BITS      = 40ULL;
static const uint32_t R6_GEN_MAX        = 0x00FFFFFFU;
static const uint64_t R6_SEG_SHIFT      = 16ULL;
static const uint64_t R6_SEG_SIZE       = 65536ULL;
static const uint64_t R6_SEG_MASK       = 65535ULL;
static const uint64_t R6_MAX_SEGS       = 1024ULL;
static const uint64_t R6_MAX_SLOTS      = 65536ULL * 1024ULL;
static const uint64_t R6_MMAP_THRESHOLD = 65536ULL;
static const uint64_t R6_PAGE_SIZE      = 4096ULL;

typedef struct {
    uint8_t  *data;
    uint64_t  len;
    uint64_t  cap;
    uint32_t  gen;
    uint16_t  tether_cnt;
    uint8_t   alive;
    uint8_t   via_mmap;
} R6Slot;

static R6Slot   *g_segs[1024];
static uint64_t  g_slot_next = 1ULL; /* slot 0 permanently invalid */

static uint64_t *g_free_slots = NULL;
static uint64_t  g_free_count = 0ULL;
static uint64_t  g_free_cap   = 0ULL;

static uint64_t  g_live_bytes   = 0ULL;
static uint64_t  g_live_handles = 0ULL;
static uint64_t  g_alloc_count  = 0ULL;

static uint64_t round_up_page(uint64_t bytes) {
    uint64_t rem = bytes & (R6_PAGE_SIZE - 1ULL);
    if (rem == 0ULL) return bytes;
    if (bytes > UINT64_MAX - (R6_PAGE_SIZE - rem)) r6_trap_fatal();
    return bytes + (R6_PAGE_SIZE - rem);
}

static uint8_t *backing_alloc(uint64_t raw_cap, uint64_t *out_cap, uint8_t *out_mmap) {
    if (raw_cap >= R6_MMAP_THRESHOLD) {
        uint64_t pcap = round_up_page(raw_cap);
        uint8_t *p = os_vm_alloc(pcap);
        *out_cap = pcap;
        *out_mmap = 1U;
        return p;
    }
    size_t sz = (size_t)(raw_cap ? raw_cap : 1ULL);
    uint8_t *p = (uint8_t *)calloc(1U, sz);
    if (!p) r6_trap_fatal();
    *out_cap = (uint64_t)sz;
    *out_mmap = 0U;
    return p;
}

static void backing_free(uint8_t *p, uint64_t cap, uint8_t via_mmap) {
    if (!p) return;
    if (via_mmap) {
        os_vm_free(p, cap);
    } else {
        free(p);
    }
}

static R6Slot *slot_ptr_unchecked(uint64_t slot_idx) {
    uint64_t seg = slot_idx >> R6_SEG_SHIFT;
    uint64_t off = slot_idx & R6_SEG_MASK;
    if (seg >= R6_MAX_SEGS || !g_segs[seg]) return NULL;
    return &g_segs[seg][off];
}

static R6Slot *slot_ensure(uint64_t slot_idx) {
    uint64_t seg = slot_idx >> R6_SEG_SHIFT;
    uint64_t off = slot_idx & R6_SEG_MASK;
    if (seg >= R6_MAX_SEGS) r6_trap_fatal();
    if (!g_segs[seg]) {
        R6Slot *arr = (R6Slot *)calloc((size_t)R6_SEG_SIZE, sizeof(R6Slot));
        if (!arr) r6_trap_fatal();
        g_segs[seg] = arr;
    }
    return &g_segs[seg][off];
}

static void free_push(uint64_t slot_idx) {
    if (g_free_count == g_free_cap) {
        uint64_t ncap = g_free_cap ? g_free_cap * 2ULL : 4096ULL;
        if (ncap < g_free_cap || ncap > R6_MAX_SLOTS) r6_trap_fatal();
        uint64_t *nf = (uint64_t *)realloc(g_free_slots, (size_t)ncap * sizeof(uint64_t));
        if (!nf) r6_trap_fatal();
        g_free_slots = nf;
        g_free_cap = ncap;
    }
    g_free_slots[g_free_count++] = slot_idx;
}

static R6Slot *resolve_handle(uint64_t h, uint64_t *out_slot) {
    if (h == 0ULL) r6_trap_safety();
    uint64_t slot_idx = h & R6_SLOT_MASK;
    uint64_t gen64 = h >> R6_SLOT_BITS;
    if (slot_idx == 0ULL || slot_idx >= g_slot_next || gen64 == 0ULL || gen64 > (uint64_t)R6_GEN_MAX) {
        r6_trap_safety();
    }
    R6Slot *s = slot_ptr_unchecked(slot_idx);
    if (!s || !s->alive || (uint64_t)s->gen != gen64) {
        r6_trap_safety();
    }
    if (out_slot) *out_slot = slot_idx;
    return s;
}

uint64_t r6_alloc(uint64_t bytes) {
    uint64_t slot_idx;
    R6Slot *s;
    if (g_free_count > 0ULL) {
        slot_idx = g_free_slots[--g_free_count];
        s = slot_ptr_unchecked(slot_idx);
        if (!s) r6_trap_fatal();
        if (s->gen == 0U) s->gen = 1U;
    } else {
        if (g_slot_next >= R6_MAX_SLOTS) r6_trap_fatal();
        slot_idx = g_slot_next++;
        s = slot_ensure(slot_idx);
        s->gen = 1U;
    }

    uint64_t cap = 0ULL;
    uint8_t via_mmap = 0U;
    uint8_t *mem = backing_alloc(bytes ? bytes : 1ULL, &cap, &via_mmap);

    s->data = mem;
    s->len = bytes;
    s->cap = cap;
    s->tether_cnt = 0U;
    s->alive = 1U;
    s->via_mmap = via_mmap;

    g_live_bytes += cap;
    g_live_handles++;
    g_alloc_count++;

    return (((uint64_t)s->gen) << R6_SLOT_BITS) | slot_idx;
}

uint64_t r6_realloc(uint64_t h, uint64_t new_bytes) {
    R6Slot *s = resolve_handle(h, NULL);
    if (s->tether_cnt > 0U) r6_trap_safety();

    uint64_t need = new_bytes ? new_bytes : 1ULL;
    if (need > s->cap) {
        uint64_t new_cap = 0ULL;
        uint8_t new_mmap = 0U;
        uint8_t *nm = NULL;
        if (!s->via_mmap && need < R6_MMAP_THRESHOLD) {
            nm = (uint8_t *)realloc(s->data, (size_t)need);
            if (!nm) r6_trap_fatal();
            if (need > s->len) {
                memset(nm + s->len, 0, (size_t)(need - s->len));
            }
            new_cap = need;
            new_mmap = 0U;
        } else {
            nm = backing_alloc(need, &new_cap, &new_mmap);
            if (s->len > 0ULL) {
                memcpy(nm, s->data, (size_t)s->len);
            }
            backing_free(s->data, s->cap, s->via_mmap);
        }
        g_live_bytes = (g_live_bytes - s->cap) + new_cap;
        s->data = nm;
        s->cap = new_cap;
        s->via_mmap = new_mmap;
    } else if (new_bytes > s->len) {
        memset(s->data + s->len, 0, (size_t)(new_bytes - s->len));
    }
    s->len = new_bytes;
    return h;
}

int64_t r6_free(uint64_t h) {
    uint64_t slot_idx = 0ULL;
    R6Slot *s = resolve_handle(h, &slot_idx);
    if (s->tether_cnt > 0U) r6_trap_safety();

    backing_free(s->data, s->cap, s->via_mmap);
    g_live_bytes -= s->cap;
    g_live_handles--;

    s->data = NULL;
    s->len = 0ULL;
    s->cap = 0ULL;
    s->alive = 0U;
    s->via_mmap = 0U;
    s->tether_cnt = 0U;
    s->gen = (s->gen >= R6_GEN_MAX) ? 1U : (s->gen + 1U);
    free_push(slot_idx);
    return 0;
}

uint64_t r6_len(uint64_t h) {
    return resolve_handle(h, NULL)->len;
}

int64_t r6_get8(uint64_t h, uint64_t idx) {
    R6Slot *s = resolve_handle(h, NULL);
    if (idx >= s->len) r6_trap_safety();
    return (int64_t)s->data[idx];
}

int64_t r6_set8(uint64_t h, uint64_t idx, int64_t v) {
    R6Slot *s = resolve_handle(h, NULL);
    if (idx >= s->len) r6_trap_safety();
    s->data[idx] = (uint8_t)((uint64_t)v & 0xFFULL);
    return 0;
}

int64_t r6_get64(uint64_t h, uint64_t idx) {
    R6Slot *s = resolve_handle(h, NULL);
    if (idx > (UINT64_MAX - 8ULL) / 8ULL) r6_trap_safety();
    uint64_t off = idx * 8ULL;
    if (off + 8ULL > s->len) r6_trap_safety();
    uint64_t raw = 0ULL;
    memcpy(&raw, s->data + off, 8U);
    return (int64_t)raw;
}

int64_t r6_set64(uint64_t h, uint64_t idx, int64_t v) {
    R6Slot *s = resolve_handle(h, NULL);
    if (idx > (UINT64_MAX - 8ULL) / 8ULL) r6_trap_safety();
    uint64_t off = idx * 8ULL;
    if (off + 8ULL > s->len) r6_trap_safety();
    uint64_t raw = (uint64_t)v;
    memcpy(s->data + off, &raw, 8U);
    return 0;
}

double r6_getf64(uint64_t h, uint64_t idx) {
    int64_t bits = r6_get64(h, idx);
    double out = 0.0;
    uint64_t u = (uint64_t)bits;
    memcpy(&out, &u, 8U);
    return out;
}

int64_t r6_setf64(uint64_t h, uint64_t idx, double v) {
    uint64_t u = 0ULL;
    memcpy(&u, &v, 8U);
    return r6_set64(h, idx, (int64_t)u);
}

/* ============================================================================
 * 2. Scope Tethering (Pinned Base Pointer; Free/Realloc Traps With exit 2)
 * ============================================================================
 */

uint8_t *r6_tether_enter(uint64_t h, uint64_t *out_len) {
    R6Slot *s = resolve_handle(h, NULL);
    if (s->tether_cnt == UINT16_MAX) r6_trap_safety();
    s->tether_cnt++;
    if (out_len) *out_len = s->len;
    return s->data;
}

int64_t r6_tether_exit(uint64_t h) {
    R6Slot *s = resolve_handle(h, NULL);
    if (s->tether_cnt == 0U) r6_trap_safety();
    s->tether_cnt--;
    return 0;
}

/* ============================================================================
 * 3. Bump-Pointer Scratch Region Frames (1 MiB Virtual-Memory Slabs)
 *    Does NOT consume handle slots and does NOT increment g_alloc_count.
 * ============================================================================
 */

static const uint64_t R6_REGION_SLAB_BYTES = 1048576ULL; /* 1 MiB */

typedef struct R6RegionSlab {
    uint8_t             *mem;
    uint64_t             cap;
    struct R6RegionSlab *prev;
} R6RegionSlab;

static R6RegionSlab *g_reg_cur    = NULL;
static uint64_t      g_reg_off    = 0ULL;
static uint64_t      g_reg_depth  = 0ULL;
static uint64_t      g_reg_slab_n = 0ULL;

typedef struct {
    R6RegionSlab *slab;
    uint64_t      off;
    uint64_t      depth;
} R6RegionMark;

static R6RegionMark *g_reg_marks     = NULL;
static uint64_t      g_reg_marks_len = 0ULL;
static uint64_t      g_reg_marks_cap = 0ULL;

uint64_t r6_region_enter(void) {
    if (g_reg_marks_len == g_reg_marks_cap) {
        uint64_t ncap = g_reg_marks_cap ? g_reg_marks_cap * 2ULL : 64ULL;
        R6RegionMark *nm = (R6RegionMark *)realloc(g_reg_marks, (size_t)ncap * sizeof(R6RegionMark));
        if (!nm) r6_trap_fatal();
        g_reg_marks = nm;
        g_reg_marks_cap = ncap;
    }
    uint64_t mark_id = ++g_reg_depth;
    g_reg_marks[g_reg_marks_len].slab = g_reg_cur;
    g_reg_marks[g_reg_marks_len].off = g_reg_off;
    g_reg_marks[g_reg_marks_len].depth = mark_id;
    g_reg_marks_len++;
    return mark_id;
}

uint8_t *r6_region_alloc(uint64_t bytes) {
    uint64_t aligned = (bytes + 7ULL) & ~7ULL;
    if (aligned < bytes) r6_trap_fatal();
    if (aligned == 0ULL) aligned = 8ULL;

    if (!g_reg_cur || g_reg_off + aligned > g_reg_cur->cap || g_reg_off + aligned < g_reg_off) {
        uint64_t slab_cap = aligned > R6_REGION_SLAB_BYTES ? round_up_page(aligned) : R6_REGION_SLAB_BYTES;
        uint8_t *mem = os_vm_alloc(slab_cap);
        R6RegionSlab *slab = (R6RegionSlab *)malloc(sizeof(R6RegionSlab));
        if (!slab) r6_trap_fatal();
        slab->mem = mem;
        slab->cap = slab_cap;
        slab->prev = g_reg_cur;
        g_reg_cur = slab;
        g_reg_off = 0ULL;
        g_reg_slab_n++;
    }

    uint8_t *out = g_reg_cur->mem + g_reg_off;
    g_reg_off += aligned;
    return out;
}

int64_t r6_region_exit(uint64_t mark) {
    if (g_reg_marks_len == 0ULL || g_reg_marks[g_reg_marks_len - 1ULL].depth != mark) {
        r6_trap_safety();
    }
    R6RegionMark m = g_reg_marks[--g_reg_marks_len];
    while (g_reg_cur != m.slab) {
        R6RegionSlab *prev = g_reg_cur->prev;
        os_vm_free(g_reg_cur->mem, g_reg_cur->cap);
        free(g_reg_cur);
        g_reg_cur = prev;
        g_reg_slab_n--;
    }
    g_reg_off = m.off;
    return 0;
}

/* ============================================================================
 * 4. Telemetry, I/O & Bit-Cast Helpers
 * ============================================================================
 */

uint64_t r6_vheap_live_bytes(void) {
    return g_live_bytes;
}

uint64_t r6_vheap_live_handles(void) {
    return g_live_handles;
}

uint64_t r6_vheap_alloc_count(void) {
    return g_alloc_count;
}

static int write_all(int fd, const char *buf, size_t len) {
#ifdef _WIN32
    (void)fd;
    return fwrite(buf, 1U, len, stdout) == len ? 0 : -1;
#else
    size_t off = 0U;
    while (off < len) {
        ssize_t n = write(fd, buf + off, len - off);
        if (n < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        off += (size_t)n;
    }
    return 0;
#endif
}

int64_t r6_write_byte(int64_t b) {
    if (b < 0 || b > 255) r6_trap_safety();
    char ch = (char)(unsigned char)b;
#ifdef _WIN32
    if (write_all(1, &ch, 1U) != 0) r6_trap_fatal();
#else
    if (write_all(STDOUT_FILENO, &ch, 1U) != 0) r6_trap_fatal();
#endif
    return 0;
}

int64_t r6_print_u64(uint64_t v) {
    char buf[32];
    int n = snprintf(buf, sizeof(buf), "%" PRIu64 "\n", v);
    if (n <= 0 || (size_t)n >= sizeof(buf)) r6_trap_fatal();
#ifdef _WIN32
    if (write_all(1, buf, (size_t)n) != 0) r6_trap_fatal();
#else
    if (write_all(STDOUT_FILENO, buf, (size_t)n) != 0) r6_trap_fatal();
#endif
    return 0;
}

int64_t r6_print_i64(int64_t v) {
    char buf[32];
    int n = snprintf(buf, sizeof(buf), "%" PRId64 "\n", v);
    if (n <= 0 || (size_t)n >= sizeof(buf)) r6_trap_fatal();
#ifdef _WIN32
    if (write_all(1, buf, (size_t)n) != 0) r6_trap_fatal();
#else
    if (write_all(STDOUT_FILENO, buf, (size_t)n) != 0) r6_trap_fatal();
#endif
    return 0;
}

uint64_t r6_f64_to_bits(double v) {
    uint64_t u = 0ULL;
    memcpy(&u, &v, 8U);
    return u;
}

double r6_bits_to_f64(uint64_t bits) {
    double v = 0.0;
    memcpy(&v, &bits, 8U);
    return v;
}

/* ============================================================================
 * 5. Weak Entrypoint Dispatch (for Stage-6 compiled executables)
 * ============================================================================
 */

#if !defined(_WIN32)
extern int64_t runelle_stage6_entry(void) __attribute__((weak));

int main(void) {
    if (signal(SIGPIPE, SIG_IGN) == SIG_ERR) return 3;
    if (runelle_stage6_entry) {
        int64_t rc = runelle_stage6_entry();
        return (int)(rc & 0xFF);
    }
    return 2;
}
#endif
