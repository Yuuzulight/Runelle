#if defined(_WIN32)
#define _CRT_SECURE_NO_WARNINGS
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <process.h>
#else
#if defined(__APPLE__)
#define _DARWIN_C_SOURCE
#else
#define _DEFAULT_SOURCE
#endif
#include <fcntl.h>
#include <pthread.h>
#include <sched.h>
#include <stdatomic.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#if !defined(MAP_ANONYMOUS) && defined(MAP_ANON)
#define MAP_ANONYMOUS MAP_ANON
#endif
#endif

#include <errno.h>
#include <inttypes.h>
#include <limits.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* ============================================================================
 * Runelle Stage-6d Portable 64-Shard Multithreaded C11 Runtime
 *
 * Pure C11, zero external libraries (no libm, no JS, no Rust, no LLVM).
 * Compiles cleanly with:
 *   - gcc   -std=c11 -O2 -Wall -Wextra -Werror -Wpedantic -c (Linux x64/ARM64)
 *   - clang -std=c11 -O2 -Wall -Wextra -Werror -Wpedantic -c (Linux / macOS ARM64)
 *   - cl    /std:c11 /W3 /O2 /c                              (Windows x64 MSVC)
 * Links on Linux with libc.so.6 only (glibc 2.34+ built-in pthreads, no -lpthread).
 *
 * Deterministic trap codes:
 *   exit 2: invalid/null/stale/wrong-kind handle, use-after-free, double-free,
 *           OOB/overflow in bounds checks, free/realloc while scope-tethered,
 *           geis violation, invalid region mark, negative sleep_ms, null thread
 *           fn_ptr, double/self thread join, non-recursive mutex re-lock,
 *           unlocked/foreign mutex unlock, freeing locked/busy mutex, bad
 *           channel capacity (not 1..65536), recv on closed+empty channel.
 *   exit 3: arithmetic overflow (incl. checked i64 atomic add), div-by-zero,
 *           INT64_MIN / -1, OOM, OS thread/sync error, fatal I/O.
 *
 * 64-bit generational vheap handle layout (64-shard demand-paged directory):
 *   bits  0..39 (40 bits): slot_idx in [1 .. 67,108,863]
 *     shard     = slot_idx & 63      (64 independent shards, per-shard mutex)
 *     local_idx = slot_idx >> 6      (up to 16 x 65,536-slot segments / shard)
 *     slot 0 (shard=0, local_idx=0) is permanently invalid.
 *   bits 40..63 (24 bits): generation in [1 .. 16,777,215]
 *
 * 64-bit generational sync handle layout (disjoint from vheap via bit 39):
 *   bits  0..23 (24 bits): sync slot index in [1 .. 131,071]
 *   bits 24..38          : 0
 *   bit  39              : 1 (sync tag; rejected by vheap as local_idx >= 2^20)
 *   bits 40..63 (24 bits): generation in [1 .. 8,388,607]
 *
 * Backing allocation policy:
 *   - cap >= 65,536 bytes: OS virtual memory (mmap / VirtualAlloc), NO 128 MiB cap.
 *   - cap <  65,536 bytes: calloc(), avoiding per-handle OS VMA limits
 *     (e.g. Linux vm.max_map_count = 65,530) when holding 200,000+ live handles.
 * ============================================================================
 */

#if defined(_MSC_VER)
#define R6_NORETURN __declspec(noreturn)
#define R6_TLS      __declspec(thread)
#else
#define R6_NORETURN _Noreturn
#define R6_TLS      _Thread_local
#endif

static R6_NORETURN void r6_trap_safety(void) {
#ifdef _WIN32
    ExitProcess(2U);
#else
    _exit(2);
#endif
}

static R6_NORETURN void r6_trap_fatal(void) {
#ifdef _WIN32
    ExitProcess(3U);
#else
    _exit(3);
#endif
}

/* ============================================================================
 * 0. Platform Primitives (Locks, Condvars, 64-bit Atomics, Threads, VM)
 * ============================================================================
 */

#if defined(_WIN32)

typedef SRWLOCK            r6_lock_t;
typedef CONDITION_VARIABLE r6_cond_t;
typedef HANDLE             r6_os_thread_t;
typedef DWORD              r6_os_tid_t;
typedef LONG64 volatile    r6_atomic_i64_t;
typedef LONG64 volatile    r6_atomic_u64_t;

#define R6_LOCK_INITIALIZER SRWLOCK_INIT

static void r6_lock_init(r6_lock_t *l) {
    InitializeSRWLock(l);
}

static void r6_lock_destroy(r6_lock_t *l) {
    (void)l;
}

static void r6_lock_acquire(r6_lock_t *l) {
    AcquireSRWLockExclusive(l);
}

static void r6_lock_release(r6_lock_t *l) {
    ReleaseSRWLockExclusive(l);
}

static void r6_cond_init(r6_cond_t *c) {
    InitializeConditionVariable(c);
}

static void r6_cond_destroy(r6_cond_t *c) {
    (void)c;
}

static void r6_cond_wait(r6_cond_t *c, r6_lock_t *l) {
    if (!SleepConditionVariableSRW(c, l, INFINITE, 0)) {
        r6_trap_fatal();
    }
}

static void r6_cond_signal(r6_cond_t *c) {
    WakeConditionVariable(c);
}

static void r6_cond_broadcast(r6_cond_t *c) {
    WakeAllConditionVariable(c);
}

static void r6_atomic_init_i64(r6_atomic_i64_t *a, int64_t v) {
    (void)InterlockedExchange64(a, (LONG64)v);
}

static int64_t r6_atomic_load_i64(r6_atomic_i64_t *a) {
    return (int64_t)InterlockedCompareExchange64(a, 0, 0);
}

static void r6_atomic_store_i64(r6_atomic_i64_t *a, int64_t v) {
    (void)InterlockedExchange64(a, (LONG64)v);
}

static int r6_atomic_cas_i64(r6_atomic_i64_t *a, int64_t *expected, int64_t desired) {
    LONG64 exp = (LONG64)(*expected);
    LONG64 prev = InterlockedCompareExchange64(a, (LONG64)desired, exp);
    if (prev == exp) return 1;
    *expected = (int64_t)prev;
    return 0;
}

static uint64_t r6_atomic_load_u64(r6_atomic_u64_t *a) {
    return (uint64_t)InterlockedCompareExchange64(a, 0, 0);
}

static void r6_atomic_store_u64(r6_atomic_u64_t *a, uint64_t v) {
    (void)InterlockedExchange64(a, (LONG64)v);
}

static void r6_atomic_add_u64(r6_atomic_u64_t *a, uint64_t delta) {
    (void)InterlockedExchangeAdd64(a, (LONG64)delta);
}

static void r6_atomic_sub_u64(r6_atomic_u64_t *a, uint64_t delta) {
    (void)InterlockedExchangeAdd64(a, (LONG64)(0ULL - delta));
}

static LONG64 volatile g_next_tid = 0;

static uint64_t r6_alloc_tid(void) {
    return (uint64_t)InterlockedIncrement64(&g_next_tid);
}

static int r6_os_thread_is_self(r6_os_thread_t th, r6_os_tid_t tid) {
    (void)th;
    return (GetCurrentThreadId() == tid) ? 1 : 0;
}

static void r6_os_thread_join(r6_os_thread_t th) {
    DWORD rc = WaitForSingleObject(th, INFINITE);
    (void)CloseHandle(th);
    if (rc != WAIT_OBJECT_0) {
        r6_trap_fatal();
    }
}

#else /* POSIX: Linux x64 / Linux ARM64 / macOS ARM64 */

typedef pthread_mutex_t  r6_lock_t;
typedef pthread_cond_t   r6_cond_t;
typedef pthread_t        r6_os_thread_t;
typedef uint32_t         r6_os_tid_t;
typedef _Atomic int64_t  r6_atomic_i64_t;
typedef _Atomic uint64_t r6_atomic_u64_t;

#define R6_LOCK_INITIALIZER PTHREAD_MUTEX_INITIALIZER

static void r6_lock_init(r6_lock_t *l) {
    if (pthread_mutex_init(l, NULL) != 0) r6_trap_fatal();
}

static void r6_lock_destroy(r6_lock_t *l) {
    (void)pthread_mutex_destroy(l);
}

static void r6_lock_acquire(r6_lock_t *l) {
    if (pthread_mutex_lock(l) != 0) r6_trap_fatal();
}

static void r6_lock_release(r6_lock_t *l) {
    if (pthread_mutex_unlock(l) != 0) r6_trap_fatal();
}

static void r6_cond_init(r6_cond_t *c) {
    if (pthread_cond_init(c, NULL) != 0) r6_trap_fatal();
}

static void r6_cond_destroy(r6_cond_t *c) {
    (void)pthread_cond_destroy(c);
}

static void r6_cond_wait(r6_cond_t *c, r6_lock_t *l) {
    if (pthread_cond_wait(c, l) != 0) r6_trap_fatal();
}

static void r6_cond_signal(r6_cond_t *c) {
    if (pthread_cond_signal(c) != 0) r6_trap_fatal();
}

static void r6_cond_broadcast(r6_cond_t *c) {
    if (pthread_cond_broadcast(c) != 0) r6_trap_fatal();
}

static void r6_atomic_init_i64(r6_atomic_i64_t *a, int64_t v) {
    atomic_init(a, v);
}

static int64_t r6_atomic_load_i64(r6_atomic_i64_t *a) {
    return atomic_load_explicit(a, memory_order_seq_cst);
}

static void r6_atomic_store_i64(r6_atomic_i64_t *a, int64_t v) {
    atomic_store_explicit(a, v, memory_order_seq_cst);
}

static int r6_atomic_cas_i64(r6_atomic_i64_t *a, int64_t *expected, int64_t desired) {
    return atomic_compare_exchange_strong_explicit(
               a, expected, desired, memory_order_seq_cst, memory_order_seq_cst)
               ? 1
               : 0;
}

static uint64_t r6_atomic_load_u64(r6_atomic_u64_t *a) {
    return atomic_load_explicit(a, memory_order_seq_cst);
}

static void r6_atomic_store_u64(r6_atomic_u64_t *a, uint64_t v) {
    atomic_store_explicit(a, v, memory_order_seq_cst);
}

static void r6_atomic_add_u64(r6_atomic_u64_t *a, uint64_t delta) {
    (void)atomic_fetch_add_explicit(a, delta, memory_order_seq_cst);
}

static void r6_atomic_sub_u64(r6_atomic_u64_t *a, uint64_t delta) {
    (void)atomic_fetch_sub_explicit(a, delta, memory_order_seq_cst);
}

static _Atomic uint64_t g_next_tid = 0;

static uint64_t r6_alloc_tid(void) {
    return atomic_fetch_add_explicit(&g_next_tid, 1ULL, memory_order_relaxed) + 1ULL;
}

static int r6_os_thread_is_self(r6_os_thread_t th, r6_os_tid_t tid) {
    (void)tid;
    return pthread_equal(pthread_self(), th) ? 1 : 0;
}

static void r6_os_thread_join(r6_os_thread_t th) {
    if (pthread_join(th, NULL) != 0) {
        r6_trap_fatal();
    }
}

#endif

static R6_TLS uint64_t tls_tid = 0ULL;

static uint64_t r6_self_tid(void) {
    if (tls_tid == 0ULL) {
        tls_tid = r6_alloc_tid();
    }
    return tls_tid;
}

