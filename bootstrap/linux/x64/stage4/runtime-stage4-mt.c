#if defined(_WIN32)
#define _CRT_SECURE_NO_WARNINGS
#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <direct.h>
#include <errno.h>
#include <fcntl.h>
#include <io.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#ifdef _MSC_VER
#pragma comment(lib, "ws2_32.lib")
#endif
#else
#if defined(__APPLE__)
#define _DARWIN_C_SOURCE
#else
#define _POSIX_C_SOURCE 200809L
#endif
#include <arpa/inet.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <pthread.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <time.h>
#include <unistd.h>
#endif

/* ============================================================================
 * Runelle Stage-5 Portable Thread-Safe Sharded Managed Heap Runtime
 *
 * Pure C11 portable across:
 *   - Linux x86-64 (gcc/clang, glibc 2.34+ libc.so.6 only, no -lpthread)
 *   - Linux ARM64  (gcc/clang, AArch64 ELF64)
 *   - macOS ARM64  (Apple clang, Apple Silicon Mach-O)
 *   - Windows x64  (MSVC cl.exe /std:c11 /W4 /WX + Winsock2 ws2_32.lib)
 *
 * Implements the full `runtime-stage4-portable.c` symbol surface with a
 * 64-shard generation-checked thread-safe managed heap:
 *   - Handle layout (strictly positive 31-bit signed int32_t):
 *       bits  0..10 (11 bits): local_slot in [0 .. 2047] (slot 0 in shard 0 invalid)
 *       bits 11..16 ( 6 bits): shard index in [0 .. 63]
 *       bits 17..30 (14 bits): generation in [1 .. 16383]
 *       bit  31              : 0
 *   - Combined 17-bit slot = (shard << 11) | local_slot (64 * 2048 = 131072 slots).
 *   - Preferred shard per thread = (tid_hash & 63); falls back to other shards
 *     if preferred shard is full.
 *   - Any thread can read/write/realloc/free any handle via its owning shard lock.
 *   - Multi-handle `r4_copy` acquires shard locks in canonical ascending order
 *     to guarantee deadlock freedom.
 *   - Global 128 MiB heap cap enforced lock-free via atomic CAS.
 *
 * Deterministic trap codes:
 *   exit 2: bounds error, invalid/null handle, use-after-free, double-free,
 *           geis contract violation, invalid argument / recursion limit.
 *   exit 3: arithmetic overflow, div-by-zero, INT_MIN / -1, fatal I/O / OOM.
 * ============================================================================
 */

#if defined(_MSC_VER)
#define R4M_NORETURN __declspec(noreturn)
#define R4M_TLS      __declspec(thread)
#else
#define R4M_NORETURN _Noreturn
#define R4M_TLS      _Thread_local
#endif

static R4M_NORETURN void r4_trap_safety(void) {
    _exit(2);
}

static R4M_NORETURN void r4_trap_fatal(void) {
    _exit(3);
}

/* ============================================================================
 * Platform Lock, Atomic & Thread-ID Helpers
 * ============================================================================
 */

#if defined(_WIN32)

typedef SRWLOCK         r4m_lock_t;
typedef volatile LONG64 r4m_atomic_u64_t;
typedef volatile LONG64 r4m_atomic_i64_t;

#define R4M_LOCK_INITIALIZER SRWLOCK_INIT

static void r4m_lock_acquire(r4m_lock_t *l) {
    AcquireSRWLockExclusive(l);
}

static void r4m_lock_release(r4m_lock_t *l) {
    ReleaseSRWLockExclusive(l);
}

static uint64_t r4m_atomic_load_u64(r4m_atomic_u64_t *a) {
    return (uint64_t)InterlockedCompareExchange64(a, 0, 0);
}

static int r4m_atomic_cas_u64(r4m_atomic_u64_t *a, uint64_t *expected, uint64_t desired) {
    LONG64 exp = (LONG64)(*expected);
    LONG64 prev = InterlockedCompareExchange64(a, (LONG64)desired, exp);
    if (prev == exp) return 1;
    *expected = (uint64_t)prev;
    return 0;
}

static uint64_t r4m_atomic_sub_u64(r4m_atomic_u64_t *a, uint64_t delta) {
    return (uint64_t)InterlockedExchangeAdd64(a, -(LONG64)delta);
}

static r4m_atomic_i64_t g_next_thread_seq = 0;

static uint32_t r4m_next_thread_hash(void) {
    uint64_t seq = (uint64_t)(InterlockedIncrement64(&g_next_thread_seq) - 1);
    uint64_t tid = (uint64_t)GetCurrentThreadId();
    uint64_t mix = seq ^ (tid >> 16);
    return (uint32_t)(mix & 63U);
}

#else

typedef pthread_mutex_t  r4m_lock_t;
typedef _Atomic uint64_t r4m_atomic_u64_t;

#define R4M_LOCK_INITIALIZER PTHREAD_MUTEX_INITIALIZER

static void r4m_lock_acquire(r4m_lock_t *l) {
    if (pthread_mutex_lock(l) != 0) r4_trap_fatal();
}

static void r4m_lock_release(r4m_lock_t *l) {
    if (pthread_mutex_unlock(l) != 0) r4_trap_fatal();
}

static uint64_t r4m_atomic_load_u64(r4m_atomic_u64_t *a) {
    return atomic_load_explicit(a, memory_order_acquire);
}

static int r4m_atomic_cas_u64(r4m_atomic_u64_t *a, uint64_t *expected, uint64_t desired) {
    return atomic_compare_exchange_weak_explicit(
               a, expected, desired, memory_order_acq_rel, memory_order_acquire)
               ? 1
               : 0;
}

static uint64_t r4m_atomic_sub_u64(r4m_atomic_u64_t *a, uint64_t delta) {
    return atomic_fetch_sub_explicit(a, delta, memory_order_acq_rel);
}

static _Atomic uint64_t g_next_thread_seq = 0;

static uint32_t r4m_next_thread_hash(void) {
    uint64_t seq = atomic_fetch_add_explicit(&g_next_thread_seq, 1ULL, memory_order_relaxed);
    return (uint32_t)(seq & 63U);
}

#endif

static R4M_TLS uint32_t g_tls_pref_shard = 64U; /* 64 = uninitialized */

static uint32_t thread_preferred_shard(void) {
    uint32_t s = g_tls_pref_shard;
    if (s >= 64U) {
        s = r4m_next_thread_hash() & 63U;
        g_tls_pref_shard = s;
    }
    return s;
}

/* ============================================================================
 * Platform Low-Level File & Descriptor Helpers
 * ============================================================================
 */

#if defined(_WIN32)
#define R4_STDIN_FD  0
#define R4_STDOUT_FD 1
#define R4_STDERR_FD 2

