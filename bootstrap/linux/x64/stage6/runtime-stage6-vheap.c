#if defined(_WIN32)
#define _CRT_SECURE_NO_WARNINGS
#endif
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
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <time.h>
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
    if (fwrite(buf, 1U, len, stdout) != len) return -1;
    fflush(stdout);
    return 0;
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
 * 5. Stage-6b CLI, File/Stream I/O, 32-bit Accessors, Root & Service Stack
 * ============================================================================
 */

static int    g_r6_argc = 0;
static char **g_r6_argv = NULL;

int64_t r6_argc(void) {
    return (int64_t)g_r6_argc;
}

uint64_t r6_argv(int64_t i) {
    if (i < 0 || i >= (int64_t)g_r6_argc || !g_r6_argv) r6_trap_safety();
    const char *s = g_r6_argv[i];
    size_t len = strlen(s);
    uint64_t h = r6_alloc((uint64_t)len);
    if (len > 0U) {
        R6Slot *sl = resolve_handle(h, NULL);
        memcpy(sl->data, s, len);
    }
    return h;
}

static char *r6_handle_to_cstr(uint64_t h) {
    R6Slot *s = resolve_handle(h, NULL);
    for (uint64_t i = 0ULL; i < s->len; i++) {
        if (s->data[i] == 0U) return NULL;
    }
    char *out = (char *)malloc((size_t)s->len + 1U);
    if (!out) r6_trap_fatal();
    if (s->len > 0ULL) memcpy(out, s->data, (size_t)s->len);
    out[s->len] = '\0';
    return out;
}

uint64_t r6_file_read(uint64_t path_h) {
    char *path = r6_handle_to_cstr(path_h);
    if (!path) return 0ULL;
#ifdef _WIN32
    FILE *fp = fopen(path, "rb");
    free(path);
    if (!fp) return 0ULL;
    size_t cap = 4096U;
    uint8_t *buf = (uint8_t *)malloc(cap);
    if (!buf) { fclose(fp); r6_trap_fatal(); }
    size_t total = 0U;
    for (;;) {
        if (total == cap) {
            size_t ncap = cap * 2U;
            if (ncap < cap) { free(buf); fclose(fp); r6_trap_fatal(); }
            uint8_t *nb = (uint8_t *)realloc(buf, ncap);
            if (!nb) { free(buf); fclose(fp); r6_trap_fatal(); }
            buf = nb;
            cap = ncap;
        }
        size_t n = fread(buf + total, 1U, cap - total, fp);
        total += n;
        if (n == 0U) {
            if (ferror(fp)) { free(buf); fclose(fp); return 0ULL; }
            break;
        }
    }
    fclose(fp);
#else
    int fd = open(path, O_RDONLY);
    free(path);
    if (fd < 0) return 0ULL;
    struct stat st;
    size_t cap = 4096U;
    if (fstat(fd, &st) == 0 && st.st_size > 0 && st.st_size <= (off_t)(1ULL << 30)) {
        cap = (size_t)st.st_size;
    }
    uint8_t *buf = (uint8_t *)malloc(cap ? cap : 1U);
    if (!buf) { close(fd); r6_trap_fatal(); }
    size_t total = 0U;
    for (;;) {
        if (total == cap) {
            size_t ncap = cap * 2U;
            if (ncap < cap) { free(buf); close(fd); r6_trap_fatal(); }
            uint8_t *nb = (uint8_t *)realloc(buf, ncap);
            if (!nb) { free(buf); close(fd); r6_trap_fatal(); }
            buf = nb;
            cap = ncap;
        }
        ssize_t n = read(fd, buf + total, cap - total);
        if (n < 0) {
            if (errno == EINTR) continue;
            free(buf);
            close(fd);
            return 0ULL;
        }
        if (n == 0) break;
        total += (size_t)n;
    }
    close(fd);
#endif
    uint64_t h = r6_alloc((uint64_t)total);
    if (total > 0U) {
        R6Slot *sl = resolve_handle(h, NULL);
        memcpy(sl->data, buf, total);
    }
    free(buf);
    return h;
}

int64_t r6_file_write(uint64_t path_h, uint64_t data_h) {
    R6Slot *ds = resolve_handle(data_h, NULL);
    char *path = r6_handle_to_cstr(path_h);
    if (!path) return -1;
#ifdef _WIN32
    FILE *fp = fopen(path, "wb");
    free(path);
    if (!fp) return -1;
    int rc = 0;
    if (ds->len > 0ULL && fwrite(ds->data, 1U, (size_t)ds->len, fp) != (size_t)ds->len) rc = -1;
    if (fclose(fp) != 0) rc = -1;
    return rc;
#else
    int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    free(path);
    if (fd < 0) return -1;
    int rc = 0;
    if (ds->len > 0ULL) {
        rc = write_all(fd, (const char *)ds->data, (size_t)ds->len);
    }
    if (close(fd) != 0) rc = -1;
    return rc == 0 ? 0 : -1;
#endif
}