static uint8_t *os_vm_alloc(uint64_t bytes) {
    size_t sz = (size_t)bytes;
    if ((uint64_t)sz != bytes || sz == 0U) r6_trap_fatal();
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
 * 1. 64-Shard Generational Segmented Handle Directory
 * ============================================================================
 */

static const uint64_t R6_SLOT_MASK       = (1ULL << 40) - 1ULL;
static const uint64_t R6_SLOT_BITS       = 40ULL;
static const uint32_t R6_GEN_MAX         = 0x00FFFFFFU;
static const uint64_t R6_SHARD_COUNT     = 64ULL;
static const uint64_t R6_SHARD_MASK      = 63ULL;
static const uint64_t R6_SHARD_SHIFT     = 6ULL;
static const uint64_t R6_SEG_SHIFT       = 16ULL;
static const uint64_t R6_SEG_SIZE        = 65536ULL;
static const uint64_t R6_SEG_MASK        = 65535ULL;
static const uint64_t R6_SHARD_MAX_SEGS  = 16ULL;
static const uint64_t R6_SHARD_MAX_SLOTS = 65536ULL * 16ULL; /* 1,048,576 per shard */
static const uint64_t R6_MMAP_THRESHOLD  = 65536ULL;
static const uint64_t R6_PAGE_SIZE       = 4096ULL;

typedef struct {
    uint8_t  *data;
    uint64_t  len;
    uint64_t  cap;
    uint32_t  gen;
    uint16_t  tether_cnt;
    uint8_t   alive;
    uint8_t   via_mmap;
} R6Slot;

typedef struct {
    r6_lock_t  lock;
    uint64_t   local_next;
    uint32_t  *free_locals;
    uint64_t   free_count;
    uint64_t   free_cap;
    R6Slot    *segs[16];
} R6Shard;

#define R6_SHARD_INIT_1  { R6_LOCK_INITIALIZER, 0ULL, NULL, 0ULL, 0ULL, { NULL } }
#define R6_SHARD_INIT_4  R6_SHARD_INIT_1, R6_SHARD_INIT_1, R6_SHARD_INIT_1, R6_SHARD_INIT_1
#define R6_SHARD_INIT_16 R6_SHARD_INIT_4, R6_SHARD_INIT_4, R6_SHARD_INIT_4, R6_SHARD_INIT_4
#define R6_SHARD_INIT_64 R6_SHARD_INIT_16, R6_SHARD_INIT_16, R6_SHARD_INIT_16, R6_SHARD_INIT_16

static R6Shard g_shards[64] = { R6_SHARD_INIT_64 };

static r6_atomic_u64_t g_live_bytes   = 0;
static r6_atomic_u64_t g_live_handles = 0;
static r6_atomic_u64_t g_alloc_count  = 0;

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

static void decode_vheap_handle(uint64_t h, uint64_t *out_shard, uint64_t *out_local, uint64_t *out_gen) {
    if (h == 0ULL) r6_trap_safety();
    uint64_t slot_idx = h & R6_SLOT_MASK;
    uint64_t gen64 = h >> R6_SLOT_BITS;
    if (slot_idx == 0ULL || gen64 == 0ULL || gen64 > (uint64_t)R6_GEN_MAX) {
        r6_trap_safety();
    }
    uint64_t shard = slot_idx & R6_SHARD_MASK;
    uint64_t local_idx = slot_idx >> R6_SHARD_SHIFT;
    if (local_idx >= R6_SHARD_MAX_SLOTS) {
        r6_trap_safety();
    }
    *out_shard = shard;
    *out_local = local_idx;
    *out_gen = gen64;
}

static R6Slot *shard_slot_ptr_locked(R6Shard *sh, uint64_t local_idx) {
    uint64_t seg = local_idx >> R6_SEG_SHIFT;
    uint64_t off = local_idx & R6_SEG_MASK;
    if (seg >= R6_SHARD_MAX_SEGS || !sh->segs[seg]) return NULL;
    return &sh->segs[seg][off];
}

static R6Slot *shard_slot_ensure_locked(R6Shard *sh, uint64_t local_idx) {
    uint64_t seg = local_idx >> R6_SEG_SHIFT;
    uint64_t off = local_idx & R6_SEG_MASK;
    if (seg >= R6_SHARD_MAX_SEGS) {
        r6_lock_release(&sh->lock);
        r6_trap_fatal();
    }
    if (!sh->segs[seg]) {
        R6Slot *arr = (R6Slot *)calloc((size_t)R6_SEG_SIZE, sizeof(R6Slot));
        if (!arr) {
            r6_lock_release(&sh->lock);
            r6_trap_fatal();
        }
        sh->segs[seg] = arr;
    }
    return &sh->segs[seg][off];
}

static void shard_free_push_locked(R6Shard *sh, uint64_t local_idx) {
    if (sh->free_count == sh->free_cap) {
        uint64_t ncap = sh->free_cap ? sh->free_cap * 2ULL : 1024ULL;
        if (ncap > R6_SHARD_MAX_SLOTS) ncap = R6_SHARD_MAX_SLOTS;
        if (ncap <= sh->free_cap) {
            r6_lock_release(&sh->lock);
            r6_trap_fatal();
        }
        uint32_t *nf = (uint32_t *)realloc(sh->free_locals, (size_t)ncap * sizeof(uint32_t));
        if (!nf) {
            r6_lock_release(&sh->lock);
            r6_trap_fatal();
        }
        sh->free_locals = nf;
        sh->free_cap = ncap;
    }
    sh->free_locals[sh->free_count++] = (uint32_t)local_idx;
}

static R6Slot *resolve_in_locked_shard(R6Shard *sh, uint64_t local_idx, uint64_t gen64) {
    if (local_idx >= sh->local_next) return NULL;
    R6Slot *s = shard_slot_ptr_locked(sh, local_idx);
    if (!s || !s->alive || (uint64_t)s->gen != gen64) return NULL;
    return s;
}

static void lock_two_shards(uint64_t sh_a, uint64_t sh_b) {
    if (sh_a == sh_b) {
        r6_lock_acquire(&g_shards[sh_a].lock);
    } else if (sh_a < sh_b) {
        r6_lock_acquire(&g_shards[sh_a].lock);
        r6_lock_acquire(&g_shards[sh_b].lock);
    } else {
        r6_lock_acquire(&g_shards[sh_b].lock);
        r6_lock_acquire(&g_shards[sh_a].lock);
    }
}

static void unlock_two_shards(uint64_t sh_a, uint64_t sh_b) {
    if (sh_a == sh_b) {
        r6_lock_release(&g_shards[sh_a].lock);
    } else if (sh_a < sh_b) {
        r6_lock_release(&g_shards[sh_b].lock);
        r6_lock_release(&g_shards[sh_a].lock);
    } else {
        r6_lock_release(&g_shards[sh_a].lock);
        r6_lock_release(&g_shards[sh_b].lock);
    }
}

static uint64_t r6_install_backing(uint8_t *mem, uint64_t bytes, uint64_t cap, uint8_t via_mmap) {
    uint64_t pref = r6_self_tid() & R6_SHARD_MASK;

    for (uint64_t attempt = 0ULL; attempt < R6_SHARD_COUNT; attempt++) {
        uint64_t shard = (pref + attempt) & R6_SHARD_MASK;
        R6Shard *sh = &g_shards[shard];
        r6_lock_acquire(&sh->lock);

        uint64_t local_idx = 0ULL;
        R6Slot *s = NULL;
        if (sh->free_count > 0ULL) {
            local_idx = (uint64_t)sh->free_locals[--sh->free_count];
            s = shard_slot_ptr_locked(sh, local_idx);
            if (!s) {
                r6_lock_release(&sh->lock);
                backing_free(mem, cap, via_mmap);
                r6_trap_fatal();
            }
            if (s->gen == 0U) s->gen = 1U;
        } else {
            if (shard == 0ULL && sh->local_next == 0ULL) {
                sh->local_next = 1ULL; /* slot 0 (shard=0, local=0) permanently invalid */
            }
            if (sh->local_next >= R6_SHARD_MAX_SLOTS) {
                r6_lock_release(&sh->lock);
                continue;
            }
            local_idx = sh->local_next++;
            s = shard_slot_ensure_locked(sh, local_idx);
            s->gen = 1U;
        }

        s->data = mem;
        s->len = bytes;
        s->cap = cap;
        s->tether_cnt = 0U;
        s->alive = 1U;
        s->via_mmap = via_mmap;

        uint64_t slot_idx = (local_idx << R6_SHARD_SHIFT) | shard;
        uint64_t h = (((uint64_t)s->gen) << R6_SLOT_BITS) | slot_idx;

        r6_atomic_add_u64(&g_live_bytes, cap);
        r6_atomic_add_u64(&g_live_handles, 1ULL);
        r6_atomic_add_u64(&g_alloc_count, 1ULL);

        r6_lock_release(&sh->lock);
        return h;
    }

    backing_free(mem, cap, via_mmap);
    r6_trap_fatal();
}

static uint64_t r6_alloc_with_bytes(const void *src, uint64_t bytes) {
    uint64_t cap = 0ULL;
    uint8_t via_mmap = 0U;
    uint8_t *mem = backing_alloc(bytes ? bytes : 1ULL, &cap, &via_mmap);
    if (bytes > 0ULL && src != NULL) {
        memcpy(mem, src, (size_t)bytes);
    }
    return r6_install_backing(mem, bytes, cap, via_mmap);
}

uint64_t r6_alloc(uint64_t bytes) {
    uint64_t cap = 0ULL;
    uint8_t via_mmap = 0U;
    uint8_t *mem = backing_alloc(bytes ? bytes : 1ULL, &cap, &via_mmap);
    return r6_install_backing(mem, bytes, cap, via_mmap);
}

uint64_t r6_realloc(uint64_t h, uint64_t new_bytes) {
    uint64_t shard = 0ULL, local_idx = 0ULL, gen64 = 0ULL;
    decode_vheap_handle(h, &shard, &local_idx, &gen64);
    R6Shard *sh = &g_shards[shard];

    r6_lock_acquire(&sh->lock);
    R6Slot *s = resolve_in_locked_shard(sh, local_idx, gen64);
    if (!s || s->tether_cnt > 0U) {
        r6_lock_release(&sh->lock);
        r6_trap_safety();
    }

    uint64_t need = new_bytes ? new_bytes : 1ULL;
    if (need > s->cap) {
        uint64_t old_cap = s->cap;
        uint64_t new_cap = 0ULL;
        uint8_t new_mmap = 0U;
        uint8_t *nm = NULL;
        if (!s->via_mmap && need < R6_MMAP_THRESHOLD) {
            nm = (uint8_t *)realloc(s->data, (size_t)need);
            if (!nm) {
                r6_lock_release(&sh->lock);
                r6_trap_fatal();
            }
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
        if (new_cap >= old_cap) {
            r6_atomic_add_u64(&g_live_bytes, new_cap - old_cap);
        } else {
            r6_atomic_sub_u64(&g_live_bytes, old_cap - new_cap);
        }
        s->data = nm;
        s->cap = new_cap;
        s->via_mmap = new_mmap;
    } else if (new_bytes > s->len) {
        memset(s->data + s->len, 0, (size_t)(new_bytes - s->len));
    }
    s->len = new_bytes;
    r6_lock_release(&sh->lock);
    return h;
}

int64_t r6_free(uint64_t h) {
    uint64_t shard = 0ULL, local_idx = 0ULL, gen64 = 0ULL;
    decode_vheap_handle(h, &shard, &local_idx, &gen64);
    R6Shard *sh = &g_shards[shard];

    r6_lock_acquire(&sh->lock);
    R6Slot *s = resolve_in_locked_shard(sh, local_idx, gen64);
    if (!s || s->tether_cnt > 0U) {
        r6_lock_release(&sh->lock);
        r6_trap_safety();
    }

    uint8_t *old_data = s->data;
    uint64_t old_cap = s->cap;
    uint8_t old_mmap = s->via_mmap;

    s->data = NULL;
    s->len = 0ULL;
    s->cap = 0ULL;
    s->alive = 0U;
    s->via_mmap = 0U;
    s->tether_cnt = 0U;
    s->gen = (s->gen >= R6_GEN_MAX) ? 1U : (s->gen + 1U);

    r6_atomic_sub_u64(&g_live_bytes, old_cap);
    r6_atomic_sub_u64(&g_live_handles, 1ULL);

    shard_free_push_locked(sh, local_idx);
    r6_lock_release(&sh->lock);

    backing_free(old_data, old_cap, old_mmap);
    return 0;
}

uint64_t r6_len(uint64_t h) {
    uint64_t shard = 0ULL, local_idx = 0ULL, gen64 = 0ULL;
    decode_vheap_handle(h, &shard, &local_idx, &gen64);
    R6Shard *sh = &g_shards[shard];

    r6_lock_acquire(&sh->lock);
    R6Slot *s = resolve_in_locked_shard(sh, local_idx, gen64);
    if (!s) {
        r6_lock_release(&sh->lock);
        r6_trap_safety();
    }
    uint64_t len = s->len;
    r6_lock_release(&sh->lock);
    return len;
}

int64_t r6_get8(uint64_t h, uint64_t idx) {
    uint64_t shard = 0ULL, local_idx = 0ULL, gen64 = 0ULL;
    decode_vheap_handle(h, &shard, &local_idx, &gen64);
    R6Shard *sh = &g_shards[shard];

    r6_lock_acquire(&sh->lock);
    R6Slot *s = resolve_in_locked_shard(sh, local_idx, gen64);
    if (!s || idx >= s->len) {
        r6_lock_release(&sh->lock);
        r6_trap_safety();
    }
    int64_t val = (int64_t)s->data[idx];
    r6_lock_release(&sh->lock);
    return val;
}

int64_t r6_set8(uint64_t h, uint64_t idx, int64_t v) {
    uint64_t shard = 0ULL, local_idx = 0ULL, gen64 = 0ULL;
    decode_vheap_handle(h, &shard, &local_idx, &gen64);
    R6Shard *sh = &g_shards[shard];

    r6_lock_acquire(&sh->lock);
    R6Slot *s = resolve_in_locked_shard(sh, local_idx, gen64);
    if (!s || idx >= s->len) {
        r6_lock_release(&sh->lock);
        r6_trap_safety();
    }
    s->data[idx] = (uint8_t)((uint64_t)v & 0xFFULL);
    r6_lock_release(&sh->lock);
    return 0;
}

int64_t r6_get32(uint64_t h, uint64_t idx) {
    uint64_t shard = 0ULL, local_idx = 0ULL, gen64 = 0ULL;
    decode_vheap_handle(h, &shard, &local_idx, &gen64);
    if (idx > (UINT64_MAX - 4ULL) / 4ULL) r6_trap_safety();
    uint64_t off = idx * 4ULL;
    R6Shard *sh = &g_shards[shard];

    r6_lock_acquire(&sh->lock);
    R6Slot *s = resolve_in_locked_shard(sh, local_idx, gen64);
    if (!s || off + 4ULL > s->len) {
        r6_lock_release(&sh->lock);
        r6_trap_safety();
    }
    uint32_t raw = 0U;
    memcpy(&raw, s->data + off, 4U);
    r6_lock_release(&sh->lock);
    return (int64_t)(int32_t)raw;
}

int64_t r6_set32(uint64_t h, uint64_t idx, int64_t v) {
    uint64_t shard = 0ULL, local_idx = 0ULL, gen64 = 0ULL;
    decode_vheap_handle(h, &shard, &local_idx, &gen64);
    if (idx > (UINT64_MAX - 4ULL) / 4ULL) r6_trap_safety();
    uint64_t off = idx * 4ULL;
    R6Shard *sh = &g_shards[shard];

    r6_lock_acquire(&sh->lock);
    R6Slot *s = resolve_in_locked_shard(sh, local_idx, gen64);
    if (!s || off + 4ULL > s->len) {
        r6_lock_release(&sh->lock);
        r6_trap_safety();
    }
    uint32_t raw = (uint32_t)(uint64_t)v;
    memcpy(s->data + off, &raw, 4U);
    r6_lock_release(&sh->lock);
    return 0;
}

int64_t r6_get64(uint64_t h, uint64_t idx) {
    uint64_t shard = 0ULL, local_idx = 0ULL, gen64 = 0ULL;
    decode_vheap_handle(h, &shard, &local_idx, &gen64);
    if (idx > (UINT64_MAX - 8ULL) / 8ULL) r6_trap_safety();
    uint64_t off = idx * 8ULL;
    R6Shard *sh = &g_shards[shard];

    r6_lock_acquire(&sh->lock);
    R6Slot *s = resolve_in_locked_shard(sh, local_idx, gen64);
    if (!s || off + 8ULL > s->len) {
        r6_lock_release(&sh->lock);
        r6_trap_safety();
    }
    uint64_t raw = 0ULL;
    memcpy(&raw, s->data + off, 8U);
    r6_lock_release(&sh->lock);
    return (int64_t)raw;
}

int64_t r6_set64(uint64_t h, uint64_t idx, int64_t v) {
    uint64_t shard = 0ULL, local_idx = 0ULL, gen64 = 0ULL;
    decode_vheap_handle(h, &shard, &local_idx, &gen64);
    if (idx > (UINT64_MAX - 8ULL) / 8ULL) r6_trap_safety();
    uint64_t off = idx * 8ULL;
    R6Shard *sh = &g_shards[shard];

    r6_lock_acquire(&sh->lock);
    R6Slot *s = resolve_in_locked_shard(sh, local_idx, gen64);
    if (!s || off + 8ULL > s->len) {
        r6_lock_release(&sh->lock);
        r6_trap_safety();
    }
    uint64_t raw = (uint64_t)v;
    memcpy(s->data + off, &raw, 8U);
    r6_lock_release(&sh->lock);
    return 0;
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

int64_t r6_copy(uint64_t dst, uint64_t dst_off, uint64_t src, uint64_t src_off, uint64_t n) {
    uint64_t d_sh = 0ULL, d_loc = 0ULL, d_gen = 0ULL;
    uint64_t s_sh = 0ULL, s_loc = 0ULL, s_gen = 0ULL;
    decode_vheap_handle(dst, &d_sh, &d_loc, &d_gen);
    decode_vheap_handle(src, &s_sh, &s_loc, &s_gen);

    lock_two_shards(d_sh, s_sh);
    R6Slot *sd = resolve_in_locked_shard(&g_shards[d_sh], d_loc, d_gen);
    R6Slot *ss = resolve_in_locked_shard(&g_shards[s_sh], s_loc, s_gen);
    if (!sd || !ss) {
        unlock_two_shards(d_sh, s_sh);
        r6_trap_safety();
    }
    if (dst_off > sd->len || n > sd->len - dst_off ||
        src_off > ss->len || n > ss->len - src_off ||
        (uint64_t)(size_t)n != n) {
        unlock_two_shards(d_sh, s_sh);
        r6_trap_safety();
    }
    if (n > 0ULL) {
        memmove(sd->data + dst_off, ss->data + src_off, (size_t)n);
    }
    unlock_two_shards(d_sh, s_sh);
    return 0;
}

/* ============================================================================
 * 2. Scope Tethering (Pinned Base Pointer; Free/Realloc Traps With exit 2)
 * ============================================================================
 */

uint8_t *r6_tether_enter(uint64_t h, uint64_t *out_len) {
    uint64_t shard = 0ULL, local_idx = 0ULL, gen64 = 0ULL;
    decode_vheap_handle(h, &shard, &local_idx, &gen64);
    R6Shard *sh = &g_shards[shard];

    r6_lock_acquire(&sh->lock);
    R6Slot *s = resolve_in_locked_shard(sh, local_idx, gen64);
    if (!s || s->tether_cnt == UINT16_MAX) {
        r6_lock_release(&sh->lock);
        r6_trap_safety();
    }
    s->tether_cnt++;
    uint8_t *ptr = s->data;
    uint64_t len = s->len;
    r6_lock_release(&sh->lock);

    if (out_len) *out_len = len;
    return ptr;
}

uint64_t r6_tether_ptr(uint64_t h) {
    uint8_t *p = r6_tether_enter(h, NULL);
    return (uint64_t)(uintptr_t)p;
}

int64_t r6_tether_exit(uint64_t h) {
    uint64_t shard = 0ULL, local_idx = 0ULL, gen64 = 0ULL;
    decode_vheap_handle(h, &shard, &local_idx, &gen64);
    R6Shard *sh = &g_shards[shard];

    r6_lock_acquire(&sh->lock);
    R6Slot *s = resolve_in_locked_shard(sh, local_idx, gen64);
    if (!s || s->tether_cnt == 0U) {
        r6_lock_release(&sh->lock);
        r6_trap_safety();
    }
    s->tether_cnt--;
    r6_lock_release(&sh->lock);
    return 0;
}

/* ============================================================================
 * 3. Thread-Local Bump-Pointer Scratch Region Frames (1 MiB VM Slabs)
 *    Does NOT consume handle slots and does NOT increment g_alloc_count.
 * ============================================================================
 */

static const uint64_t R6_REGION_SLAB_BYTES = 1048576ULL; /* 1 MiB */

typedef struct R6RegionSlab {
    uint8_t             *mem;
    uint64_t             cap;
    struct R6RegionSlab *prev;
} R6RegionSlab;

typedef struct {
    R6RegionSlab *slab;
    uint64_t      off;
    uint64_t      depth;
} R6RegionMark;

static R6_TLS R6RegionSlab *tls_reg_cur       = NULL;
static R6_TLS uint64_t      tls_reg_off       = 0ULL;
static R6_TLS uint64_t      tls_reg_depth     = 0ULL;
static R6_TLS uint64_t      tls_reg_slab_n    = 0ULL;
static R6_TLS R6RegionMark *tls_reg_marks     = NULL;
static R6_TLS uint64_t      tls_reg_marks_len = 0ULL;
static R6_TLS uint64_t      tls_reg_marks_cap = 0ULL;

uint64_t r6_region_enter(void) {
    if (tls_reg_marks_len == tls_reg_marks_cap) {
        uint64_t ncap = tls_reg_marks_cap ? tls_reg_marks_cap * 2ULL : 64ULL;
        R6RegionMark *nm = (R6RegionMark *)realloc(tls_reg_marks, (size_t)ncap * sizeof(R6RegionMark));
        if (!nm) r6_trap_fatal();
        tls_reg_marks = nm;
        tls_reg_marks_cap = ncap;
    }
    uint64_t mark_id = ++tls_reg_depth;
    tls_reg_marks[tls_reg_marks_len].slab = tls_reg_cur;
    tls_reg_marks[tls_reg_marks_len].off = tls_reg_off;
    tls_reg_marks[tls_reg_marks_len].depth = mark_id;
    tls_reg_marks_len++;
    return mark_id;
}

uint8_t *r6_region_alloc(uint64_t bytes) {
    uint64_t aligned = (bytes + 7ULL) & ~7ULL;
    if (aligned < bytes) r6_trap_fatal();
    if (aligned == 0ULL) aligned = 8ULL;

    if (!tls_reg_cur || tls_reg_off + aligned > tls_reg_cur->cap || tls_reg_off + aligned < tls_reg_off) {
        uint64_t slab_cap = aligned > R6_REGION_SLAB_BYTES ? round_up_page(aligned) : R6_REGION_SLAB_BYTES;
        uint8_t *mem = os_vm_alloc(slab_cap);
        R6RegionSlab *slab = (R6RegionSlab *)malloc(sizeof(R6RegionSlab));
        if (!slab) {
            os_vm_free(mem, slab_cap);
            r6_trap_fatal();
        }
        slab->mem = mem;
        slab->cap = slab_cap;
        slab->prev = tls_reg_cur;
        tls_reg_cur = slab;
        tls_reg_off = 0ULL;
        tls_reg_slab_n++;
    }

    uint8_t *out = tls_reg_cur->mem + tls_reg_off;
    tls_reg_off += aligned;
    return out;
}

uint64_t r6_region_alloc_u64(uint64_t bytes) {
    uint8_t *p = r6_region_alloc(bytes);
    return (uint64_t)(uintptr_t)p;
}

int64_t r6_region_exit(uint64_t mark) {
    if (tls_reg_marks_len == 0ULL || tls_reg_marks[tls_reg_marks_len - 1ULL].depth != mark) {
        r6_trap_safety();
    }
    R6RegionMark m = tls_reg_marks[--tls_reg_marks_len];
    while (tls_reg_cur != m.slab) {
        R6RegionSlab *prev = tls_reg_cur->prev;
        os_vm_free(tls_reg_cur->mem, tls_reg_cur->cap);
        free(tls_reg_cur);
        tls_reg_cur = prev;
        tls_reg_slab_n--;
    }
    tls_reg_off = m.off;
    return 0;
}

/* ============================================================================
 * 4. Thread-Local Lexical Service / Effect Handler Stack
 * ============================================================================
 */

enum { R6_SVC_SLOTS = 256 };

typedef struct {
    uint16_t slot;
    uint64_t prev;
} R6SvcUndo;

static R6_TLS uint64_t   tls_svc_cur[R6_SVC_SLOTS];
static R6_TLS R6SvcUndo *tls_svc_stk = NULL;
static R6_TLS uint64_t   tls_svc_len = 0ULL;
static R6_TLS uint64_t   tls_svc_cap = 0ULL;

int64_t r6_svc_push(uint64_t slot_id, uint64_t fn_ptr) {
    if (slot_id >= (uint64_t)R6_SVC_SLOTS || fn_ptr == 0ULL) r6_trap_safety();
    if (tls_svc_len == tls_svc_cap) {
        uint64_t ncap = tls_svc_cap ? tls_svc_cap * 2ULL : 64ULL;
        R6SvcUndo *ns = (R6SvcUndo *)realloc(tls_svc_stk, (size_t)ncap * sizeof(R6SvcUndo));
        if (!ns) r6_trap_fatal();
        tls_svc_stk = ns;
        tls_svc_cap = ncap;
    }
    tls_svc_stk[tls_svc_len].slot = (uint16_t)slot_id;
    tls_svc_stk[tls_svc_len].prev = tls_svc_cur[slot_id];
    tls_svc_len++;
    tls_svc_cur[slot_id] = fn_ptr;
    return 0;
}

int64_t r6_svc_pop(uint64_t slot_id) {
    if (slot_id >= (uint64_t)R6_SVC_SLOTS || tls_svc_len == 0ULL) r6_trap_safety();
    R6SvcUndo u = tls_svc_stk[tls_svc_len - 1ULL];
    if ((uint64_t)u.slot != slot_id) r6_trap_safety();
    tls_svc_len--;
    tls_svc_cur[slot_id] = u.prev;
    return 0;
}

uint64_t r6_svc_get(uint64_t slot_id) {
    if (slot_id >= (uint64_t)R6_SVC_SLOTS) r6_trap_safety();
    uint64_t fp = tls_svc_cur[slot_id];
    if (fp == 0ULL) r6_trap_safety();
    return fp;
}

static void r6_tls_cleanup(void) {
    while (tls_reg_cur != NULL) {
        R6RegionSlab *prev = tls_reg_cur->prev;
        os_vm_free(tls_reg_cur->mem, tls_reg_cur->cap);
        free(tls_reg_cur);
        tls_reg_cur = prev;
    }
    tls_reg_off = 0ULL;
    tls_reg_depth = 0ULL;
    tls_reg_slab_n = 0ULL;

    free(tls_reg_marks);
    tls_reg_marks = NULL;
    tls_reg_marks_len = 0ULL;
    tls_reg_marks_cap = 0ULL;

    free(tls_svc_stk);
    tls_svc_stk = NULL;
    tls_svc_len = 0ULL;
    tls_svc_cap = 0ULL;
    memset(tls_svc_cur, 0, sizeof(tls_svc_cur));
}

/* ============================================================================
 * 5. Telemetry, Stream I/O, Strings, Root State & Bit-Cast Helpers
 * ============================================================================
 */

uint64_t r6_vheap_live_bytes(void) {
    return r6_atomic_load_u64(&g_live_bytes);
}

uint64_t r6_vheap_live_handles(void) {
    return r6_atomic_load_u64(&g_live_handles);
}

uint64_t r6_vheap_alloc_count(void) {
    return r6_atomic_load_u64(&g_alloc_count);
}

static int write_all(int fd, const char *buf, size_t len) {
#ifdef _WIN32
    FILE *fp = (fd == 2) ? stderr : stdout;
    if (len > 0U && fwrite(buf, 1U, len, fp) != len) return -1;
    fflush(fp);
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

static int64_t r6_print_str_fd(uint64_t h, int fd) {
    uint64_t len = 0ULL;
    uint8_t *p = r6_tether_enter(h, &len);
    int rc = 0;
    if (len < 512ULL) {
        char sbuf[512];
        if (len > 0ULL) memcpy(sbuf, p, (size_t)len);
        sbuf[len] = '\n';
        rc = write_all(fd, sbuf, (size_t)len + 1U);
    } else if (len <= 65536ULL) {
        char *heap_buf = (char *)malloc((size_t)len + 1U);
        if (!heap_buf) {
            (void)r6_tether_exit(h);
            r6_trap_fatal();
        }
        memcpy(heap_buf, p, (size_t)len);
        heap_buf[len] = '\n';
        rc = write_all(fd, heap_buf, (size_t)len + 1U);
        free(heap_buf);
    } else {
        rc = write_all(fd, (const char *)p, (size_t)len);
        if (rc == 0) rc = write_all(fd, "\n", 1U);
    }
    (void)r6_tether_exit(h);
    if (rc != 0) r6_trap_fatal();
    return 0;
}

int64_t r6_print_str(uint64_t h) {
#ifdef _WIN32
    return r6_print_str_fd(h, 1);
#else
    return r6_print_str_fd(h, STDOUT_FILENO);
#endif
}

int64_t r6_eprint_str(uint64_t h) {
#ifdef _WIN32
    return r6_print_str_fd(h, 2);
#else
    return r6_print_str_fd(h, STDERR_FILENO);
#endif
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

uint64_t r6_str_from_ro(uint64_t ptr_u64, uint64_t len) {
    const void *src = (len > 0ULL) ? (const void *)(uintptr_t)ptr_u64 : NULL;
    return r6_alloc_with_bytes(src, len);
}

int64_t r6_str_eq(uint64_t a_h, uint64_t b_h) {
    uint64_t a_sh = 0ULL, a_loc = 0ULL, a_gen = 0ULL;
    uint64_t b_sh = 0ULL, b_loc = 0ULL, b_gen = 0ULL;
    decode_vheap_handle(a_h, &a_sh, &a_loc, &a_gen);
    decode_vheap_handle(b_h, &b_sh, &b_loc, &b_gen);

    lock_two_shards(a_sh, b_sh);
    R6Slot *a = resolve_in_locked_shard(&g_shards[a_sh], a_loc, a_gen);
    R6Slot *b = resolve_in_locked_shard(&g_shards[b_sh], b_loc, b_gen);
    if (!a || !b) {
        unlock_two_shards(a_sh, b_sh);
        r6_trap_safety();
    }
    int64_t eq = 0;
    if (a->len == b->len) {
        eq = (a->len == 0ULL || memcmp(a->data, b->data, (size_t)a->len) == 0) ? 1 : 0;
    }
    unlock_two_shards(a_sh, b_sh);
    return eq;
}

uint64_t r6_str_concat(uint64_t a_h, uint64_t b_h) {
    uint64_t a_sh = 0ULL, a_loc = 0ULL, a_gen = 0ULL;
    uint64_t b_sh = 0ULL, b_loc = 0ULL, b_gen = 0ULL;
    decode_vheap_handle(a_h, &a_sh, &a_loc, &a_gen);
    decode_vheap_handle(b_h, &b_sh, &b_loc, &b_gen);

    lock_two_shards(a_sh, b_sh);
    R6Slot *a = resolve_in_locked_shard(&g_shards[a_sh], a_loc, a_gen);
    R6Slot *b = resolve_in_locked_shard(&g_shards[b_sh], b_loc, b_gen);
    if (!a || !b) {
        unlock_two_shards(a_sh, b_sh);
        r6_trap_safety();
    }
    uint64_t alen = a->len;
    uint64_t blen = b->len;
    if (alen > UINT64_MAX - blen) {
        unlock_two_shards(a_sh, b_sh);
        r6_trap_fatal();
    }
    uint64_t total = alen + blen;
    uint64_t cap = 0ULL;
    uint8_t via_mmap = 0U;
    uint8_t *mem = backing_alloc(total ? total : 1ULL, &cap, &via_mmap);
    if (alen > 0ULL) memcpy(mem, a->data, (size_t)alen);
    if (blen > 0ULL) memcpy(mem + alen, b->data, (size_t)blen);
    unlock_two_shards(a_sh, b_sh);

    return r6_install_backing(mem, total, cap, via_mmap);
}

static r6_atomic_u64_t g_root_h = 0;

static void r6_verify_live_handle(uint64_t h) {
    uint64_t shard = 0ULL, local_idx = 0ULL, gen64 = 0ULL;
    decode_vheap_handle(h, &shard, &local_idx, &gen64);
    R6Shard *sh = &g_shards[shard];
    r6_lock_acquire(&sh->lock);
    R6Slot *s = resolve_in_locked_shard(sh, local_idx, gen64);
    r6_lock_release(&sh->lock);
    if (!s) r6_trap_safety();
}

int64_t r6_root_set(uint64_t h) {
    r6_verify_live_handle(h);
    r6_atomic_store_u64(&g_root_h, h);
    return 0;
}

uint64_t r6_root_get(void) {
    uint64_t h = r6_atomic_load_u64(&g_root_h);
    if (h == 0ULL) r6_trap_safety();
    r6_verify_live_handle(h);
    return h;
}

int64_t r6_sget(uint64_t idx) {
    uint64_t h = r6_atomic_load_u64(&g_root_h);
    if (h == 0ULL) r6_trap_safety();
    return r6_get64(h, idx);
}

int64_t r6_sput(uint64_t idx, int64_t v) {
    uint64_t h = r6_atomic_load_u64(&g_root_h);
    if (h == 0ULL) r6_trap_safety();
    return r6_set64(h, idx, v);
}

/* ============================================================================
 * 6. CLI, Filesystem, Env, Clock, Sleep & Child Process Execution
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
    return r6_alloc_with_bytes(s, (uint64_t)len);
}

// A successful conversion must preserve every byte. Reject embedded NUL
// before allocating or calling the OS. The caller holds the shard lock.
static int r6_has_zero_scalar(const uint8_t *p, uint64_t n) {
    for (uint64_t i = 0; i < n; ++i) if (p[i] == 0) return 1;
    return 0;
}

#if defined(__linux__) && defined(__x86_64__) && defined(__GNUC__) && !defined(R6_DISABLE_AVX)
#include <cpuid.h>
#include <immintrin.h>

// CPUID alone cannot tell us whether the OS saves vector registers.
static int r6_avx_state_enabled(unsigned leaf1_ecx) {
    const unsigned required = (1u << 26) | (1u << 27) | (1u << 28); // XSAVE, OSXSAVE, AVX
    return (leaf1_ecx & required) == required;
}

static unsigned r6_byte_width(unsigned leaf7_ebx, unsigned xcr0) {
    const unsigned avx2 = 1u << 5;
    const unsigned avx512 = (1u << 16) | (1u << 30); // F and BW
    if (!(leaf7_ebx & avx2) || (xcr0 & 6u) != 6u) return 1;
    // XMM, YMM, opmask, ZMM high halves and registers 16..31.
    return (leaf7_ebx & avx512) == avx512 && (xcr0 & 0xe6u) == 0xe6u ? 64 : 32;
}

static unsigned r6_detect_byte_width(void) {
    unsigned a, b, c, d, lo, hi;
    if (__get_cpuid_max(0, NULL) < 7) return 1;
    __cpuid(1, a, b, c, d);
    if (!r6_avx_state_enabled(c)) return 1;
    __asm__ volatile ("xgetbv" : "=a"(lo), "=d"(hi) : "c"(0));
    (void)hi;
    __cpuid_count(7, 0, a, b, c, d);
    return r6_byte_width(b, lo);
}

// Target attributes isolate all wide instructions from the baseline path.
// Only complete chunks are loaded, including when data ends at a guard page.
__attribute__((target("avx2"), noinline))
static int r6_has_zero_avx2(const uint8_t *p, uint64_t n) {
    while (n >= 32) {
        __m256i bytes = _mm256_loadu_si256((const __m256i *)(const void *)p);
        if (_mm256_movemask_epi8(_mm256_cmpeq_epi8(bytes, _mm256_setzero_si256()))) return 1;
        p += 32;
        n -= 32;
    }
    return r6_has_zero_scalar(p, n);
}

__attribute__((target("avx512f,avx512bw"), noinline))
static int r6_has_zero_avx512(const uint8_t *p, uint64_t n) {
    while (n >= 64) {
        if (_mm512_cmpeq_epi8_mask(_mm512_loadu_si512(p), _mm512_setzero_si512())) return 1;
        p += 64;
        n -= 64;
    }
    return r6_has_zero_scalar(p, n);
}
#endif

static int r6_has_zero(const uint8_t *p, uint64_t n) {
#if defined(__linux__) && defined(__x86_64__) && defined(__GNUC__) && !defined(R6_DISABLE_AVX)
    // Resolve short strings and early failures without touching CPUID or TLS.
    uint64_t prefix = n >= 40 ? 8 : n;
    if (r6_has_zero_scalar(p, prefix)) return 1;
    if (n == prefix) return 0;
    p += prefix;
    n -= prefix;
    static R6_TLS unsigned width;
    if (!width) width = r6_detect_byte_width();
    if (width == 64 && n >= 64) return r6_has_zero_avx512(p, n);
    if (width >= 32) return r6_has_zero_avx2(p, n);
#endif
    return r6_has_zero_scalar(p, n);
}

static char *r6_handle_to_cstr(uint64_t h) {
    uint64_t shard = 0ULL, local_idx = 0ULL, gen64 = 0ULL;
    decode_vheap_handle(h, &shard, &local_idx, &gen64);
    R6Shard *sh = &g_shards[shard];

    r6_lock_acquire(&sh->lock);
    R6Slot *s = resolve_in_locked_shard(sh, local_idx, gen64);
    if (!s) {
        r6_lock_release(&sh->lock);
        r6_trap_safety();
    }
    if (r6_has_zero(s->data, s->len)) {
        r6_lock_release(&sh->lock);
        return NULL;
    }
    if (s->len >= (uint64_t)SIZE_MAX) {
        r6_lock_release(&sh->lock);
        r6_trap_fatal();
    }
    size_t len = (size_t)s->len;
    char *out = (char *)malloc(len + 1U);
    if (!out) {
        r6_lock_release(&sh->lock);
        r6_trap_fatal();
    }
    if (len > 0U) memcpy(out, s->data, len);
    out[len] = '\0';
    r6_lock_release(&sh->lock);
    return out;
}

static uint8_t *r6_handle_copy_raw(uint64_t h, size_t *out_len) {
    uint64_t shard = 0ULL, local_idx = 0ULL, gen64 = 0ULL;
    decode_vheap_handle(h, &shard, &local_idx, &gen64);
    R6Shard *sh = &g_shards[shard];

    r6_lock_acquire(&sh->lock);
    R6Slot *s = resolve_in_locked_shard(sh, local_idx, gen64);
    if (!s) {
        r6_lock_release(&sh->lock);
        r6_trap_safety();
    }
    if ((uint64_t)(size_t)s->len != s->len) {
        r6_lock_release(&sh->lock);
        r6_trap_fatal();
    }
    size_t len = (size_t)s->len;
    uint8_t *buf = (uint8_t *)malloc(len ? len : 1U);
    if (!buf) {
        r6_lock_release(&sh->lock);
        r6_trap_fatal();
    }
    if (len > 0U) memcpy(buf, s->data, len);
    r6_lock_release(&sh->lock);
    *out_len = len;
    return buf;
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
    uint64_t h = r6_alloc_with_bytes(buf, (uint64_t)total);
    free(buf);
    return h;
}

int64_t r6_file_write(uint64_t path_h, uint64_t data_h) {
    uint64_t dlen = 0ULL;
    uint8_t *dptr = r6_tether_enter(data_h, &dlen);
    char *path = r6_handle_to_cstr(path_h);
    if (!path) {
        (void)r6_tether_exit(data_h);
        return -1;
    }
#ifdef _WIN32
    FILE *fp = fopen(path, "wb");
    free(path);
    if (!fp) {
        (void)r6_tether_exit(data_h);
        return -1;
    }
    int rc = 0;
    if (dlen > 0ULL && fwrite(dptr, 1U, (size_t)dlen, fp) != (size_t)dlen) rc = -1;
    if (fclose(fp) != 0) rc = -1;
    (void)r6_tether_exit(data_h);
    return rc;
#else
    int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    free(path);
    if (fd < 0) {
        (void)r6_tether_exit(data_h);
        return -1;
    }
    int rc = 0;
    if (dlen > 0ULL) {
        rc = write_all(fd, (const char *)dptr, (size_t)dlen);
    }
    if (close(fd) != 0) rc = -1;
    (void)r6_tether_exit(data_h);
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
    uint64_t dlen = 0ULL;
    uint8_t *dptr = r6_tether_enter(data_h, &dlen);
    int rc = 0;
    if (dlen > 0ULL) {
#ifdef _WIN32
        rc = write_all(1, (const char *)dptr, (size_t)dlen);
#else
        rc = write_all(STDOUT_FILENO, (const char *)dptr, (size_t)dlen);
#endif
    }
    (void)r6_tether_exit(data_h);
    if (rc != 0) r6_trap_fatal();
    return (int64_t)dlen;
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
    if (freq.QuadPart <= 1000000000LL) {
        uint64_t q = (uint64_t)(ctr.QuadPart / freq.QuadPart);
        uint64_t r = (uint64_t)(ctr.QuadPart % freq.QuadPart);
        return q * 1000000000ULL + (r * 1000000000ULL) / (uint64_t)freq.QuadPart;
    }
    return (uint64_t)(((double)ctr.QuadPart / (double)freq.QuadPart) * 1e9);
#else
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0) return 0ULL;
    return (uint64_t)ts.tv_sec * 1000000000ULL + (uint64_t)ts.tv_nsec;
#endif
}

uint64_t r6_env(uint64_t name_h) {
    char *name = r6_handle_to_cstr(name_h);
    if (!name) return 0ULL;
    if (name[0] == '\0') {
        free(name);
        return 0ULL;
    }
#ifdef _WIN32
    DWORD need = GetEnvironmentVariableA(name, NULL, 0U);
    if (need == 0U) {
        DWORD err = GetLastError();
        free(name);
        if (err == ERROR_ENVVAR_NOT_FOUND) return 0ULL;
        return r6_alloc(0ULL);
    }
    char *buf = (char *)malloc((size_t)need);
    if (!buf) {
        free(name);
        r6_trap_fatal();
    }
    DWORD got = GetEnvironmentVariableA(name, buf, need);
    DWORD err = (got == 0U) ? GetLastError() : 0U;
    free(name);
    if (got == 0U && err == ERROR_ENVVAR_NOT_FOUND) {
        free(buf);
        return 0ULL;
    }
    uint64_t h = r6_alloc_with_bytes(buf, (uint64_t)got);
    free(buf);
    return h;
#else
    const char *val = getenv(name);
    if (!val) {
        free(name);
        return 0ULL;
    }
    uint64_t h = r6_alloc_with_bytes(val, (uint64_t)strlen(val));
    free(name);
    return h;
#endif
}

int64_t r6_file_exists(uint64_t path_h) {
    char *path = r6_handle_to_cstr(path_h);
    if (!path) return 0;
    if (path[0] == '\0') {
        free(path);
        return 0;
    }
#ifdef _WIN32
    DWORD attr = GetFileAttributesA(path);
    free(path);
    return (attr != INVALID_FILE_ATTRIBUTES) ? 1 : 0;
#else
    struct stat st;
    int ok = (stat(path, &st) == 0);
    free(path);
    return ok ? 1 : 0;
#endif
}

int64_t r6_mkdir(uint64_t path_h) {
    char *path = r6_handle_to_cstr(path_h);
    if (!path) return -1;
    if (path[0] == '\0') {
        free(path);
        return -1;
    }
#ifdef _WIN32
    BOOL ok = CreateDirectoryA(path, NULL);
    DWORD err = ok ? 0U : GetLastError();
    free(path);
    if (ok || err == ERROR_ALREADY_EXISTS) return 0;
    return -1;
#else
    int rc = mkdir(path, 0755);
    int err = (rc == 0) ? 0 : errno;
    free(path);
    if (rc == 0 || err == EEXIST) return 0;
    return -1;
#endif
}

uint64_t r6_file_mtime_ns(uint64_t path_h) {
    char *path = r6_handle_to_cstr(path_h);
    if (!path) return 0ULL;
    if (path[0] == '\0') {
        free(path);
        return 0ULL;
    }
#ifdef _WIN32
    WIN32_FILE_ATTRIBUTE_DATA fad;
    BOOL ok = GetFileAttributesExA(path, GetFileExInfoStandard, &fad);
    free(path);
    if (!ok) return 0ULL;
    uint64_t ft = ((uint64_t)fad.ftLastWriteTime.dwHighDateTime << 32) |
                  (uint64_t)fad.ftLastWriteTime.dwLowDateTime;
    const uint64_t EPOCH_DIFF_100NS = 116444736000000000ULL;
    if (ft <= EPOCH_DIFF_100NS) return 0ULL;
    return (ft - EPOCH_DIFF_100NS) * 100ULL;
#elif defined(__APPLE__)
    struct stat st;
    int rc = stat(path, &st);
    free(path);
    if (rc != 0 || st.st_mtimespec.tv_sec < 0) return 0ULL;
    return (uint64_t)st.st_mtimespec.tv_sec * 1000000000ULL + (uint64_t)st.st_mtimespec.tv_nsec;
#else
    struct stat st;
    int rc = stat(path, &st);
    free(path);
    if (rc != 0 || st.st_mtim.tv_sec < 0) return 0ULL;
    return (uint64_t)st.st_mtim.tv_sec * 1000000000ULL + (uint64_t)st.st_mtim.tv_nsec;
#endif
}

int64_t r6_sleep_ms(int64_t ms) {
    if (ms < 0) r6_trap_safety();
    if (ms == 0) return 0;
#ifdef _WIN32
    int64_t rem = ms;
    while (rem > 0) {
        DWORD chunk = (rem > 0x7FFFFFFFLL) ? (DWORD)0x7FFFFFFFU : (DWORD)rem;
        Sleep(chunk);
        rem -= (int64_t)chunk;
    }
    return 0;
#else
    struct timespec req;
    struct timespec rem;
    req.tv_sec = (time_t)(ms / 1000);
    req.tv_nsec = (long)((ms % 1000) * 1000000LL);
    while (nanosleep(&req, &rem) == -1) {
        if (errno == EINTR) {
            req = rem;
            continue;
        }
        r6_trap_fatal();
    }
    return 0;
#endif
}

typedef struct {
    char **items;
    size_t count;
    size_t cap;
} R6ArgvList;

static void r6_argv_push(R6ArgvList *list, const char *s, size_t len) {
    if (list->count + 1U >= list->cap) {
        size_t ncap = list->cap ? list->cap * 2U : 16U;
        if (ncap < list->cap || ncap > SIZE_MAX / sizeof(char *)) r6_trap_fatal();
        char **ni = (char **)realloc(list->items, ncap * sizeof(char *));
        if (!ni) r6_trap_fatal();
        list->items = ni;
        list->cap = ncap;
    }
    char *cp = (char *)malloc(len + 1U);
    if (!cp) r6_trap_fatal();
    if (len > 0U) memcpy(cp, s, len);
    cp[len] = '\0';
    list->items[list->count++] = cp;
    list->items[list->count] = NULL;
}

static void r6_argv_free(R6ArgvList *list) {
    for (size_t i = 0U; i < list->count; i++) {
        free(list->items[i]);
    }
    free(list->items);
    list->items = NULL;
    list->count = 0U;
    list->cap = 0U;
}

static void r6_parse_argv_nul(const uint8_t *raw, size_t len, R6ArgvList *out) {
    out->items = NULL;
    out->count = 0U;
    out->cap = 0U;
    if (len == 0U) return;

    size_t eff = len;
    if (raw[eff - 1U] == 0U) eff--;
    if (eff == 0U) return;

    size_t start = 0U;
    for (size_t i = 0U; i < eff; i++) {
        if (raw[i] == 0U) {
            r6_argv_push(out, (const char *)(raw + start), i - start);
            start = i + 1U;
        }
    }
    r6_argv_push(out, (const char *)(raw + start), eff - start);
}

#ifdef _WIN32
typedef struct {
    char  *data;
    size_t len;
    size_t cap;
} R6CmdBuf;

static void r6_cmdbuf_append(R6CmdBuf *b, const char *s, size_t n) {
    if (n == 0U) return;
    if (b->len > SIZE_MAX - n - 1U) r6_trap_fatal();
    size_t need = b->len + n + 1U;
    if (need > b->cap) {
        size_t ncap = b->cap ? b->cap * 2U : 128U;
        while (ncap < need) {
            if (ncap > SIZE_MAX / 2U) { ncap = need; break; }
            ncap *= 2U;
        }
        char *nd = (char *)realloc(b->data, ncap);
        if (!nd) r6_trap_fatal();
        b->data = nd;
        b->cap = ncap;
    }
    memcpy(b->data + b->len, s, n);
    b->len += n;
    b->data[b->len] = '\0';
}

static void r6_win_quote_append(R6CmdBuf *b, const char *arg, int add_space) {
    if (add_space) r6_cmdbuf_append(b, " ", 1U);
    int need_quote = (arg[0] == '\0');
    for (const char *p = arg; *p && !need_quote; p++) {
        if (*p == ' ' || *p == '\t' || *p == '"') need_quote = 1;
    }
    if (!need_quote) {
        r6_cmdbuf_append(b, arg, strlen(arg));
        return;
    }
    r6_cmdbuf_append(b, "\"", 1U);
    size_t backslashes = 0U;
    for (const char *p = arg; *p; p++) {
        if (*p == '\\') {
            backslashes++;
        } else if (*p == '"') {
            for (size_t k = 0U; k < backslashes * 2U + 1U; k++) r6_cmdbuf_append(b, "\\", 1U);
            r6_cmdbuf_append(b, "\"", 1U);
            backslashes = 0U;
        } else {
            for (size_t k = 0U; k < backslashes; k++) r6_cmdbuf_append(b, "\\", 1U);
            backslashes = 0U;
            r6_cmdbuf_append(b, p, 1U);
        }
    }
    for (size_t k = 0U; k < backslashes * 2U; k++) r6_cmdbuf_append(b, "\\", 1U);
    r6_cmdbuf_append(b, "\"", 1U);
}
#endif

int64_t r6_spawn_wait(uint64_t argv_nul_h) {
    size_t raw_len = 0U;
    uint8_t *raw = r6_handle_copy_raw(argv_nul_h, &raw_len);
    R6ArgvList args;
    r6_parse_argv_nul(raw, raw_len, &args);
    free(raw);

    if (args.count == 0U || args.items[0][0] == '\0') {
        r6_argv_free(&args);
        return -1;
    }

#ifdef _WIN32
    R6CmdBuf cmd = { NULL, 0U, 0U };
    for (size_t i = 0U; i < args.count; i++) {
        r6_win_quote_append(&cmd, args.items[i], i > 0U ? 1 : 0);
    }
    r6_argv_free(&args);
    if (!cmd.data) return -1;

    STARTUPINFOA si;
    PROCESS_INFORMATION pi;
    memset(&si, 0, sizeof(si));
    memset(&pi, 0, sizeof(pi));
    si.cb = (DWORD)sizeof(si);

    BOOL ok = CreateProcessA(NULL, cmd.data, NULL, NULL, TRUE, 0U, NULL, NULL, &si, &pi);
    free(cmd.data);
    if (!ok) return -1;

    DWORD wr = WaitForSingleObject(pi.hProcess, INFINITE);
    DWORD exit_code = 0U;
    BOOL got = (wr == WAIT_OBJECT_0) ? GetExitCodeProcess(pi.hProcess, &exit_code) : FALSE;
    (void)CloseHandle(pi.hThread);
    (void)CloseHandle(pi.hProcess);
    if (!got) return -1;
    return (int64_t)(exit_code & 0xFFU);
#else
    int errpipe[2];
    if (pipe(errpipe) != 0) {
        r6_argv_free(&args);
        return -1;
    }
    (void)fcntl(errpipe[0], F_SETFD, FD_CLOEXEC);
    (void)fcntl(errpipe[1], F_SETFD, FD_CLOEXEC);

    (void)fflush(NULL);
    pid_t pid = fork();
    if (pid < 0) {
        close(errpipe[0]);
        close(errpipe[1]);
        r6_argv_free(&args);
        return -1;
    }
    if (pid == 0) {
        close(errpipe[0]);
        execvp(args.items[0], args.items);
        int e = errno ? errno : ENOENT;
        ssize_t wr = write(errpipe[1], &e, sizeof(e));
        (void)wr;
        close(errpipe[1]);
        _exit(127);
    }

    close(errpipe[1]);
    r6_argv_free(&args);

    int child_err = 0;
    ssize_t r = 0;
    for (;;) {
        r = read(errpipe[0], &child_err, sizeof(child_err));
        if (r < 0 && errno == EINTR) continue;
        break;
    }
    close(errpipe[0]);

    int status = 0;
    pid_t w = -1;
    for (;;) {
        w = waitpid(pid, &status, 0);
        if (w < 0 && errno == EINTR) continue;
        break;
    }
    if (r > 0 || w < 0) return -1;
    if (WIFEXITED(status)) return (int64_t)WEXITSTATUS(status);
    return -1;
#endif
}

/* ============================================================================
 * 7. Generational Sync Handle Table (Threads, Atomic64, Mutex, Chan64)
 *
 * Strict lock ordering:
 *   `g_sync_lock` is a leaf lock: NEVER held while acquiring object locks,
 *   waiting on condition variables, joining OS threads, or locking vheap shards.
 *   Object locks NEVER acquire `g_sync_lock` or vheap shard locks.
 * ============================================================================
 */

static const uint64_t R6_SYNC_TAG           = 1ULL << 39;
static const uint64_t R6_SYNC_SLOT_MASK     = (1ULL << 24) - 1ULL;
static const uint64_t R6_SYNC_RESERVED_MASK = ((1ULL << 39) - 1ULL) & ~((1ULL << 24) - 1ULL);
static const uint32_t R6_SYNC_GEN_MAX       = 0x007FFFFFU;

enum {
    R6_SYNC_MAX_SLOTS = 131072U,
    R6_MAX_CHAN_CAP   = 65536
};

enum {
    R6_SYNC_NONE   = 0,
    R6_SYNC_THREAD = 1,
    R6_SYNC_ATOMIC = 2,
    R6_SYNC_MUTEX  = 3,
    R6_SYNC_CHAN   = 4
};

typedef int64_t (*r6_thread_fn_t)(int64_t);
_Static_assert(sizeof(r6_thread_fn_t) == sizeof(uintptr_t),
               "function pointer size must match uintptr_t");

typedef struct {
    r6_os_thread_t os_thread;
    r6_os_tid_t    os_tid;
    r6_thread_fn_t fn;
    int64_t        arg;
    int64_t        result;
} R6Thread;

typedef struct {
    r6_atomic_i64_t val;
} R6Atomic;

typedef struct {
    r6_lock_t lock;
    r6_cond_t cv;
    uint64_t  owner;
    uint32_t  waiters;
    uint8_t   locked;
} R6Mutex;

typedef struct {
    r6_lock_t lock;
    r6_cond_t not_full;
    r6_cond_t not_empty;
    int64_t  *buf;
    uint32_t  cap;
    uint32_t  head;
    uint32_t  tail;
    uint32_t  count;
    uint32_t  waiters_send;
    uint32_t  waiters_recv;
    uint8_t   closed;
} R6Chan;

typedef struct {
    void    *obj;
    uint32_t refs;
    uint32_t gen;
    uint8_t  kind;
    uint8_t  alive;
} R6SyncSlot;

static r6_lock_t   g_sync_lock       = R6_LOCK_INITIALIZER;
static R6SyncSlot *g_sync_slots      = NULL;
static uint32_t    g_sync_slot_cap   = 0U;
static uint32_t    g_sync_slot_next  = 1U; /* slot 0 permanently invalid */

static uint32_t   *g_sync_free_q     = NULL;
static uint32_t    g_sync_free_cap   = 0U;
static uint32_t    g_sync_free_head  = 0U;
static uint32_t    g_sync_free_tail  = 0U;
static uint32_t    g_sync_free_count = 0U;

static uint32_t r6_sync_next_gen(uint32_t g) {
    return (g >= R6_SYNC_GEN_MAX) ? 1U : (g + 1U);
}

static void r6_sync_grow_slots_locked(void) {
    uint32_t new_cap = g_sync_slot_cap ? g_sync_slot_cap * 2U : 256U;
    if (new_cap > R6_SYNC_MAX_SLOTS) new_cap = R6_SYNC_MAX_SLOTS;
    if (new_cap <= g_sync_slot_cap) {
        r6_lock_release(&g_sync_lock);
        r6_trap_fatal();
    }
    R6SyncSlot *ns = (R6SyncSlot *)realloc(g_sync_slots, (size_t)new_cap * sizeof(R6SyncSlot));
    if (!ns) {
        r6_lock_release(&g_sync_lock);
        r6_trap_fatal();
    }
    memset(ns + g_sync_slot_cap, 0, (size_t)(new_cap - g_sync_slot_cap) * sizeof(R6SyncSlot));
    g_sync_slots = ns;
    g_sync_slot_cap = new_cap;
}

static void r6_sync_free_push_locked(uint32_t slot) {
    if (g_sync_free_count == g_sync_free_cap) {
        uint32_t new_cap = g_sync_free_cap ? g_sync_free_cap * 2U : 256U;
        if (new_cap > R6_SYNC_MAX_SLOTS) new_cap = R6_SYNC_MAX_SLOTS;
        if (new_cap <= g_sync_free_cap) {
            r6_lock_release(&g_sync_lock);
            r6_trap_fatal();
        }
        uint32_t *nq = (uint32_t *)malloc((size_t)new_cap * sizeof(uint32_t));
        if (!nq) {
            r6_lock_release(&g_sync_lock);
            r6_trap_fatal();
        }
        for (uint32_t i = 0U; i < g_sync_free_count; i++) {
            nq[i] = g_sync_free_q[(g_sync_free_head + i) % g_sync_free_cap];
        }
        free(g_sync_free_q);
        g_sync_free_q = nq;
        g_sync_free_cap = new_cap;
        g_sync_free_head = 0U;
        g_sync_free_tail = g_sync_free_count;
    }
    g_sync_free_q[g_sync_free_tail] = slot;
    g_sync_free_tail = (g_sync_free_tail + 1U) % g_sync_free_cap;
    g_sync_free_count++;
}

static uint32_t r6_sync_free_pop_locked(void) {
    uint32_t slot = g_sync_free_q[g_sync_free_head];
    g_sync_free_head = (g_sync_free_head + 1U) % g_sync_free_cap;
    g_sync_free_count--;
    return slot;
}

static void r6_sync_destroy_object(uint8_t kind, void *obj) {
    if (!obj) return;
    switch (kind) {
    case R6_SYNC_THREAD:
        free(obj);
        break;
    case R6_SYNC_ATOMIC:
        free(obj);
        break;
    case R6_SYNC_MUTEX: {
        R6Mutex *m = (R6Mutex *)obj;
        r6_cond_destroy(&m->cv);
        r6_lock_destroy(&m->lock);
        free(m);
        break;
    }
    case R6_SYNC_CHAN: {
        R6Chan *ch = (R6Chan *)obj;
        r6_cond_destroy(&ch->not_empty);
        r6_cond_destroy(&ch->not_full);
        r6_lock_destroy(&ch->lock);
        free(ch->buf);
        free(ch);
        break;
    }
    default:
        r6_trap_fatal();
    }
}

static void decode_sync_handle(uint64_t h, uint32_t *out_slot, uint32_t *out_gen) {
    if (h == 0ULL || (h & R6_SYNC_TAG) == 0ULL || (h & R6_SYNC_RESERVED_MASK) != 0ULL) {
        r6_trap_safety();
    }
    uint64_t slot64 = h & R6_SYNC_SLOT_MASK;
    uint64_t gen64 = h >> R6_SLOT_BITS;
    if (slot64 == 0ULL || slot64 >= (uint64_t)R6_SYNC_MAX_SLOTS ||
        gen64 == 0ULL || gen64 > (uint64_t)R6_SYNC_GEN_MAX) {
        r6_trap_safety();
    }
    *out_slot = (uint32_t)slot64;
    *out_gen = (uint32_t)gen64;
}

static uint64_t r6_sync_alloc(uint8_t kind, void *obj) {
    r6_lock_acquire(&g_sync_lock);
    uint32_t slot = 0U;
    if (g_sync_free_count > 0U) {
        slot = r6_sync_free_pop_locked();
    } else {
        if (g_sync_slot_next >= g_sync_slot_cap) {
            r6_sync_grow_slots_locked();
        }
        slot = g_sync_slot_next++;
        g_sync_slots[slot].gen = 1U;
    }
    R6SyncSlot *s = &g_sync_slots[slot];
    if (s->gen == 0U) s->gen = 1U;
    s->obj = obj;
    s->refs = 0U;
    s->kind = kind;
    s->alive = 1U;
    uint64_t h = (((uint64_t)s->gen) << R6_SLOT_BITS) | R6_SYNC_TAG | (uint64_t)slot;
    r6_lock_release(&g_sync_lock);
    return h;
}

static void *r6_sync_acquire(uint64_t h, uint8_t expect_kind, uint32_t *out_slot) {
    uint32_t slot = 0U, gen = 0U;
    decode_sync_handle(h, &slot, &gen);

    r6_lock_acquire(&g_sync_lock);
    if (slot >= g_sync_slot_next) {
        r6_lock_release(&g_sync_lock);
        r6_trap_safety();
    }
    R6SyncSlot *s = &g_sync_slots[slot];
    if (!s->alive || s->gen != gen || s->kind != expect_kind || s->obj == NULL) {
        r6_lock_release(&g_sync_lock);
        r6_trap_safety();
    }
    s->refs++;
    void *obj = s->obj;
    r6_lock_release(&g_sync_lock);

    *out_slot = slot;
    return obj;
}

static void r6_sync_release(uint32_t slot) {
    void *destroy_obj = NULL;
    uint8_t destroy_kind = R6_SYNC_NONE;

    r6_lock_acquire(&g_sync_lock);
    R6SyncSlot *s = &g_sync_slots[slot];
    if (s->refs == 0U) {
        r6_lock_release(&g_sync_lock);
        r6_trap_fatal();
    }
    s->refs--;
    if (s->refs == 0U && !s->alive && s->obj != NULL) {
        destroy_obj = s->obj;
        destroy_kind = s->kind;
        s->obj = NULL;
        s->kind = R6_SYNC_NONE;
        r6_sync_free_push_locked(slot);
    }
    r6_lock_release(&g_sync_lock);

    if (destroy_obj != NULL) {
        r6_sync_destroy_object(destroy_kind, destroy_obj);
    }
}

static void *r6_sync_begin_free(uint64_t h, uint8_t expect_kind, uint32_t *out_slot) {
    uint32_t slot = 0U, gen = 0U;
    decode_sync_handle(h, &slot, &gen);

    r6_lock_acquire(&g_sync_lock);
    if (slot >= g_sync_slot_next) {
        r6_lock_release(&g_sync_lock);
        r6_trap_safety();
    }
    R6SyncSlot *s = &g_sync_slots[slot];
    if (!s->alive || s->gen != gen || s->kind != expect_kind || s->obj == NULL) {
        r6_lock_release(&g_sync_lock);
        r6_trap_safety();
    }
    s->alive = 0U;
    s->gen = r6_sync_next_gen(s->gen);
    s->refs++;
    void *obj = s->obj;
    r6_lock_release(&g_sync_lock);

    *out_slot = slot;
    return obj;
}

static void r6_sync_rollback(uint64_t h) {
    uint32_t slot = (uint32_t)(h & R6_SYNC_SLOT_MASK);
    r6_lock_acquire(&g_sync_lock);
    R6SyncSlot *s = &g_sync_slots[slot];
    s->obj = NULL;
    s->refs = 0U;
    s->kind = R6_SYNC_NONE;
    s->alive = 0U;
    s->gen = r6_sync_next_gen(s->gen);
    r6_sync_free_push_locked(slot);
    r6_lock_release(&g_sync_lock);
}

/* ============================================================================
 * 8. OS Threads (Spawn, Join, Thread ID, CPU Count, Yield)
 * ============================================================================
 */

static void r6_run_spawned_thread(R6Thread *t) {
    (void)r6_self_tid();
    t->result = t->fn(t->arg);
    r6_tls_cleanup();
}

#if defined(_WIN32)
static unsigned __stdcall r6_thread_trampoline(void *param) {
    r6_run_spawned_thread((R6Thread *)param);
    return 0U;
}

static int r6_os_spawn(r6_os_thread_t *out_th, r6_os_tid_t *out_tid, void *arg) {
    unsigned tid = 0U;
    uintptr_t h = _beginthreadex(NULL, 0U, r6_thread_trampoline, arg, 0U, &tid);
    if (h == 0U) return -1;
    *out_th = (HANDLE)h;
    *out_tid = (DWORD)tid;
    return 0;
}
#else
static void *r6_thread_trampoline(void *param) {
    r6_run_spawned_thread((R6Thread *)param);
    return NULL;
}

static int r6_os_spawn(r6_os_thread_t *out_th, r6_os_tid_t *out_tid, void *arg) {
    *out_tid = 0U;
    return (pthread_create(out_th, NULL, r6_thread_trampoline, arg) == 0) ? 0 : -1;
}
#endif

uint64_t r6_thread_spawn(uint64_t fn_ptr, int64_t arg) {
    if (fn_ptr == 0ULL) r6_trap_safety();
    (void)r6_self_tid(); /* ensure calling/main thread gets TID before child starts */

    uintptr_t raw_fn = (uintptr_t)fn_ptr;
    if ((uint64_t)raw_fn != fn_ptr) r6_trap_safety();
    r6_thread_fn_t fn = NULL;
    memcpy(&fn, &raw_fn, sizeof(fn));

    R6Thread *t = (R6Thread *)calloc(1U, sizeof(R6Thread));
    if (!t) r6_trap_fatal();
    t->fn = fn;
    t->arg = arg;
    t->result = 0;

    uint64_t h = r6_sync_alloc(R6_SYNC_THREAD, t);
    if (r6_os_spawn(&t->os_thread, &t->os_tid, t) != 0) {
        r6_sync_rollback(h);
        free(t);
        r6_trap_fatal();
    }
    return h;
}

int64_t r6_thread_join(uint64_t th) {
    uint32_t slot = 0U;
    R6Thread *t = (R6Thread *)r6_sync_begin_free(th, R6_SYNC_THREAD, &slot);
    if (r6_os_thread_is_self(t->os_thread, t->os_tid)) {
        r6_trap_safety();
    }
    r6_os_thread_join(t->os_thread);
    int64_t rc = t->result;
    r6_sync_release(slot);
    return rc;
}

uint64_t r6_thread_id(void) {
    return r6_self_tid();
}

int64_t r6_cpu_count(void) {
#ifdef _WIN32
    SYSTEM_INFO si;
    GetSystemInfo(&si);
    DWORD n = si.dwNumberOfProcessors;
    if (n < 1U) return 1;
    if (n > 1024U) return 1024;
    return (int64_t)n;
#else
    long n = sysconf(_SC_NPROCESSORS_ONLN);
    if (n < 1L) return 1;
    if (n > 1024L) return 1024;
    return (int64_t)n;
#endif
}

int64_t r6_yield(void) {
#ifdef _WIN32
    (void)SwitchToThread();
#else
    (void)sched_yield();
#endif
    return 0;
}

/* ============================================================================
 * 9. Atomic64 (Sequentially Consistent, Checked Signed i64 Add)
 * ============================================================================
 */

static int r6_i64_add_overflow(int64_t a, int64_t b, int64_t *out) {
    if ((b > 0 && a > INT64_MAX - b) || (b < 0 && a < INT64_MIN - b)) {
        return 1;
    }
    uint64_t res = (uint64_t)a + (uint64_t)b;
    *out = (int64_t)res;
    return 0;
}

uint64_t r6_atomic_new(int64_t init) {
    R6Atomic *a = (R6Atomic *)calloc(1U, sizeof(R6Atomic));
    if (!a) r6_trap_fatal();
    r6_atomic_init_i64(&a->val, init);
    return r6_sync_alloc(R6_SYNC_ATOMIC, a);
}

int64_t r6_atomic_free(uint64_t h) {
    uint32_t slot = 0U;
    (void)r6_sync_begin_free(h, R6_SYNC_ATOMIC, &slot);
    r6_sync_release(slot);
    return 0;
}

int64_t r6_atomic_load(uint64_t h) {
    uint32_t slot = 0U;
    R6Atomic *a = (R6Atomic *)r6_sync_acquire(h, R6_SYNC_ATOMIC, &slot);
    int64_t v = r6_atomic_load_i64(&a->val);
    r6_sync_release(slot);
    return v;
}

int64_t r6_atomic_store(uint64_t h, int64_t v) {
    uint32_t slot = 0U;
    R6Atomic *a = (R6Atomic *)r6_sync_acquire(h, R6_SYNC_ATOMIC, &slot);
    r6_atomic_store_i64(&a->val, v);
    r6_sync_release(slot);
    return 0;
}

/* Checked signed i64 atomic add: returns PREVIOUS value; traps exit 3 on overflow. */
int64_t r6_atomic_add(uint64_t h, int64_t delta) {
    uint32_t slot = 0U;
    R6Atomic *a = (R6Atomic *)r6_sync_acquire(h, R6_SYNC_ATOMIC, &slot);
    int64_t cur = r6_atomic_load_i64(&a->val);
    for (;;) {
        int64_t desired = 0;
        if (r6_i64_add_overflow(cur, delta, &desired)) {
            r6_sync_release(slot);
            r6_trap_fatal();
        }
        int64_t expected = cur;
        if (r6_atomic_cas_i64(&a->val, &expected, desired)) {
            r6_sync_release(slot);
            return cur;
        }
        cur = expected;
    }
}

int64_t r6_atomic_cas(uint64_t h, int64_t expected, int64_t desired) {
    uint32_t slot = 0U;
    R6Atomic *a = (R6Atomic *)r6_sync_acquire(h, R6_SYNC_ATOMIC, &slot);
    int64_t exp = expected;
    int ok = r6_atomic_cas_i64(&a->val, &exp, desired);
    r6_sync_release(slot);
    return ok ? 1 : 0;
}

/* ============================================================================
 * 10. Non-Recursive Checked Mutexes
 * ============================================================================
 */

uint64_t r6_mutex_new(void) {
    R6Mutex *m = (R6Mutex *)calloc(1U, sizeof(R6Mutex));
    if (!m) r6_trap_fatal();
    r6_lock_init(&m->lock);
    r6_cond_init(&m->cv);
    m->owner = 0ULL;
    m->waiters = 0U;
    m->locked = 0U;
    return r6_sync_alloc(R6_SYNC_MUTEX, m);
}

int64_t r6_mutex_lock(uint64_t h) {
    uint32_t slot = 0U;
    uint64_t self = r6_self_tid();
    R6Mutex *m = (R6Mutex *)r6_sync_acquire(h, R6_SYNC_MUTEX, &slot);

    r6_lock_acquire(&m->lock);
    if (m->locked && m->owner == self) {
        r6_lock_release(&m->lock);
        r6_sync_release(slot);
        r6_trap_safety();
    }
    while (m->locked) {
        m->waiters++;
        r6_cond_wait(&m->cv, &m->lock);
        m->waiters--;
    }
    m->locked = 1U;
    m->owner = self;
    r6_lock_release(&m->lock);

    r6_sync_release(slot);
    return 0;
}

int64_t r6_mutex_unlock(uint64_t h) {
    uint32_t slot = 0U;
    uint64_t self = r6_self_tid();
    R6Mutex *m = (R6Mutex *)r6_sync_acquire(h, R6_SYNC_MUTEX, &slot);

    r6_lock_acquire(&m->lock);
    if (!m->locked || m->owner != self) {
        r6_lock_release(&m->lock);
        r6_sync_release(slot);
        r6_trap_safety();
    }
    m->locked = 0U;
    m->owner = 0ULL;
    if (m->waiters > 0U) {
        r6_cond_signal(&m->cv);
    }
    r6_lock_release(&m->lock);

    r6_sync_release(slot);
    return 0;
}

int64_t r6_mutex_free(uint64_t h) {
    uint32_t slot = 0U, gen = 0U;
    decode_sync_handle(h, &slot, &gen);

    r6_lock_acquire(&g_sync_lock);
    if (slot >= g_sync_slot_next) {
        r6_lock_release(&g_sync_lock);
        r6_trap_safety();
    }
    R6SyncSlot *s = &g_sync_slots[slot];
    if (!s->alive || s->gen != gen || s->kind != R6_SYNC_MUTEX || s->obj == NULL) {
        r6_lock_release(&g_sync_lock);
        r6_trap_safety();
    }
    if (s->refs > 0U) {
        r6_lock_release(&g_sync_lock);
        r6_trap_safety();
    }
    R6Mutex *m = (R6Mutex *)s->obj;
    if (m->locked) {
        r6_lock_release(&g_sync_lock);
        r6_trap_safety();
    }
    s->alive = 0U;
    s->gen = r6_sync_next_gen(s->gen);
    s->obj = NULL;
    s->kind = R6_SYNC_NONE;
    r6_sync_free_push_locked(slot);
    r6_lock_release(&g_sync_lock);

    r6_sync_destroy_object(R6_SYNC_MUTEX, m);
    return 0;
}

/* ============================================================================
 * 11. Bounded MPMC Ring-Buffer Channels (Chan64)
 * ============================================================================
 */

static void r6_chan_close_internal(R6Chan *ch) {
    r6_lock_acquire(&ch->lock);
    ch->closed = 1U;
    r6_cond_broadcast(&ch->not_full);
    r6_cond_broadcast(&ch->not_empty);
    r6_lock_release(&ch->lock);
}

uint64_t r6_chan_new(int64_t cap) {
    if (cap < 1 || cap > (int64_t)R6_MAX_CHAN_CAP) r6_trap_safety();
    R6Chan *ch = (R6Chan *)calloc(1U, sizeof(R6Chan));
    if (!ch) r6_trap_fatal();
    ch->buf = (int64_t *)calloc((size_t)cap, sizeof(int64_t));
    if (!ch->buf) {
        free(ch);
        r6_trap_fatal();
    }
    r6_lock_init(&ch->lock);
    r6_cond_init(&ch->not_full);
    r6_cond_init(&ch->not_empty);
    ch->cap = (uint32_t)cap;
    return r6_sync_alloc(R6_SYNC_CHAN, ch);
}

int64_t r6_chan_send(uint64_t h, int64_t val) {
    uint32_t slot = 0U;
    R6Chan *ch = (R6Chan *)r6_sync_acquire(h, R6_SYNC_CHAN, &slot);

    r6_lock_acquire(&ch->lock);
    while (ch->count == ch->cap && !ch->closed) {
        ch->waiters_send++;
        r6_cond_wait(&ch->not_full, &ch->lock);
        ch->waiters_send--;
    }
    if (ch->closed) {
        r6_lock_release(&ch->lock);
        r6_sync_release(slot);
        return 0;
    }
    ch->buf[ch->tail] = val;
    ch->tail = (ch->tail + 1U) % ch->cap;
    ch->count++;
    if (ch->waiters_recv > 0U) {
        r6_cond_signal(&ch->not_empty);
    }
    r6_lock_release(&ch->lock);

    r6_sync_release(slot);
    return 1;
}

int64_t r6_chan_recv(uint64_t h) {
    uint32_t slot = 0U;
    R6Chan *ch = (R6Chan *)r6_sync_acquire(h, R6_SYNC_CHAN, &slot);

    r6_lock_acquire(&ch->lock);
    while (ch->count == 0U && !ch->closed) {
        ch->waiters_recv++;
        r6_cond_wait(&ch->not_empty, &ch->lock);
        ch->waiters_recv--;
    }
    if (ch->count == 0U && ch->closed) {
        r6_lock_release(&ch->lock);
        r6_sync_release(slot);
        r6_trap_safety();
    }
    int64_t val = ch->buf[ch->head];
    ch->head = (ch->head + 1U) % ch->cap;
    ch->count--;
    if (ch->waiters_send > 0U) {
        r6_cond_signal(&ch->not_full);
    }
    r6_lock_release(&ch->lock);

    r6_sync_release(slot);
    return val;
}

int64_t r6_chan_recv_ok(uint64_t h, uint64_t out_h) {
    uint32_t slot = 0U;
    R6Chan *ch = (R6Chan *)r6_sync_acquire(h, R6_SYNC_CHAN, &slot);

    r6_lock_acquire(&ch->lock);
    while (ch->count == 0U && !ch->closed) {
        ch->waiters_recv++;
        r6_cond_wait(&ch->not_empty, &ch->lock);
        ch->waiters_recv--;
    }
    if (ch->count == 0U && ch->closed) {
        r6_lock_release(&ch->lock);
        r6_sync_release(slot);
        return 0;
    }
    int64_t val = ch->buf[ch->head];
    ch->head = (ch->head + 1U) % ch->cap;
    ch->count--;
    if (ch->waiters_send > 0U) {
        r6_cond_signal(&ch->not_full);
    }
    r6_lock_release(&ch->lock);

    r6_sync_release(slot);
    (void)r6_set64(out_h, 0ULL, val);
    return 1;
}

int64_t r6_chan_close(uint64_t h) {
    uint32_t slot = 0U;
    R6Chan *ch = (R6Chan *)r6_sync_acquire(h, R6_SYNC_CHAN, &slot);
    r6_chan_close_internal(ch);
    r6_sync_release(slot);
    return 0;
}

int64_t r6_chan_free(uint64_t h) {
    uint32_t slot = 0U;
    R6Chan *ch = (R6Chan *)r6_sync_begin_free(h, R6_SYNC_CHAN, &slot);
    r6_chan_close_internal(ch);
    r6_sync_release(slot);
    return 0;
}

/* ============================================================================
 * 12. Weak Entrypoint Dispatch (for Stage-6 compiled executables)
 * ============================================================================
 */

#if !defined(R6_NO_MAIN)
#if defined(_WIN32)
extern int64_t runelle_stage6_entry(void);

int main(int argc, char **argv) {
    g_r6_argc = argc;
    g_r6_argv = argv;
    (void)r6_self_tid();
    int64_t rc = runelle_stage6_entry();
    fflush(stdout);
    fflush(stderr);
    return (int)(rc & 0xFF);
}
#elif defined(__APPLE__)
extern int64_t runelle_stage6_entry(void);

int main(int argc, char **argv) {
    g_r6_argc = argc;
    g_r6_argv = argv;
    (void)r6_self_tid();
    if (signal(SIGPIPE, SIG_IGN) == SIG_ERR) return 3;
    int64_t rc = runelle_stage6_entry();
    return (int)(rc & 0xFF);
}
#else
extern int64_t runelle_stage6_entry(void) __attribute__((weak));

int main(int argc, char **argv) {
    g_r6_argc = argc;
    g_r6_argv = argv;
    (void)r6_self_tid();
    if (signal(SIGPIPE, SIG_IGN) == SIG_ERR) return 3;
    if (runelle_stage6_entry) {
        int64_t rc = runelle_stage6_entry();
        return (int)(rc & 0xFF);
    }
    return 2;
}
#endif
#endif