static int r4_fd_read(int fd, uint8_t *buf, size_t len) {
    unsigned int chunk = len > 16777216U ? 16777216U : (unsigned int)len;
    return _read(fd, buf, chunk);
}

static int r4_fd_write(int fd, const uint8_t *buf, size_t len) {
    unsigned int chunk = len > 16777216U ? 16777216U : (unsigned int)len;
    return _write(fd, buf, chunk);
}

static int r4_fd_open_ro(const char *path) {
    return _open(path, _O_RDONLY | _O_BINARY);
}

static int r4_fd_open_wo_trunc(const char *path) {
    return _open(path, _O_WRONLY | _O_CREAT | _O_TRUNC | _O_BINARY, _S_IREAD | _S_IWRITE);
}

static int r4_fd_close(int fd) {
    return _close(fd);
}

static int r4_fd_size_hint(int fd, size_t *out_size) {
    struct _stat64 st;
    if (_fstat64(fd, &st) != 0) return -1;
    *out_size = (st.st_size > 0 && st.st_size <= 67108864LL) ? (size_t)st.st_size : 4096U;
    return 0;
}

static int r4_path_exists(const char *path) {
    struct _stat64 st;
    return (_stat64(path, &st) == 0) ? 1 : 0;
}

static int r4_path_mkdir(const char *path) {
    return _mkdir(path);
}
#else
#define R4_STDIN_FD  STDIN_FILENO
#define R4_STDOUT_FD STDOUT_FILENO
#define R4_STDERR_FD STDERR_FILENO

static ssize_t r4_fd_read(int fd, uint8_t *buf, size_t len) {
    ssize_t n;
    do {
        n = read(fd, buf, len);
    } while (n < 0 && errno == EINTR);
    return n;
}

static ssize_t r4_fd_write(int fd, const uint8_t *buf, size_t len) {
    ssize_t n;
    do {
        n = write(fd, buf, len);
    } while (n < 0 && errno == EINTR);
    return n;
}

static int r4_fd_open_ro(const char *path) {
    return open(path, O_RDONLY);
}