int64_t r6_read_byte(void) {
#ifdef _WIN32
    int ch = fgetc(stdin);
    return ch == EOF ? -1 : (int64_t)(unsigned char)ch;
#else
    unsigned char ch = 0U;
    for (;;) {
        ssize_t n = read(STDIN_FILENO, &ch, 1U);
        if (n < 0) {
            if (errno == EINTR) continue;
            r6_trap_fatal();
        }
        return n == 0 ? -1 : (int64_t)ch;
    }
#endif
}

int64_t r6_write_handle(uint64_t data_h) {
    R6Slot *ds = resolve_handle(data_h, NULL);
    if (ds->len == 0ULL) return 0;
#ifdef _WIN32
    if (write_all(1, (const char *)ds->data, (size_t)ds->len) != 0) r6_trap_fatal();
#else
    if (write_all(STDOUT_FILENO, (const char *)ds->data, (size_t)ds->len) != 0) r6_trap_fatal();
#endif
    return (int64_t)ds->len;
}

int64_t r6_get32(uint64_t h, uint64_t idx) {
    R6Slot *s = resolve_handle(h, NULL);
    if (idx > (UINT64_MAX - 4ULL) / 4ULL) r6_trap_safety();
    uint64_t off = idx * 4ULL;
    if (off + 4ULL > s->len) r6_trap_safety();
    uint32_t raw = 0U;
    memcpy(&raw, s->data + off, 4U);
    return (int64_t)(int32_t)raw;
}

int64_t r6_set32(uint64_t h, uint64_t idx, int64_t v) {
    R6Slot *s = resolve_handle(h, NULL);
    if (idx > (UINT64_MAX - 4ULL) / 4ULL) r6_trap_safety();
    uint64_t off = idx * 4ULL;
    if (off + 4ULL > s->len) r6_trap_safety();
    uint32_t raw = (uint32_t)(uint64_t)v;
    memcpy(s->data + off, &raw, 4U);
    return 0;
}

int64_t r6_abort(int64_t code) {
#ifdef _WIN32
    ExitProcess((UINT)(code ? code : 1));
#else
    _exit(code ? (int)code : 1);
#endif
}

uint64_t r6_clock_ns(void) {
#ifdef _WIN32
    LARGE_INTEGER freq, ctr;
    if (!QueryPerformanceFrequency(&freq) || !QueryPerformanceCounter(&ctr) || freq.QuadPart <= 0) {
        return 0ULL;
    }
    return (uint64_t)(((double)ctr.QuadPart / (double)freq.QuadPart) * 1e9);
#else
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0) return 0ULL;
    return (uint64_t)ts.tv_sec * 1000000000ULL + (uint64_t)ts.tv_nsec;
#endif
}

/* Dynamic generational state root (zero fixed global array!) */
static uint64_t g_root_h = 0ULL;

int64_t r6_root_set(uint64_t h) {
    (void)resolve_handle(h, NULL);
    g_root_h = h;
    return 0;
}

uint64_t r6_root_get(void) {
    if (g_root_h == 0ULL) r6_trap_safety();
    (void)resolve_handle(g_root_h, NULL);
    return g_root_h;
}

int64_t r6_sget(uint64_t idx) {
    if (g_root_h == 0ULL) r6_trap_safety();
    return r6_get64(g_root_h, idx);
}

int64_t r6_sput(uint64_t idx, int64_t v) {
    if (g_root_h == 0ULL) r6_trap_safety();
    return r6_set64(g_root_h, idx, v);
}

/* Lexical service / effect handler stack (zero heap alloc telemetry impact) */
enum { R6_SVC_SLOTS = 256 };

typedef struct {
    uint16_t slot;
    uint64_t prev;
} R6SvcUndo;

static uint64_t   g_svc_cur[R6_SVC_SLOTS];
static R6SvcUndo *g_svc_stk = NULL;
static uint64_t   g_svc_len = 0ULL;
static uint64_t   g_svc_cap = 0ULL;

int64_t r6_svc_push(uint64_t slot_id, uint64_t fn_ptr) {
    if (slot_id >= (uint64_t)R6_SVC_SLOTS || fn_ptr == 0ULL) r6_trap_safety();
    if (g_svc_len == g_svc_cap) {
        uint64_t ncap = g_svc_cap ? g_svc_cap * 2ULL : 64ULL;
        R6SvcUndo *ns = (R6SvcUndo *)realloc(g_svc_stk, (size_t)ncap * sizeof(R6SvcUndo));
        if (!ns) r6_trap_fatal();
        g_svc_stk = ns;
        g_svc_cap = ncap;
    }
    g_svc_stk[g_svc_len].slot = (uint16_t)slot_id;
    g_svc_stk[g_svc_len].prev = g_svc_cur[slot_id];
    g_svc_len++;
    g_svc_cur[slot_id] = fn_ptr;
    return 0;
}

int64_t r6_svc_pop(uint64_t slot_id) {
    if (slot_id >= (uint64_t)R6_SVC_SLOTS || g_svc_len == 0ULL) r6_trap_safety();
    R6SvcUndo u = g_svc_stk[g_svc_len - 1ULL];
    if ((uint64_t)u.slot != slot_id) r6_trap_safety();
    g_svc_len--;
    g_svc_cur[slot_id] = u.prev;
    return 0;
}