static int r4_fd_open_wo_trunc(const char *path) {
    return open(path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
}

static int r4_fd_close(int fd) {
    return close(fd);
}

static int r4_fd_size_hint(int fd, size_t *out_size) {
    struct stat st;
    if (fstat(fd, &st) != 0) return -1;
    *out_size = (st.st_size > 0 && st.st_size <= 67108864L) ? (size_t)st.st_size : 4096U;
    return 0;
}

static int r4_path_exists(const char *path) {
    struct stat st;
    return (stat(path, &st) == 0) ? 1 : 0;
}

static int r4_path_mkdir(const char *path) {
    return mkdir(path, 0755);
}
#endif

static int write_all_fd(int fd, const uint8_t *buf, size_t len) {
    size_t off = 0;
    while (off < len) {
#if defined(_WIN32)
        int n = r4_fd_write(fd, buf + off, len - off);
        if (n <= 0) return -1;
        off += (size_t)n;
#else
        ssize_t n = r4_fd_write(fd, buf + off, len - off);
        if (n <= 0) return -1;
        off += (size_t)n;
#endif
    }
    return 0;
}

/* ============================================================================
 * 1. Expanded Cell Backing (16,777,216 int32_t cells = 64 MiB virtual)
 * ============================================================================
 */

enum { R4_CELL_COUNT = 16777216U };
static r4m_lock_t g_cells_lock = R4M_LOCK_INITIALIZER;
static int32_t   *g_cells = NULL;

static int32_t *ensure_cells(void) {
    r4m_lock_acquire(&g_cells_lock);
    if (!g_cells) {
        g_cells = (int32_t *)calloc((size_t)R4_CELL_COUNT, sizeof(int32_t));
        if (!g_cells) {
            r4m_lock_release(&g_cells_lock);
            r4_trap_fatal();
        }
    }
    int32_t *p = g_cells;
    r4m_lock_release(&g_cells_lock);
    return p;
}

int32_t runelle_read(void) {
    unsigned char byte = 0;
#if defined(_WIN32)
    int n = r4_fd_read(R4_STDIN_FD, &byte, 1);
#else
    ssize_t n = r4_fd_read(R4_STDIN_FD, &byte, 1);
#endif
    if (n < 0) r4_trap_fatal();
    return n ? (int32_t)byte : -1;
}

int32_t runelle_write(uint32_t value) {
    if (value > 255U) r4_trap_safety();
    unsigned char byte = (unsigned char)value;
    if (write_all_fd(R4_STDOUT_FD, &byte, 1) != 0) r4_trap_fatal();
    return 0;
}

int32_t runelle_get(uint32_t index) {
    if (index >= R4_CELL_COUNT) r4_trap_safety();
    int32_t *cells = ensure_cells();
    r4m_lock_acquire(&g_cells_lock);
    int32_t v = cells[index];
    r4m_lock_release(&g_cells_lock);
    return v;
}

int32_t runelle_put(uint32_t index, int32_t value) {
    if (index >= R4_CELL_COUNT) r4_trap_safety();
    int32_t *cells = ensure_cells();
    r4m_lock_acquire(&g_cells_lock);
    cells[index] = value;
    r4m_lock_release(&g_cells_lock);
    return 0;
}

R4M_NORETURN void runelle_abort(int32_t status) {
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
 * 2. 64-Shard Thread-Safe Generation-Checked Managed Heap (cap 128 MiB)
 *
 * 17-bit slot = (shard << 11) | local_slot (64 shards x 2048 slots = 131072).
 * Slot 0 in shard 0 is permanently invalid.
 * 14-bit generation occupies bits 17..30; bit 31 is always 0.
 * ============================================================================
 */

enum {
    R4_LOCAL_BITS  = 11,
    R4_LOCAL_SLOTS = 2048U,
    R4_LOCAL_MASK  = R4_LOCAL_SLOTS - 1U,
    R4_SHARDS      = 64U,
    R4_SHARD_MASK  = R4_SHARDS - 1U,
    R4_SLOT_BITS   = 17,
    R4_SLOT_MASK   = (1U << R4_SLOT_BITS) - 1U,
    R4_GEN_MAX     = 16383U
};

static const uint64_t R4_MAX_HEAP_BYTES = 134217728ULL; /* 128 MiB */

typedef struct {
    uint8_t *data;
    uint32_t len;
    uint32_t cap;
    uint16_t gen;
    uint8_t  alive;
} R4Slot;

typedef struct {
    r4m_lock_t lock;
    uint32_t   initialized;
    uint32_t   next_local;
    uint32_t   free_head;
    uint32_t   free_tail;
    uint32_t   free_count;
    R4Slot    *slots;
    uint32_t  *free_q;
} R4Shard;

static R4Shard g_shards[R4_SHARDS] = {
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL },
    { R4M_LOCK_INITIALIZER, 0, 0, 0, 0, 0, NULL, NULL }
};

static r4m_atomic_u64_t g_heap_bytes = 0;

static void heap_reserve_bytes(uint64_t delta) {
    if (delta == 0) return;
    uint64_t cur = r4m_atomic_load_u64(&g_heap_bytes);
    for (;;) {
        if (delta > R4_MAX_HEAP_BYTES || cur > R4_MAX_HEAP_BYTES - delta) {
            r4_trap_fatal();
        }
        if (r4m_atomic_cas_u64(&g_heap_bytes, &cur, cur + delta)) {
            return;
        }
    }
}

static void heap_release_bytes(uint64_t delta) {
    if (delta == 0) return;
    (void)r4m_atomic_sub_u64(&g_heap_bytes, delta);
}

static void shard_ensure_locked(R4Shard *sh, uint32_t shard_idx) {
    if (sh->initialized) return;
    sh->slots = (R4Slot *)calloc((size_t)R4_LOCAL_SLOTS, sizeof(R4Slot));
    sh->free_q = (uint32_t *)malloc((size_t)R4_LOCAL_SLOTS * sizeof(uint32_t));
    if (!sh->slots || !sh->free_q) {
        free(sh->slots);
        free(sh->free_q);
        sh->slots = NULL;
        sh->free_q = NULL;
        r4m_lock_release(&sh->lock);
        r4_trap_fatal();
    }
    sh->next_local = (shard_idx == 0U) ? 1U : 0U; /* slot 0 in shard 0 invalid */
    sh->free_head = 0U;
    sh->free_tail = 0U;
    sh->free_count = 0U;
    sh->initialized = 1U;
}

static void decode_handle(int32_t h, uint32_t *out_shard, uint32_t *out_local, uint32_t *out_gen) {
    if (h <= 0) r4_trap_safety();
    uint32_t uh = (uint32_t)h;
    uint32_t slot = uh & R4_SLOT_MASK;
    uint32_t gen = uh >> R4_SLOT_BITS;
    if (slot == 0U || gen == 0U || gen > R4_GEN_MAX) {
        r4_trap_safety();
    }
    *out_shard = (slot >> R4_LOCAL_BITS) & R4_SHARD_MASK;
    *out_local = slot & R4_LOCAL_MASK;
    *out_gen = gen;
}

static R4Slot *resolve_locked(R4Shard *sh, uint32_t local_idx, uint32_t gen) {
    if (!sh->initialized || local_idx >= sh->next_local) {
        r4m_lock_release(&sh->lock);
        r4_trap_safety();
    }
    R4Slot *s = &sh->slots[local_idx];
    if (!s->alive || (uint32_t)s->gen != gen) {
        r4m_lock_release(&sh->lock);
        r4_trap_safety();
    }
    return s;
}

static R4Slot *resolve_pair_locked(
    R4Shard *sa, uint32_t la, uint32_t ga,
    R4Shard *sb, uint32_t lb, uint32_t gb,
    R4Slot **out_b
) {
    if (!sa->initialized || la >= sa->next_local) {
        if (sb != sa) r4m_lock_release(&sb->lock);
        r4m_lock_release(&sa->lock);
        r4_trap_safety();
    }
    R4Slot *a = &sa->slots[la];
    if (!a->alive || (uint32_t)a->gen != ga) {
        if (sb != sa) r4m_lock_release(&sb->lock);
        r4m_lock_release(&sa->lock);
        r4_trap_safety();
    }
    if (!sb->initialized || lb >= sb->next_local) {
        if (sb != sa) r4m_lock_release(&sb->lock);
        r4m_lock_release(&sa->lock);
        r4_trap_safety();
    }
    R4Slot *b = &sb->slots[lb];
    if (!b->alive || (uint32_t)b->gen != gb) {
        if (sb != sa) r4m_lock_release(&sb->lock);
        r4m_lock_release(&sa->lock);
        r4_trap_safety();
    }
    *out_b = b;
    return a;
}

int32_t r4_alloc(int32_t bytes) {
    if (bytes < 0) r4_trap_safety();
    uint32_t ubytes = (uint32_t)bytes;
    uint32_t alloc_cap = ubytes ? ubytes : 1U;

    heap_reserve_bytes((uint64_t)alloc_cap);
    uint8_t *mem = (uint8_t *)calloc(1, (size_t)alloc_cap);
    if (!mem) {
        heap_release_bytes((uint64_t)alloc_cap);
        r4_trap_fatal();
    }

    uint32_t pref = thread_preferred_shard();
    for (uint32_t k = 0; k < R4_SHARDS; k++) {
        uint32_t si = (pref + k) & R4_SHARD_MASK;
        R4Shard *sh = &g_shards[si];
        r4m_lock_acquire(&sh->lock);
        shard_ensure_locked(sh, si);

        uint32_t local_idx = 0U;
        int got = 0;
        if (sh->free_count > 0U) {
            local_idx = sh->free_q[sh->free_head];
            sh->free_head = (sh->free_head + 1U) & R4_LOCAL_MASK;
            sh->free_count--;
            got = 1;
        } else if (sh->next_local < R4_LOCAL_SLOTS) {
            local_idx = sh->next_local++;
            sh->slots[local_idx].gen = 1U;
            got = 1;
        }

        if (got) {
            R4Slot *s = &sh->slots[local_idx];
            if (s->gen == 0U) s->gen = 1U;
            s->data = mem;
            s->len = ubytes;
            s->cap = alloc_cap;
            s->alive = 1U;
            uint32_t slot = (si << R4_LOCAL_BITS) | local_idx;
            int32_t h = (int32_t)(((uint32_t)s->gen << R4_SLOT_BITS) | slot);
            r4m_lock_release(&sh->lock);
            return h;
        }
        r4m_lock_release(&sh->lock);
    }

    free(mem);
    heap_release_bytes((uint64_t)alloc_cap);
    r4_trap_fatal();
}

int32_t r4_str_lit(const uint8_t *ptr, int32_t len) {
    if (len < 0) r4_trap_safety();
    int32_t h = r4_alloc(len);
    if (len > 0 && ptr != NULL) {
        uint32_t si = 0, li = 0, gen = 0;
        decode_handle(h, &si, &li, &gen);
        R4Shard *sh = &g_shards[si];
        r4m_lock_acquire(&sh->lock);
        R4Slot *s = resolve_locked(sh, li, gen);
        memcpy(s->data, ptr, (size_t)len);
        r4m_lock_release(&sh->lock);
    }
    return h;
}

int32_t r4_realloc(int32_t h, int32_t new_bytes) {
    if (new_bytes < 0) r4_trap_safety();
    uint32_t si = 0, li = 0, gen = 0;
    decode_handle(h, &si, &li, &gen);
    uint32_t ubytes = (uint32_t)new_bytes;
    uint32_t new_cap = ubytes ? ubytes : 1U;

    R4Shard *sh = &g_shards[si];
    r4m_lock_acquire(&sh->lock);
    R4Slot *s = resolve_locked(sh, li, gen);

    if (new_cap > s->cap) {
        uint64_t delta = (uint64_t)(new_cap - s->cap);
        uint64_t cur = r4m_atomic_load_u64(&g_heap_bytes);
        for (;;) {
            if (delta > R4_MAX_HEAP_BYTES || cur > R4_MAX_HEAP_BYTES - delta) {
                r4m_lock_release(&sh->lock);
                r4_trap_fatal();
            }
            if (r4m_atomic_cas_u64(&g_heap_bytes, &cur, cur + delta)) break;
        }
        uint8_t *nm = (uint8_t *)realloc(s->data, (size_t)new_cap);
        if (!nm) {
            heap_release_bytes(delta);
            r4m_lock_release(&sh->lock);
            r4_trap_fatal();
        }
        memset(nm + s->len, 0, (size_t)(new_cap - s->len));
        s->data = nm;
        s->cap = new_cap;
    } else if (ubytes > s->len) {
        memset(s->data + s->len, 0, (size_t)(ubytes - s->len));
    }
    s->len = ubytes;
    r4m_lock_release(&sh->lock);
    return h;
}

int32_t r4_free(int32_t h) {
    uint32_t si = 0, li = 0, gen = 0;
    decode_handle(h, &si, &li, &gen);
    R4Shard *sh = &g_shards[si];
    r4m_lock_acquire(&sh->lock);
    R4Slot *s = resolve_locked(sh, li, gen);
    uint8_t *mem = s->data;
    uint32_t cap = s->cap;
    s->data = NULL;
    s->len = 0U;
    s->cap = 0U;
    s->alive = 0U;
    s->gen = (uint16_t)(s->gen >= R4_GEN_MAX ? 1U : (uint32_t)s->gen + 1U);
    sh->free_q[sh->free_tail] = li;
    sh->free_tail = (sh->free_tail + 1U) & R4_LOCAL_MASK;
    sh->free_count++;
    r4m_lock_release(&sh->lock);

    free(mem);
    heap_release_bytes((uint64_t)cap);
    return 0;
}

int32_t r4_len(int32_t h) {
    uint32_t si = 0, li = 0, gen = 0;
    decode_handle(h, &si, &li, &gen);
    R4Shard *sh = &g_shards[si];
    r4m_lock_acquire(&sh->lock);
    R4Slot *s = resolve_locked(sh, li, gen);
    int32_t out = (int32_t)s->len;
    r4m_lock_release(&sh->lock);
    return out;
}

int32_t r4_get8(int32_t h, int32_t idx) {
    uint32_t si = 0, li = 0, gen = 0;
    decode_handle(h, &si, &li, &gen);
    R4Shard *sh = &g_shards[si];
    r4m_lock_acquire(&sh->lock);
    R4Slot *s = resolve_locked(sh, li, gen);
    if (idx < 0 || (uint32_t)idx >= s->len) {
        r4m_lock_release(&sh->lock);
        r4_trap_safety();
    }
    int32_t out = (int32_t)s->data[(uint32_t)idx];
    r4m_lock_release(&sh->lock);
    return out;
}

int32_t r4_set8(int32_t h, int32_t idx, int32_t v) {
    uint32_t si = 0, li = 0, gen = 0;
    decode_handle(h, &si, &li, &gen);
    R4Shard *sh = &g_shards[si];
    r4m_lock_acquire(&sh->lock);
    R4Slot *s = resolve_locked(sh, li, gen);
    if (idx < 0 || (uint32_t)idx >= s->len) {
        r4m_lock_release(&sh->lock);
        r4_trap_safety();
    }
    s->data[(uint32_t)idx] = (uint8_t)(v & 0xFF);
    r4m_lock_release(&sh->lock);
    return 0;
}

int32_t r4_get32(int32_t h, int32_t idx) {
    uint32_t si = 0, li = 0, gen = 0;
    decode_handle(h, &si, &li, &gen);
    if (idx < 0) r4_trap_safety();
    uint64_t off = (uint64_t)(uint32_t)idx * 4ULL;
    R4Shard *sh = &g_shards[si];
    r4m_lock_acquire(&sh->lock);
    R4Slot *s = resolve_locked(sh, li, gen);
    if (off + 4ULL > (uint64_t)s->len) {
        r4m_lock_release(&sh->lock);
        r4_trap_safety();
    }
    uint32_t raw = 0;
    memcpy(&raw, s->data + off, 4);
    r4m_lock_release(&sh->lock);
    return (int32_t)raw;
}

int32_t r4_set32(int32_t h, int32_t idx, int32_t v) {
    uint32_t si = 0, li = 0, gen = 0;
    decode_handle(h, &si, &li, &gen);
    if (idx < 0) r4_trap_safety();
    uint64_t off = (uint64_t)(uint32_t)idx * 4ULL;
    R4Shard *sh = &g_shards[si];
    r4m_lock_acquire(&sh->lock);
    R4Slot *s = resolve_locked(sh, li, gen);
    if (off + 4ULL > (uint64_t)s->len) {
        r4m_lock_release(&sh->lock);
        r4_trap_safety();
    }
    uint32_t raw = (uint32_t)v;
    memcpy(s->data + off, &raw, 4);
    r4m_lock_release(&sh->lock);
    return 0;
}

int32_t r4_copy(int32_t dst, int32_t dst_off, int32_t src, int32_t src_off, int32_t n) {
    uint32_t dsi = 0, dli = 0, dgen = 0;
    uint32_t ssi = 0, sli = 0, sgen = 0;
    decode_handle(dst, &dsi, &dli, &dgen);
    decode_handle(src, &ssi, &sli, &sgen);
    if (dst_off < 0 || src_off < 0 || n < 0) r4_trap_safety();

    R4Shard *first = NULL;
    R4Shard *second = NULL;
    R4Slot *ds = NULL;
    R4Slot *ss = NULL;

    if (dsi == ssi) {
        first = &g_shards[dsi];
        second = first;
        r4m_lock_acquire(&first->lock);
        ds = resolve_pair_locked(first, dli, dgen, second, sli, sgen, &ss);
    } else if (dsi < ssi) {
        first = &g_shards[dsi];
        second = &g_shards[ssi];
        r4m_lock_acquire(&first->lock);
        r4m_lock_acquire(&second->lock);
        ds = resolve_pair_locked(first, dli, dgen, second, sli, sgen, &ss);
    } else {
        first = &g_shards[ssi];
        second = &g_shards[dsi];
        r4m_lock_acquire(&first->lock);
        r4m_lock_acquire(&second->lock);
        ss = resolve_pair_locked(first, sli, sgen, second, dli, dgen, &ds);
    }

    if ((uint64_t)(uint32_t)dst_off + (uint64_t)(uint32_t)n > (uint64_t)ds->len ||
        (uint64_t)(uint32_t)src_off + (uint64_t)(uint32_t)n > (uint64_t)ss->len) {
        if (second != first) r4m_lock_release(&second->lock);
        r4m_lock_release(&first->lock);
        r4_trap_safety();
    }
    if (n > 0) {
        memmove(ds->data + (uint32_t)dst_off, ss->data + (uint32_t)src_off, (size_t)n);
    }
    if (second != first) r4m_lock_release(&second->lock);
    r4m_lock_release(&first->lock);
    return 0;
}

static uint8_t *snapshot_handle_bytes(int32_t h, uint32_t *out_len) {
    uint32_t si = 0, li = 0, gen = 0;
    decode_handle(h, &si, &li, &gen);
    R4Shard *sh = &g_shards[si];
    r4m_lock_acquire(&sh->lock);
    R4Slot *s = resolve_locked(sh, li, gen);
    uint32_t n = s->len;
    uint8_t *copy = NULL;
    if (n > 0U) {
        copy = (uint8_t *)malloc((size_t)n);
        if (!copy) {
            r4m_lock_release(&sh->lock);
            r4_trap_fatal();
        }
        memcpy(copy, s->data, (size_t)n);
    }
    r4m_lock_release(&sh->lock);
    *out_len = n;
    return copy;
}

static r4m_lock_t g_stdio_lock = R4M_LOCK_INITIALIZER;

int32_t r4_print_h(int32_t h) {
    uint32_t len = 0;
    uint8_t *buf = snapshot_handle_bytes(h, &len);
    int rc = 0;
    if (len > 0U) {
        r4m_lock_acquire(&g_stdio_lock);
        rc = write_all_fd(R4_STDOUT_FD, buf, (size_t)len);
        r4m_lock_release(&g_stdio_lock);
    }
    free(buf);
    if (rc != 0) r4_trap_fatal();
    return (int32_t)len;
}

int32_t r4_eprint_h(int32_t h) {
    uint32_t len = 0;
    uint8_t *buf = snapshot_handle_bytes(h, &len);
    int rc = 0;
    if (len > 0U) {
        r4m_lock_acquire(&g_stdio_lock);
        rc = write_all_fd(R4_STDERR_FD, buf, (size_t)len);
        r4m_lock_release(&g_stdio_lock);
    }
    free(buf);
    if (rc != 0) r4_trap_fatal();
    return (int32_t)len;
}

/* ============================================================================
 * 3. OS / File / Env / Args / Clock FFI
 * ============================================================================
 */

static int    g_argc = 0;
static char **g_argv = NULL;

#if defined(_WIN32)
static LARGE_INTEGER g_qpf;
static LARGE_INTEGER g_qpc_start;
#else
static struct timespec g_start_ts;
#endif

static char *handle_to_cstr(int32_t h) {
    uint32_t si = 0, li = 0, gen = 0;
    decode_handle(h, &si, &li, &gen);
    R4Shard *sh = &g_shards[si];
    r4m_lock_acquire(&sh->lock);
    R4Slot *s = resolve_locked(sh, li, gen);
    for (uint32_t i = 0; i < s->len; i++) {
        if (s->data[i] == 0) {
            r4m_lock_release(&sh->lock);
            return NULL;
        }
    }
    char *out = (char *)malloc((size_t)s->len + 1U);
    if (!out) {
        r4m_lock_release(&sh->lock);
        r4_trap_fatal();
    }
    if (s->len > 0U) memcpy(out, s->data, (size_t)s->len);
    out[s->len] = '\0';
    r4m_lock_release(&sh->lock);
    return out;
}

static int32_t bytes_to_handle(const uint8_t *buf, size_t n) {
    if (n > 67108864U) r4_trap_fatal();
    int32_t h = r4_alloc((int32_t)n);
    if (n > 0U && buf != NULL) {
        uint32_t si = 0, li = 0, gen = 0;
        decode_handle(h, &si, &li, &gen);
        R4Shard *sh = &g_shards[si];
        r4m_lock_acquire(&sh->lock);
        R4Slot *s = resolve_locked(sh, li, gen);
        memcpy(s->data, buf, n);
        r4m_lock_release(&sh->lock);
    }
    return h;
}

static int32_t cstr_to_handle(const char *str) {
    return bytes_to_handle((const uint8_t *)str, strlen(str));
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
    int fd = r4_fd_open_ro(path);
    free(path);
    if (fd < 0) return -1;

    size_t cap = 4096U;
    if (r4_fd_size_hint(fd, &cap) != 0) {
        (void)r4_fd_close(fd);
        return -1;
    }

    uint8_t *buf = (uint8_t *)malloc(cap ? cap : 1U);
    if (!buf) {
        (void)r4_fd_close(fd);
        r4_trap_fatal();
    }
    size_t total = 0;
    for (;;) {
        if (total == cap) {
            size_t ncap = cap * 2U;
            if (ncap > 67108864U) {
                free(buf);
                (void)r4_fd_close(fd);
                return -1;
            }
            uint8_t *nb = (uint8_t *)realloc(buf, ncap);
            if (!nb) {
                free(buf);
                (void)r4_fd_close(fd);
                r4_trap_fatal();
            }
            buf = nb;
            cap = ncap;
        }
#if defined(_WIN32)
        int n = r4_fd_read(fd, buf + total, cap - total);
#else
        ssize_t n = r4_fd_read(fd, buf + total, cap - total);
#endif
        if (n < 0) {
            free(buf);
            (void)r4_fd_close(fd);
            return -1;
        }
        if (n == 0) break;
        total += (size_t)n;
    }
    (void)r4_fd_close(fd);

    int32_t h = bytes_to_handle(buf, total);
    free(buf);
    return h;
}

int32_t r4_file_write(int32_t path_h, int32_t data_h) {
    uint32_t dlen = 0;
    uint8_t *dbuf = snapshot_handle_bytes(data_h, &dlen);
    char *path = handle_to_cstr(path_h);
    if (!path) {
        free(dbuf);
        return -1;
    }
    int fd = r4_fd_open_wo_trunc(path);
    free(path);
    if (fd < 0) {
        free(dbuf);
        return -1;
    }
    int rc = 0;
    if (dlen > 0U) {
        rc = write_all_fd(fd, dbuf, (size_t)dlen);
    }
    if (r4_fd_close(fd) != 0) rc = -1;
    free(dbuf);
    return rc == 0 ? 0 : -1;
}

int32_t r4_file_exists(int32_t path_h) {
    char *path = handle_to_cstr(path_h);
    if (!path) return 0;
    int ok = r4_path_exists(path);
    free(path);
    return ok;
}

int32_t r4_mkdir(int32_t path_h) {
    char *path = handle_to_cstr(path_h);
    if (!path) return -1;
    int rc = r4_path_mkdir(path);
    free(path);
    return rc == 0 ? 0 : -1;
}

int32_t r4_clock_ms(void) {
#if defined(_WIN32)
    LARGE_INTEGER now;
    if (g_qpf.QuadPart <= 0 || !QueryPerformanceCounter(&now)) return 0;
    int64_t diff = (int64_t)(now.QuadPart - g_qpc_start.QuadPart);
    if (diff < 0) return 0;
    int64_t freq = (int64_t)g_qpf.QuadPart;
    int64_t ms = (diff / freq) * 1000LL + ((diff % freq) * 1000LL) / freq;
    return (int32_t)(ms & 0x7FFFFFFFLL);
#else
    struct timespec now;
    if (clock_gettime(CLOCK_MONOTONIC, &now) != 0) return 0;
    int64_t sec = (int64_t)(now.tv_sec - g_start_ts.tv_sec);
    int64_t nsec = (int64_t)(now.tv_nsec - g_start_ts.tv_nsec);
    int64_t ms = sec * 1000LL + nsec / 1000000LL;
    if (ms < 0) ms = 0;
    return (int32_t)(ms & 0x7FFFFFFFLL);
#endif
}

int32_t r4_sleep_ms(int32_t ms) {
    if (ms < 0) r4_trap_safety();
    if (ms == 0) return 0;
#if defined(_WIN32)
    Sleep((DWORD)ms);
#else
    struct timespec req, rem;
    req.tv_sec = (time_t)(ms / 1000);
    req.tv_nsec = (long)(ms % 1000) * 1000000L;
    while (nanosleep(&req, &rem) < 0 && errno == EINTR) {
        req = rem;
    }
#endif
    return 0;
}

/* ============================================================================
 * 4. Portable Thread-Safe Loopback TCP Networking FFI
 * ============================================================================
 */

enum { R4_MAX_SOCKS = 1024 };

#if defined(_WIN32)
typedef SOCKET r4_sock_t;
typedef int    r4_socklen_t;
#define R4_INVALID_SOCK INVALID_SOCKET
#define R4_SEND_FLAGS   0

static int g_wsa_ready = 0;

static int r4_net_init_locked(void) {
    if (!g_wsa_ready) {
        WSADATA wsa;
        if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) return -1;
        g_wsa_ready = 1;
    }
    return 0;
}

static void r4_sock_close_raw(r4_sock_t fd) {
    (void)closesocket(fd);
}
#else
typedef int       r4_sock_t;
typedef socklen_t r4_socklen_t;
#define R4_INVALID_SOCK (-1)
#ifdef MSG_NOSIGNAL
#define R4_SEND_FLAGS MSG_NOSIGNAL
#else
#define R4_SEND_FLAGS 0
#endif

static int r4_net_init_locked(void) {
    return 0;
}

static void r4_sock_close_raw(r4_sock_t fd) {
    (void)close(fd);
}
#endif

static r4m_lock_t g_socks_lock = R4M_LOCK_INITIALIZER;
static r4_sock_t  g_socks[R4_MAX_SOCKS];
static uint8_t    g_sock_used[R4_MAX_SOCKS];

static void r4_sock_configure(r4_sock_t fd) {
#if defined(SO_NOSIGPIPE) && !defined(_WIN32)
    int yes = 1;
    (void)setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, (r4_socklen_t)sizeof(yes));
#else
    (void)fd;
#endif
}

static int32_t sock_register(r4_sock_t os_fd) {
    r4_sock_configure(os_fd);
    r4m_lock_acquire(&g_socks_lock);
    for (int i = 1; i < R4_MAX_SOCKS; i++) {
        if (!g_sock_used[i]) {
            g_sock_used[i] = 1U;
            g_socks[i] = os_fd;
            r4m_lock_release(&g_socks_lock);
            return (int32_t)i;
        }
    }
    r4m_lock_release(&g_socks_lock);
    r4_sock_close_raw(os_fd);
    return -1;
}