uint64_t r6_svc_get(uint64_t slot_id) {
    if (slot_id >= (uint64_t)R6_SVC_SLOTS) r6_trap_safety();
    uint64_t fp = g_svc_cur[slot_id];
    if (fp == 0ULL) r6_trap_safety();
    return fp;
}

/* ============================================================================
 * 5b. Stage-6c String, Tether Pointer, Region & f32 Helpers
 * ============================================================================
 */

uint64_t r6_str_from_ro(uint64_t ptr_u64, uint64_t len) {
    uint64_t h = r6_alloc(len);
    if (len > 0ULL) {
        R6Slot *sl = resolve_handle(h, NULL);
        const uint8_t *src = (const uint8_t *)(uintptr_t)ptr_u64;
        memcpy(sl->data, src, (size_t)len);
    }
    return h;
}

int64_t r6_str_eq(uint64_t a_h, uint64_t b_h) {
    R6Slot *a = resolve_handle(a_h, NULL);
    R6Slot *b = resolve_handle(b_h, NULL);
    if (a->len != b->len) return 0;
    if (a->len == 0ULL) return 1;
    return memcmp(a->data, b->data, (size_t)a->len) == 0 ? 1 : 0;
}

uint64_t r6_str_concat(uint64_t a_h, uint64_t b_h) {
    R6Slot *a = resolve_handle(a_h, NULL);
    R6Slot *b = resolve_handle(b_h, NULL);
    uint64_t alen = a->len;
    uint64_t blen = b->len;
    const uint8_t *aptr = a->data;
    const uint8_t *bptr = b->data;
    if (alen > UINT64_MAX - blen) r6_trap_fatal();
    uint64_t total = alen + blen;
    uint64_t out_h = r6_alloc(total);
    R6Slot *dst = resolve_handle(out_h, NULL);
    if (alen > 0ULL) memcpy(dst->data, aptr, (size_t)alen);
    if (blen > 0ULL) memcpy(dst->data + alen, bptr, (size_t)blen);
    return out_h;
}

int64_t r6_print_str(uint64_t h) {
    R6Slot *s = resolve_handle(h, NULL);
#ifdef _WIN32
    if (s->len > 0ULL && write_all(1, (const char *)s->data, (size_t)s->len) != 0) r6_trap_fatal();
    if (write_all(1, "\n", 1U) != 0) r6_trap_fatal();
#else
    if (s->len > 0ULL && write_all(STDOUT_FILENO, (const char *)s->data, (size_t)s->len) != 0) r6_trap_fatal();
    if (write_all(STDOUT_FILENO, "\n", 1U) != 0) r6_trap_fatal();
#endif
    return 0;
}

uint64_t r6_tether_ptr(uint64_t h) {
    uint8_t *p = r6_tether_enter(h, NULL);
    return (uint64_t)(uintptr_t)p;
}

uint64_t r6_region_alloc_u64(uint64_t bytes) {
    uint8_t *p = r6_region_alloc(bytes);
    return (uint64_t)(uintptr_t)p;
}

float r6_getf32(uint64_t h, uint64_t idx) {
    int64_t bits = r6_get32(h, idx);
    uint32_t u = (uint32_t)(uint64_t)bits;
    float out = 0.0f;
    memcpy(&out, &u, 4U);
    return out;
}

int64_t r6_setf32(uint64_t h, uint64_t idx, float v) {
    uint32_t u = 0U;
    memcpy(&u, &v, 4U);
    return r6_set32(h, idx, (int64_t)(int32_t)u);
}

/* ============================================================================
 * 6. Weak Entrypoint Dispatch (for Stage-6 compiled executables)
 * ============================================================================
 */

#if !defined(R6_NO_MAIN)
#if defined(_WIN32)
extern int64_t runelle_stage6_entry(void);

int main(int argc, char **argv) {
    g_r6_argc = argc;
    g_r6_argv = argv;
    int64_t rc = runelle_stage6_entry();
    fflush(stdout);
    return (int)(rc & 0xFF);
}
#elif defined(__APPLE__)
extern int64_t runelle_stage6_entry(void);

int main(int argc, char **argv) {
    g_r6_argc = argc;
    g_r6_argv = argv;
    if (signal(SIGPIPE, SIG_IGN) == SIG_ERR) return 3;
    int64_t rc = runelle_stage6_entry();
    return (int)(rc & 0xFF);
}
#else
extern int64_t runelle_stage6_entry(void) __attribute__((weak));

int main(int argc, char **argv) {
    g_r6_argc = argc;
    g_r6_argv = argv;
    if (signal(SIGPIPE, SIG_IGN) == SIG_ERR) return 3;
    if (runelle_stage6_entry) {
        int64_t rc = runelle_stage6_entry();
        return (int)(rc & 0xFF);
    }
    return 2;
}
#endif
#endif