static r4_sock_t sock_resolve(int32_t s) {
    r4_sock_t fd = R4_INVALID_SOCK;
    r4m_lock_acquire(&g_socks_lock);
    if (s > 0 && s < R4_MAX_SOCKS && g_sock_used[s]) {
        fd = g_socks[s];
    }
    r4m_lock_release(&g_socks_lock);
    return fd;
}

static int r4_net_init(void) {
    r4m_lock_acquire(&g_socks_lock);
    int rc = r4_net_init_locked();
    r4m_lock_release(&g_socks_lock);
    return rc;
}

int32_t r4_tcp_listen(int32_t port) {
    if (port < 0 || port > 65535) return -1;
    if (r4_net_init() != 0) return -1;
    r4_sock_t fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd == R4_INVALID_SOCK) return -1;
    int yes = 1;
    (void)setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, (const char *)&yes, (r4_socklen_t)sizeof(yes));

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = htons((uint16_t)port);

    if (bind(fd, (struct sockaddr *)&addr, (r4_socklen_t)sizeof(addr)) != 0) {
        r4_sock_close_raw(fd);
        return -1;
    }
    if (listen(fd, 16) != 0) {
        r4_sock_close_raw(fd);
        return -1;
    }
    return sock_register(fd);
}

int32_t r4_tcp_local_port(int32_t s) {
    r4_sock_t fd = sock_resolve(s);
    if (fd == R4_INVALID_SOCK) return -1;
    struct sockaddr_in addr;
    r4_socklen_t alen = (r4_socklen_t)sizeof(addr);
    memset(&addr, 0, sizeof(addr));
    if (getsockname(fd, (struct sockaddr *)&addr, &alen) != 0) return -1;
    return (int32_t)ntohs(addr.sin_port);
}

int32_t r4_tcp_accept(int32_t listen_s) {
    r4_sock_t fd = sock_resolve(listen_s);
    if (fd == R4_INVALID_SOCK) return -1;
    r4_sock_t cfd;
#if defined(_WIN32)
    cfd = accept(fd, NULL, NULL);
#else
    do {
        cfd = accept(fd, NULL, NULL);
    } while (cfd == R4_INVALID_SOCK && errno == EINTR);
#endif
    if (cfd == R4_INVALID_SOCK) return -1;
    return sock_register(cfd);
}

int32_t r4_tcp_connect_loopback(int32_t port) {
    if (port <= 0 || port > 65535) return -1;
    if (r4_net_init() != 0) return -1;
    r4_sock_t fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd == R4_INVALID_SOCK) return -1;
    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = htons((uint16_t)port);
    int rc;
#if defined(_WIN32)
    rc = connect(fd, (struct sockaddr *)&addr, (r4_socklen_t)sizeof(addr));
#else
    do {
        rc = connect(fd, (struct sockaddr *)&addr, (r4_socklen_t)sizeof(addr));
    } while (rc < 0 && errno == EINTR);
#endif
    if (rc != 0) {
        r4_sock_close_raw(fd);
        return -1;
    }
    return sock_register(fd);
}

int32_t r4_tcp_send(int32_t s, int32_t data_h) {
    r4_sock_t fd = sock_resolve(s);
    uint32_t dlen = 0;
    uint8_t *dbuf = snapshot_handle_bytes(data_h, &dlen);
    if (fd == R4_INVALID_SOCK) {
        free(dbuf);
        return -1;
    }
    size_t off = 0;
    while (off < (size_t)dlen) {
        size_t rem = (size_t)dlen - off;
#if defined(_WIN32)
        int chunk = rem > 16777216U ? 16777216 : (int)rem;
        int n = send(fd, (const char *)(dbuf + off), chunk, R4_SEND_FLAGS);
        if (n <= 0) {
            free(dbuf);
            return -1;
        }
        off += (size_t)n;
#else
        ssize_t n = send(fd, dbuf + off, rem, R4_SEND_FLAGS);
        if (n < 0) {
            if (errno == EINTR) continue;
            free(dbuf);
            return -1;
        }
        if (n == 0) {
            free(dbuf);
            return -1;
        }
        off += (size_t)n;
#endif
    }
    free(dbuf);
    return (int32_t)off;
}

int32_t r4_tcp_recv(int32_t s, int32_t max_bytes) {
    if (max_bytes < 0) r4_trap_safety();
    r4_sock_t fd = sock_resolve(s);
    if (fd == R4_INVALID_SOCK) return -1;
    if (max_bytes == 0) return r4_alloc(0);
    if (max_bytes > 16777216) max_bytes = 16777216;
    uint8_t *tmp = (uint8_t *)malloc((size_t)max_bytes);
    if (!tmp) r4_trap_fatal();
#if defined(_WIN32)
    int n = recv(fd, (char *)tmp, (int)max_bytes, 0);
#else
    ssize_t n;
    do {
        n = recv(fd, tmp, (size_t)max_bytes, 0);
    } while (n < 0 && errno == EINTR);
#endif
    if (n < 0) {
        free(tmp);
        return -1;
    }
    int32_t h = bytes_to_handle(tmp, (size_t)n);
    free(tmp);
    return h;
}

int32_t r4_tcp_close(int32_t s) {
    r4_sock_t fd = R4_INVALID_SOCK;
    r4m_lock_acquire(&g_socks_lock);
    if (s > 0 && s < R4_MAX_SOCKS && g_sock_used[s]) {
        fd = g_socks[s];
        g_sock_used[s] = 0U;
        g_socks[s] = R4_INVALID_SOCK;
    }
    r4m_lock_release(&g_socks_lock);
    if (fd == R4_INVALID_SOCK) return -1;
    r4_sock_close_raw(fd);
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
    uint32_t slen = 0;
    uint8_t *sbuf = snapshot_handle_bytes(samples_i32_h, &slen);
    char *path = handle_to_cstr(path_h);
    if (!path) {
        free(sbuf);
        return -1;
    }
    if (sample_rate <= 0 || sample_rate > 192000 || slen == 0U || (slen % 4U) != 0U) {
        free(path);
        free(sbuf);
        return -1;
    }

    uint32_t count = slen / 4U;
    uint32_t data_bytes = count * 2U;
    uint32_t total_bytes = 44U + data_bytes;
    uint8_t *out = (uint8_t *)malloc((size_t)total_bytes);
    if (!out) {
        free(path);
        free(sbuf);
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
        memcpy(&raw, sbuf + (size_t)i * 4U, 4);
        int32_t sv = (int32_t)raw;
        if (sv < -32768 || sv > 32767) {
            free(out);
            free(path);
            free(sbuf);
            return -1;
        }
        put_u16le(out + 44U + (size_t)i * 2U, (uint16_t)(int16_t)sv);
    }
    free(sbuf);

    int fd = r4_fd_open_wo_trunc(path);
    free(path);
    if (fd < 0) {
        free(out);
        return -1;
    }
    int rc = write_all_fd(fd, out, (size_t)total_bytes);
    if (r4_fd_close(fd) != 0) rc = -1;
    free(out);
    return rc == 0 ? 0 : -1;
}

static int fb_inspect_locked(const R4Slot *s, int32_t *out_w, int32_t *out_h) {
    if (s->len < 8U) return -1;
    uint32_t rw = 0, rh = 0;
    memcpy(&rw, s->data + 0, 4);
    memcpy(&rh, s->data + 4, 4);
    int32_t w = (int32_t)rw;
    int32_t h = (int32_t)rh;
    if (w <= 0 || h <= 0 || w > 4096 || h > 4096) return -1;
    uint64_t need = 8ULL + (uint64_t)(uint32_t)w * (uint64_t)(uint32_t)h * 4ULL;
    if ((uint64_t)s->len != need) return -1;
    *out_w = w;
    *out_h = h;
    return 0;
}

int32_t r4_fb_create(int32_t w, int32_t h) {
    if (w <= 0 || h <= 0 || w > 4096 || h > 4096) r4_trap_safety();
    uint64_t bytes = 8ULL + (uint64_t)(uint32_t)w * (uint64_t)(uint32_t)h * 4ULL;
    if (bytes > 67108864ULL) r4_trap_safety();
    int32_t fb = r4_alloc((int32_t)bytes);
    uint32_t si = 0, li = 0, gen = 0;
    decode_handle(fb, &si, &li, &gen);
    R4Shard *sh = &g_shards[si];
    r4m_lock_acquire(&sh->lock);
    R4Slot *s = resolve_locked(sh, li, gen);
    uint32_t uw = (uint32_t)w;
    uint32_t uh = (uint32_t)h;
    memcpy(s->data + 0, &uw, 4);
    memcpy(s->data + 4, &uh, 4);
    r4m_lock_release(&sh->lock);
    return fb;
}

int32_t r4_fb_set_pixel(int32_t fb, int32_t x, int32_t y, int32_t rgba) {
    uint32_t si = 0, li = 0, gen = 0;
    decode_handle(fb, &si, &li, &gen);
    R4Shard *sh = &g_shards[si];
    r4m_lock_acquire(&sh->lock);
    R4Slot *s = resolve_locked(sh, li, gen);
    int32_t w = 0, h = 0;
    if (fb_inspect_locked(s, &w, &h) != 0 || x < 0 || x >= w || y < 0 || y >= h) {
        r4m_lock_release(&sh->lock);
        r4_trap_safety();
    }
    uint32_t px = (uint32_t)rgba;
    size_t off = 8U + ((size_t)(uint32_t)y * (size_t)(uint32_t)w + (size_t)(uint32_t)x) * 4U;
    memcpy(s->data + off, &px, 4);
    r4m_lock_release(&sh->lock);
    return 0;
}

int32_t r4_fb_get_pixel(int32_t fb, int32_t x, int32_t y) {
    uint32_t si = 0, li = 0, gen = 0;
    decode_handle(fb, &si, &li, &gen);
    R4Shard *sh = &g_shards[si];
    r4m_lock_acquire(&sh->lock);
    R4Slot *s = resolve_locked(sh, li, gen);
    int32_t w = 0, h = 0;
    if (fb_inspect_locked(s, &w, &h) != 0 || x < 0 || x >= w || y < 0 || y >= h) {
        r4m_lock_release(&sh->lock);
        r4_trap_safety();
    }
    uint32_t px = 0;
    size_t off = 8U + ((size_t)(uint32_t)y * (size_t)(uint32_t)w + (size_t)(uint32_t)x) * 4U;
    memcpy(&px, s->data + off, 4);
    r4m_lock_release(&sh->lock);
    return (int32_t)px;
}

int32_t r4_fb_fill_rect(int32_t fb, int32_t x, int32_t y, int32_t rw, int32_t rh, int32_t rgba) {
    uint32_t si = 0, li = 0, gen = 0;
    decode_handle(fb, &si, &li, &gen);
    R4Shard *sh = &g_shards[si];
    r4m_lock_acquire(&sh->lock);
    R4Slot *s = resolve_locked(sh, li, gen);
    int32_t w = 0, h = 0;
    if (fb_inspect_locked(s, &w, &h) != 0 || rw < 0 || rh < 0) {
        r4m_lock_release(&sh->lock);
        r4_trap_safety();
    }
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
    r4m_lock_release(&sh->lock);
    return 0;
}

int32_t r4_fb_write_ppm(int32_t fb, int32_t path_h) {
    uint32_t si = 0, li = 0, gen = 0;
    decode_handle(fb, &si, &li, &gen);
    R4Shard *sh = &g_shards[si];
    r4m_lock_acquire(&sh->lock);
    R4Slot *s = resolve_locked(sh, li, gen);
    int32_t w = 0, h = 0;
    if (fb_inspect_locked(s, &w, &h) != 0) {
        r4m_lock_release(&sh->lock);
        r4_trap_safety();
    }
    size_t npix = (size_t)(uint32_t)w * (size_t)(uint32_t)h;
    uint8_t *pixels = (uint8_t *)malloc(npix * 4U);
    if (!pixels) {
        r4m_lock_release(&sh->lock);
        r4_trap_fatal();
    }
    memcpy(pixels, s->data + 8U, npix * 4U);
    r4m_lock_release(&sh->lock);

    char *path = handle_to_cstr(path_h);
    if (!path) {
        free(pixels);
        return -1;
    }

    char hdr[64];
    int hlen = snprintf(hdr, sizeof(hdr), "P6\n%d %d\n255\n", (int)w, (int)h);
    if (hlen <= 0 || hlen >= (int)sizeof(hdr)) {
        free(pixels);
        free(path);
        return -1;
    }

    size_t total = (size_t)hlen + npix * 3U;
    uint8_t *out = (uint8_t *)malloc(total);
    if (!out) {
        free(pixels);
        free(path);
        r4_trap_fatal();
    }
    memcpy(out, hdr, (size_t)hlen);
    uint8_t *dst = out + hlen;
    for (size_t i = 0; i < npix; i++) {
        uint32_t px = 0;
        memcpy(&px, pixels + i * 4U, 4);
        dst[i * 3U + 0] = (uint8_t)((px >> 24) & 0xFFU);
        dst[i * 3U + 1] = (uint8_t)((px >> 16) & 0xFFU);
        dst[i * 3U + 2] = (uint8_t)((px >> 8) & 0xFFU);
    }
    free(pixels);

    int fd = r4_fd_open_wo_trunc(path);
    free(path);
    if (fd < 0) {
        free(out);
        return -1;
    }
    int rc = write_all_fd(fd, out, total);
    if (r4_fd_close(fd) != 0) rc = -1;
    free(out);
    return rc == 0 ? 0 : -1;
}

int32_t r4_sdl_available(void) {
#if defined(_WIN32)
    HMODULE lib = LoadLibraryA("SDL2.dll");
    if (lib) {
        FreeLibrary(lib);
        return 1;
    }
    return 0;
#elif defined(__APPLE__)
    void *lib = dlopen("libSDL2.dylib", RTLD_LAZY);
    if (!lib) lib = dlopen("libSDL2-2.0.0.dylib", RTLD_LAZY);
    if (lib) {
        dlclose(lib);
        return 1;
    }
    return 0;
#else
    void *lib = dlopen("libSDL2-2.0.so.0", RTLD_LAZY);
    if (lib) {
        dlclose(lib);
        return 1;
    }
    return 0;
#endif
}

/* ============================================================================
 * 6. Entrypoint Dispatch
 * ============================================================================
 */

#if defined(__linux__) && (defined(__GNUC__) || defined(__clang__))
extern int32_t runelle_stage4_entry(void) __attribute__((weak));
extern R4M_NORETURN void runelle_start(void) __attribute__((weak));
#else
extern int32_t runelle_stage4_entry(void);
#endif

int main(int argc, char **argv) {
    g_argc = argc;
    g_argv = argv;
#if defined(_WIN32)
    (void)_setmode(_fileno(stdin), _O_BINARY);
    (void)_setmode(_fileno(stdout), _O_BINARY);
    (void)_setmode(_fileno(stderr), _O_BINARY);
    (void)QueryPerformanceFrequency(&g_qpf);
    (void)QueryPerformanceCounter(&g_qpc_start);
#else
    if (signal(SIGPIPE, SIG_IGN) == SIG_ERR) return 3;
    (void)clock_gettime(CLOCK_MONOTONIC, &g_start_ts);
#endif

#if defined(__linux__) && (defined(__GNUC__) || defined(__clang__))
    if (runelle_stage4_entry) {
        int32_t rc = runelle_stage4_entry();
        return (int)rc;
    }
    if (runelle_start) {
        runelle_start();
    }
    return 2;
#else
    int32_t rc = runelle_stage4_entry();
    return (int)rc;
#endif
}
