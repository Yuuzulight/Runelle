#if defined(R6_TRUSTED_PAIR) && defined(__linux__) && !defined(_GNU_SOURCE)
#define _GNU_SOURCE /* dlinfo and dladdr1 for the opt-in pair ABI */
#endif
#if defined(_WIN32)
#define _CRT_SECURE_NO_WARNINGS
#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <ws2tcpip.h>
#ifdef _MSC_VER
#pragma comment(lib, "ws2_32.lib")
#pragma comment(lib, "bcrypt.lib")
#endif
#include <windows.h>
#include <process.h>
#else
#if defined(__APPLE__)
#define _DARWIN_C_SOURCE
#else
#ifndef _DEFAULT_SOURCE
#define _DEFAULT_SOURCE
#endif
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
 * C11 with platform system libraries. Optional TLS requires OpenSSL 3.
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

/* Optional linker-owned records from -g objects. Match exact native return
 * addresses only. No user handles, heap locks, paths or environment lookups.
 * Ordinary builds have no records and never enter the unwinder. */
#if defined(__GLIBC__) && defined(__ELF__)
#include <execinfo.h>
extern const unsigned char __start_r6sites[] __attribute__((weak,visibility("hidden")));
extern const unsigned char __stop_r6sites[] __attribute__((weak,visibility("hidden")));

static void r6_report_site(int code) {
    uintptr_t cursor = (uintptr_t)__start_r6sites;
    const uintptr_t end = (uintptr_t)__stop_r6sites;
    if (!cursor || end <= cursor) return;

    void *frames[32];
    const int count = backtrace(frames, 32);
    for (; end - cursor >= 8;) {
        int32_t rel;
        uint32_t size;
        memcpy(&rel, (const void *)cursor, 4);
        memcpy(&size, (const void *)(cursor + 4), 4);
        if (!size || size > end - cursor - 8) return;
        for (int i = 0; i < count; ++i) {
            if ((uintptr_t)frames[i] == cursor + (uintptr_t)(intptr_t)rel) {
                const char *msg = code == 2 ? "trap 2\n  at " : "trap 3\n  at ";
                ssize_t written = write(STDERR_FILENO, msg, 12);
                if (written == 12) written = write(STDERR_FILENO, (const void *)(cursor + 8), size);
                (void)written;
                return;
            }
        }
        cursor += 8 + size;
    }
}
#else
#define r6_report_site(code) ((void)0)
#endif

static R6_NORETURN void r6_trap_safety(void) {
    r6_report_site(2);
#ifdef _WIN32
    ExitProcess(2U);
#else
    _exit(2);
#endif
}

static R6_NORETURN void r6_trap_fatal(void) {
    r6_report_site(3);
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

/* Owned compiler literal in, owned byte string out. Argument nibbles
 * use Stage-6 TY_I32/I64/U64/BOOL. No user bytes reach printf as a
 * format. Eight decimal substitutions expand by at most 8 * 20 bytes. */
static uint64_t r6_format_values(uint64_t literal, uint64_t kinds,
                                 const uint64_t *values, size_t width) {
    const uint64_t len = r6_len(literal);
    if (len > 4096) r6_trap_safety();
    char result[4096 + 8 * 20 + 1];
    size_t used = 0, slot = 0;
    for (uint64_t i = 0; i < len; ++i) {
        unsigned char ch = (unsigned char)r6_get8(literal, i);
        if (ch != '{' && ch != '}') {
            result[used++] = (char)ch;
            continue;
        }
        if (++i >= len) r6_trap_safety();
        if (r6_get8(literal, i) == ch) {
            result[used++] = (char)ch;
            continue;
        }
        if (ch != '{' || slot >= width) r6_trap_safety();
        while (i < len && r6_get8(literal, i) != '}') ++i;
        if (i >= len) r6_trap_safety();
        const uint64_t v = values[slot++];
        const size_t room = sizeof(result) - used;
        int n = -1;
        switch (kinds & 15) {
            case 1: n = snprintf(result + used, room, "%" PRId32, (int32_t)v); break;
            case 2: n = snprintf(result + used, room, "%" PRId64, (int64_t)v); break;
            case 3: n = snprintf(result + used, room, "%" PRIu64, v); break;
            case 6: n = snprintf(result + used, room, "%s", v ? "true" : "false"); break;
            default: r6_trap_safety();
        }
        if (n < 0 || n > 20 || (size_t)n >= room) r6_trap_safety();
        used += (size_t)n;
        kinds >>= 4;
    }
    if (kinds != 0) r6_trap_safety();
    r6_free(literal);
    return r6_alloc_with_bytes(result, (uint64_t)used);
}

uint64_t r6_fmt4(uint64_t literal, uint64_t kinds, uint64_t a, uint64_t b,
                 uint64_t c, uint64_t d) {
    const uint64_t values[4] = {a, b, c, d};
    return r6_format_values(literal, kinds, values, 4);
}

uint64_t r6_fmt8(uint64_t literal, uint64_t kinds, uint64_t a, uint64_t b,
                 uint64_t c, uint64_t d, uint64_t e, uint64_t f,
                 uint64_t g, uint64_t h) {
    const uint64_t values[8] = {a, b, c, d, e, f, g, h};
    return r6_format_values(literal, kinds, values, 8);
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

/* Whole-file and streaming operations must resolve identical path bytes. */
#ifdef _WIN32
#include <io.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <wchar.h>
typedef wchar_t R6Path;
static R6Path *r6_native_path(uint64_t h) {
    char *s = r6_handle_to_cstr(h);
    if (!s) return NULL;
    int n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, s, -1, NULL, 0);
    wchar_t *p = n > 1 ? malloc(((size_t)n + 2) * sizeof(*p)) : NULL;
    if (p && !MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, s, -1, p, n)) {
        free(p);
        p = NULL;
    }
    free(s);
    return p;
}

static char *r6_path_bytes(const wchar_t *p) {
    int n = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, p, -1, NULL, 0, NULL, NULL);
    char *s = n > 0 ? malloc((size_t)n) : NULL;
    if (s && !WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, p, -1, s, n, NULL, NULL)) {
        free(s);
        s = NULL;
    }
    return s;
}
#else
#include <dirent.h>
typedef char R6Path;
static R6Path *r6_native_path(uint64_t h) {
    return r6_handle_to_cstr(h);
}
#endif

/* Request non-inheritance at open time, including when another thread
 * launches a child before a whole-file transfer completes. */
#ifdef _WIN32
static FILE *r6_open_whole(const R6Path *path, int writing) {
    return _wfopen(path, writing ? L"wbN" : L"rbN");
}
#else
static int r6_open_whole(const R6Path *path, int writing) {
    return writing ? open(path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644)
                   : open(path, O_RDONLY | O_CLOEXEC);
}
#endif

uint64_t r6_file_read(uint64_t path_h) {
    R6Path *path = r6_native_path(path_h);
    if (!path) return 0ULL;
#ifdef _WIN32
    FILE *fp = r6_open_whole(path, 0);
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
    int fd = r6_open_whole(path, 0);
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
    R6Path *path = r6_native_path(path_h);
    if (!path) {
        (void)r6_tether_exit(data_h);
        return -1;
    }
#ifdef _WIN32
    FILE *fp = r6_open_whole(path, 1);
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
    int fd = r6_open_whole(path, 1);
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
    R6Path *path = r6_native_path(path_h);
    if (!path) return 0;
    if (path[0] == '\0') {
        free(path);
        return 0;
    }
#ifdef _WIN32
    DWORD attr = GetFileAttributesW(path);
    free(path);
    return (attr != INVALID_FILE_ATTRIBUTES) ? 1 : 0;
#else
    struct stat st;
    int ok = (stat(path, &st) == 0);
    free(path);
    return ok ? 1 : 0;
#endif
}

uint64_t r6_file_mtime_ns(uint64_t path_h) {
    R6Path *path = r6_native_path(path_h);
    if (!path) return 0ULL;
    if (path[0] == '\0') {
        free(path);
        return 0ULL;
    }
#ifdef _WIN32
    WIN32_FILE_ATTRIBUTE_DATA fad;
    BOOL ok = GetFileAttributesExW(path, GetFileExInfoStandard, &fad);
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

/* Native I/O resources. Bit 39 and reserved bits 32 through 38 distinguish these
 * tokens from vheap and synchronization handles. Never recycle generations. */
typedef struct {
    void *ptr;
    uint64_t id;
    int busy;
} IOResource;
static IOResource io_table[1024];
static r6_lock_t io_lock = R6_LOCK_INITIALIZER;

static uint64_t io_insert(unsigned kind, void *ptr, int busy) {
    uint64_t id = 0;
    if (!ptr || kind <= 1 || kind > 127) return 0;
    r6_lock_acquire(&io_lock);
    for (unsigned i = 0; i < 1024; ++i) {
        IOResource *r = &io_table[i];
        uint64_t gen = (r->id >> 40) + 1;
        if (r->ptr || gen > 0x7fffff) continue;
        id = (gen << 40) | ((uint64_t)(128 + kind) << 32) | i;
        r->id = id;
        r->busy = busy;
        r->ptr = ptr;
        break;
    }
    r6_lock_release(&io_lock);
    return id;
}

static uint64_t io_register(unsigned kind, void *ptr) { return io_insert(kind, ptr, 0); }
static void *io_claim(unsigned kind, uint64_t h, int remove_entry) {
    IOResource *r = &io_table[h & 1023];
    void *ptr = NULL;
    r6_lock_acquire(&io_lock);
    if (r->ptr && r->id == h && ((h >> 32) & 255) == 128 + kind && !r->busy) {
        ptr = r->ptr;
        if (remove_entry) r->ptr = NULL;
        else r->busy = 1;
    }
    r6_lock_release(&io_lock);
    return ptr;
}
static void *io_take(unsigned kind, uint64_t h) { return io_claim(kind, h, 1); }
static void *io_acquire(unsigned kind, uint64_t h) { return io_claim(kind, h, 0); }
static void io_release(uint64_t h) {
    r6_lock_acquire(&io_lock);
    io_table[h & 1023].busy = 0;
    r6_lock_release(&io_lock);
}
static char *io_string(uint64_t h) { return r6_handle_to_cstr(h); }
static uint64_t io_bytes(const void *p, size_t n) { return r6_alloc_with_bytes(p,n); }


/* File resources are never OS descriptors
 * in the language. Each operation exclusively borrows one live stream. */
int64_t r6_mkdir(uint64_t path_h) {
    R6Path *path = r6_native_path(path_h);
    if (!path) return -1;
#ifdef _WIN32
    BOOL ok = CreateDirectoryW(path,NULL);
    if (!ok && GetLastError()==ERROR_ALREADY_EXISTS) {
        DWORD attr = GetFileAttributesW(path);
        ok = attr != INVALID_FILE_ATTRIBUTES && (attr & FILE_ATTRIBUTE_DIRECTORY);
    }
#else
    int ok = mkdir(path,0755)==0;
    if (!ok && errno==EEXIST) {
        struct stat info;
        ok = stat(path,&info)==0 && S_ISDIR(info.st_mode);
    }
#endif
    free(path);
    return ok ? 0 : -1;
}

uint64_t r6_cwd(void) {
#ifdef _WIN32
    wchar_t buf[32768];
    DWORD n = GetCurrentDirectoryW(32768, buf);
    if (!n || n >= 32768) return 0;
    char *s = r6_path_bytes(buf);
    uint64_t h = s ? io_bytes(s, strlen(s)) : 0;
    free(s);
    return h;
#else
    char buf[32768];
    return getcwd(buf, sizeof(buf)) ? io_bytes(buf, strlen(buf)) : 0;
#endif
}

int64_t r6_chdir(uint64_t path) {
    R6Path *p = r6_native_path(path);
    if (!p) return -1;
#ifdef _WIN32
    int rc = SetCurrentDirectoryW(p) ? 0 : -1;
#else
    int rc = chdir(p);
#endif
    free(p);
    return rc;
}

int64_t r6_remove(uint64_t path) {
    R6Path *p = r6_native_path(path);
    if (!p) return -1;
#ifdef _WIN32
    DWORD attr = GetFileAttributesW(p);
    int rc = attr != INVALID_FILE_ATTRIBUTES &&
        ((attr & FILE_ATTRIBUTE_DIRECTORY) ? RemoveDirectoryW(p) : DeleteFileW(p)) ? 0 : -1;
#else
    int rc = remove(p);
#endif
    free(p);
    return rc;
}

int64_t r6_rename(uint64_t from, uint64_t to) {
    R6Path *p = r6_native_path(from);
    R6Path *q = r6_native_path(to);
    int rc = -1;
    if (p && q) {
#ifdef _WIN32
        rc = MoveFileExW(p, q, MOVEFILE_REPLACE_EXISTING) ? 0 : -1;
#else
        rc = rename(p, q);
#endif
    }
    free(p);
    free(q);
    return rc;
}

enum { R6_FILE_LIMIT = 16 * 1024 * 1024, R6_FILE_KIND = 3 };
typedef struct { char *data; size_t len, cap; } R6Names;

static int r6_add_name(R6Names *out, const char *s) {
    if (!strcmp(s, ".") || !strcmp(s, "..")) return 1;
    size_t n = strlen(s) + 1;
    if (n > R6_FILE_LIMIT - out->len) return 0;
    if (out->len + n > out->cap) {
        size_t cap = out->cap ? out->cap : 256;
        while (cap < out->len + n) cap *= 2;
        char *data = realloc(out->data, cap);
        if (!data) return 0;
        out->data = data;
        out->cap = cap;
    }
    memcpy(out->data + out->len, s, n);
    out->len += n;
    return 1;
}

uint64_t r6_dir_list(uint64_t path) {
    R6Path *p = r6_native_path(path);
    if (!p) return 0;
    R6Names names = {0};
    int ok = 0;
#ifdef _WIN32
    DWORD attr = GetFileAttributesW(p);
    if (attr != INVALID_FILE_ATTRIBUTES && (attr & FILE_ATTRIBUTE_DIRECTORY)) {
        size_t len = wcslen(p);
        if (p[len - 1] != L'/' && p[len - 1] != L'\\') p[len++] = L'\\';
        p[len++] = L'*';
        p[len] = 0;
        WIN32_FIND_DATAW item;
        HANDLE dir = FindFirstFileW(p, &item);
        if (dir == INVALID_HANDLE_VALUE) {
            ok = GetLastError() == ERROR_FILE_NOT_FOUND;
        } else {
            for (;;) {
                char *s = r6_path_bytes(item.cFileName);
                int added = s && r6_add_name(&names, s);
                free(s);
                if (!added) break;
                if (!FindNextFileW(dir, &item)) {
                    ok = GetLastError() == ERROR_NO_MORE_FILES;
                    break;
                }
            }
            if (!FindClose(dir)) ok = 0;
        }
    }
#else
    DIR *dir = opendir(p);
    if (dir) {
        for (;;) {
            errno = 0;
            struct dirent *item = readdir(dir);
            if (!item) { ok = errno == 0; break; }
            if (!r6_add_name(&names, item->d_name)) break;
        }
        if (closedir(dir)) ok = 0;
    }
#endif
    free(p);
    uint64_t result = ok ? io_bytes(names.data, names.len) : 0;
    free(names.data);
    return result;
}

typedef struct { int fd; int mode; } R6File;

static int r6_dispose_file(R6File *f) {
#ifdef _WIN32
    int rc = _close(f->fd);
#else
    int rc = close(f->fd);
#endif
    free(f);
    return rc;
}

uint64_t r6_file_open(uint64_t path, int64_t mode) {
    /* Mode 4 remains invalid. Mode 5 creates a new write-only file atomically. */
    if ((mode < 0 || mode > 3) && mode != 5) return 0;
    R6Path *p = r6_native_path(path);
    if (!p) return 0;
    R6File *f = malloc(sizeof(*f));
    if (!f) { free(p); return 0; }
    /* Reserve before a potentially destructive open. A busy entry is invisible
     * to claim/take until fully initialized. Never hold io_lock over open. */
    uint64_t h = io_insert(R6_FILE_KIND, f, 1);
    if (!h) { free(f); free(p); return 0; }
    f->mode = (int)mode;
#ifdef _WIN32
    static const int flags[] = { _O_RDONLY, _O_WRONLY|_O_CREAT|_O_TRUNC,
                                 _O_WRONLY|_O_CREAT|_O_APPEND, _O_RDWR };
    int access_flags = mode == 5 ? _O_WRONLY|_O_CREAT|_O_EXCL : flags[mode];
    f->fd = _wopen(p, access_flags | _O_BINARY | _O_NOINHERIT, _S_IREAD | _S_IWRITE);
#else
    static const int flags[] = { O_RDONLY, O_WRONLY|O_CREAT|O_TRUNC,
                                 O_WRONLY|O_CREAT|O_APPEND, O_RDWR };
    int access_flags = mode == 5 ? O_WRONLY|O_CREAT|O_EXCL : flags[mode];
    f->fd = open(p, access_flags | O_CLOEXEC | O_NONBLOCK, 0600);
#endif
    free(p);
#ifdef _WIN32
    int regular = f->fd >= 0 && GetFileType((HANDLE)_get_osfhandle(f->fd)) == FILE_TYPE_DISK;
#else
    struct stat st;
    int regular = f->fd >= 0 && !fstat(f->fd, &st) && S_ISREG(st.st_mode);
#endif
    if (!regular) {
        r6_lock_acquire(&io_lock);
        io_table[h & 1023].ptr = NULL;
        io_table[h & 1023].busy = 0;
        r6_lock_release(&io_lock);
        if (f->fd >= 0) r6_dispose_file(f);
        else free(f);
        return 0;
    }
    io_release(h);
    return h;
}

int64_t r6_file_close(uint64_t h) {
    R6File *f = io_take(R6_FILE_KIND, h);
    return f ? r6_dispose_file(f) : -1;
}

uint64_t r6_stream_read(uint64_t h, uint64_t n) {
    if (n > R6_FILE_LIMIT) return 0;
    R6File *f = io_acquire(R6_FILE_KIND, h);
    if (!f) return 0;
    void *buf = (f->mode == 0 || f->mode == 3) ? malloc(n ? (size_t)n : 1) : NULL;
    int64_t got = -1;
    if (buf) {
#ifdef _WIN32
        got = _read(f->fd, buf, (unsigned)n);
#else
        do { got = read(f->fd, buf, (size_t)n); } while (got < 0 && errno == EINTR);
#endif
    }
    io_release(h);
    uint64_t data = got < 0 ? 0 : io_bytes(buf, (size_t)got);
    free(buf);
    return data;
}

int64_t r6_stream_write(uint64_t h, uint64_t data) {
    R6File *f = io_acquire(R6_FILE_KIND, h);
    if (!f) return -1;
    int64_t written = -1;
    if (f->mode && r6_len(data) <= R6_FILE_LIMIT) {
        size_t n;
        uint8_t *buf = r6_handle_copy_raw(data, &n);
        if (n <= R6_FILE_LIMIT) {
#ifdef _WIN32
            written = _write(f->fd, buf, (unsigned)n);
#else
            do { written = write(f->fd, buf, n); } while (written < 0 && errno == EINTR);
#endif
        }
        free(buf);
    }
    io_release(h);
    return written;
}

int64_t r6_seek(uint64_t h, int64_t offset, int64_t origin) {
    static const int origins[] = { SEEK_SET, SEEK_CUR, SEEK_END };
    if (origin < 0 || origin > 2) return -1;
    R6File *f = io_acquire(R6_FILE_KIND, h);
    if (!f) return -1;
#ifdef _WIN32
    int64_t pos = _lseeki64(f->fd, offset, origins[origin]);
#else
    int64_t pos = lseek(f->fd, offset, origins[origin]);
#endif
    io_release(h);
    return pos;
}

int64_t r6_fsync(uint64_t h) {
    R6File *f = io_acquire(R6_FILE_KIND, h);
    if (!f) return -1;
#ifdef _WIN32
    int rc = f->mode ? _commit(f->fd) : -1;
#else
    int rc = -1;
    if (f->mode) do { rc = fsync(f->fd); } while (rc && errno == EINTR);
#endif
    io_release(h);
    return rc;
}

/* Exact owned snapshot. Reading a live file mapping can fault on concurrent
 * truncation. Read through the descriptor so a short range fails normally.
 * The stream is exclusively claimed throughout, including cursor restoration. */
static uint64_t r6_map_snapshot(int fd, uint64_t offset, size_t n) {
#ifdef _WIN32
    int64_t size = _filelengthi64(fd);
    if (size < 0) return 0;
    uint64_t length = (uint64_t)size;
#else
    struct stat st;
    if (fstat(fd, &st) || st.st_size < 0) return 0;
    uint64_t length = (uint64_t)st.st_size;
#endif
    if (offset > length || n > length - offset) return 0;
    if (!n) return io_bytes(NULL, 0);
    uint8_t *buf = malloc(n);
    if (!buf) return 0;
#ifdef _WIN32
    int64_t saved = _lseeki64(fd, 0, SEEK_CUR);
    if (saved < 0 || _lseeki64(fd, (int64_t)offset, SEEK_SET) < 0) {
        free(buf);
        return 0;
    }
#endif
    size_t done = 0;
    while (done < n) {
#ifdef _WIN32
        int got = _read(fd, buf + done, (unsigned)(n - done));
#else
        ssize_t got = pread(fd, buf + done, n - done, (off_t)(offset + done));
        if (got < 0 && errno == EINTR) continue;
#endif
        if (got <= 0) break;
        done += (size_t)got;
    }
#ifdef _WIN32
    if (_lseeki64(fd, saved, SEEK_SET) != saved) done = 0;
#endif
    uint64_t data = done == n ? io_bytes(buf, n) : 0;
    free(buf);
    return data;
}

uint64_t r6_mmap(uint64_t h, uint64_t offset, uint64_t n) {
    if (n > R6_FILE_LIMIT) return 0;
    R6File *f = io_acquire(R6_FILE_KIND, h);
    if (!f) return 0;
    uint64_t data = (f->mode == 0 || f->mode == 3) ? r6_map_snapshot(f->fd, offset, (size_t)n) : 0;
    io_release(h);
    return data;
}

/* Synchronous socket operations over nonblocking descriptors. No vheap lock is held across a system call.
 * These are opaque generation-checked tokens, never OS descriptors. */
#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#ifdef _MSC_VER
#pragma comment(lib,"ws2_32.lib")
#endif
typedef SOCKET r6_socket_t;
typedef int net_len_t;
#define NET_INVALID INVALID_SOCKET
static int net_close_fd(r6_socket_t fd) { return closesocket(fd); }

static int net_ready(void) {
    static r6_lock_t startup = R6_LOCK_INITIALIZER;
    static int initialized;
    WSADATA data;
    r6_lock_acquire(&startup);
    if (!initialized) initialized = WSAStartup(MAKEWORD(2,2), &data) == 0;
    int ok = initialized;
    r6_lock_release(&startup);
    return ok;
}
#else
#include <netdb.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
typedef int r6_socket_t;
typedef socklen_t net_len_t;
#define NET_INVALID (-1)
static int net_close_fd(r6_socket_t fd) { return close(fd); }
static int net_ready(void) { return 1; }
#endif

enum { NET_LISTENER = 1, NET_STREAM, NET_UDP, NET_CAP = 1024 };
typedef struct {
    r6_socket_t fd;
    uint64_t token;
    int kind, family;
    unsigned active;
    struct sockaddr_storage peer;
    net_len_t peerlen;
} R6Net;
static R6Net net_pool[NET_CAP];
static r6_lock_t net_lock = R6_LOCK_INITIALIZER;

static uint64_t net_install(r6_socket_t fd, int kind, int family) {
    if (fd == NET_INVALID) return 0;
    r6_lock_acquire(&net_lock);
    for (unsigned i=0; i<NET_CAP; ++i) {
        R6Net *s = &net_pool[i];
        uint64_t generation = (s->token >> 40) + 1;
        if (s->kind || generation > 0x7fffff) continue;
        s->token = (generation << 40) | (0x81ULL << 32) | i;
        s->kind = kind;
        s->fd = fd;
        s->family = family;
        s->peerlen = 0;
        uint64_t token = s->token;
        r6_lock_release(&net_lock);
        return token;
    }
    r6_lock_release(&net_lock);
    net_close_fd(fd);
    return 0;
}

/* Pin the descriptor while the OS uses it. Close refuses outstanding pins. */
static R6Net *net_pin(uint64_t token, int kind) {
    R6Net *s = &net_pool[token % NET_CAP];
    r6_lock_acquire(&net_lock);
    if (!s->kind || s->token != token || (kind && kind != s->kind) || s->active == UINT_MAX)
        s = NULL;
    else ++s->active;
    r6_lock_release(&net_lock);
    return s;
}

static void net_unpin(R6Net *s) {
    r6_lock_acquire(&net_lock);
    --s->active;
    r6_lock_release(&net_lock);
}

int64_t r6_net_close(uint64_t token) {
    R6Net *s = &net_pool[token % NET_CAP];
    r6_lock_acquire(&net_lock);
    if (!s->kind || s->token != token || s->active) {
        r6_lock_release(&net_lock);
        return -1;
    }
    r6_socket_t fd = s->fd;
    s->kind = 0;
    r6_lock_release(&net_lock);
    return net_close_fd(fd) == 0 ? 0 : -1;
}

/* One monotonic budget across a sequence of synchronous network operations.
 * Store only the generational token. A freed cancellation source fails closed. */
typedef struct {
    uint64_t end, cancel;
    int status;
} NetBudget;
static R6_TLS NetBudget net_budget;

static int net_cancelled(uint64_t h) {
    if (!h) return 0;
    uint64_t i = h & R6_SYNC_SLOT_MASK;
    if (!(h & R6_SYNC_TAG) || (h & R6_SYNC_RESERVED_MASK) || !i) return -1;
    int result = -1;
    r6_lock_acquire(&g_sync_lock);
    if (i < g_sync_slot_next) {
        R6SyncSlot *s = &g_sync_slots[i];
        if (s->alive && s->gen == (h >> R6_SLOT_BITS) && s->kind == R6_SYNC_ATOMIC)
            result = r6_atomic_load_i64(&((R6Atomic *)s->obj)->val) != 0;
    }
    r6_lock_release(&g_sync_lock);
    return result;
}

int64_t r6_net_begin(int64_t ms, uint64_t cancel) {
    if (ms < 1 || ms > 86400000 || net_budget.end) return -1;
    int cancelled = net_cancelled(cancel);
    if (cancelled < 0) return -1;
    uint64_t now = r6_clock_ns(), duration = (uint64_t)ms * 1000000;
    if (!now || now > UINT64_MAX - duration) return -1;
    net_budget.end = now + duration;
    net_budget.cancel = cancel;
    net_budget.status = cancelled ? 2 : 0;
    return 0;
}

/* A zero return is sticky until end. A cancellation source bounds poll slices. */
static int net_remaining(void) {
    if (!net_budget.end) return INT_MAX;
    if (net_budget.status) return 0;
    uint64_t now = r6_clock_ns();
    if (net_cancelled(net_budget.cancel)) net_budget.status = 2;
    else if (!now || now >= net_budget.end) net_budget.status = 1;
    else {
        int ms = (int)((net_budget.end - now + 999999) / 1000000);
        return net_budget.cancel && ms > 10 ? 10 : ms;
    }
    return 0;
}

int64_t r6_net_end(void) {
    if (!net_budget.end) return -1;
    net_remaining();
    int status = net_budget.status;
    memset(&net_budget, 0, sizeof net_budget);
    return status;
}

static int net_wait(r6_socket_t fd, int events, int timeout) {
    uint64_t start = r6_clock_ns();
    for (;;) {
        int slice = net_remaining();
        if (!slice) return -1;
        if (timeout >= 0) {
            uint64_t elapsed = (r6_clock_ns() - start) / 1000000;
            int left = elapsed >= (uint64_t)timeout ? 0 : timeout - (int)elapsed;
            if (slice > left) slice = left;
        }
#ifdef _WIN32
        WSAPOLLFD p;
#else
        struct pollfd p;
#endif
        p.fd = fd;
        p.events = (short)(((events & 1) ? POLLIN : 0) | ((events & 2) ? POLLOUT : 0));
        p.revents = 0;
#ifdef _WIN32
        int rc = WSAPoll(&p, 1, slice);
#else
        int rc = poll(&p, 1, slice);
        if (rc < 0 && errno == EINTR && slice) continue;
#endif
        if (!net_remaining() || rc < 0 || (p.revents & POLLNVAL)) return -1;
        if (rc) return ((p.revents & POLLIN) ? 1 : 0) | ((p.revents & POLLOUT) ? 2 : 0)
            | ((p.revents & POLLHUP) ? 4 : 0) | ((p.revents & POLLERR) ? 8 : 0);
        if (timeout >= 0 && r6_clock_ns() - start >= (uint64_t)timeout * 1000000) return 0;
    }
}

static int net_connect(r6_socket_t fd, const struct sockaddr *addr, net_len_t len) {
    if (!connect(fd, addr, len)) return 0;
#ifdef _WIN32
    if (WSAGetLastError() != WSAEWOULDBLOCK) return -1;
#else
    if (errno != EINPROGRESS) return -1;
#endif
    int error = 0;
    net_len_t size = sizeof error;
    return net_wait(fd, 2, -1) > 0 &&
           !getsockopt(fd, SOL_SOCKET, SO_ERROR, (char *)&error, &size) && !error ? 0 : -1;
}

/* OS name services may not support interruption. Transfer a private copy to
 * a bounded detached worker. Only the last owner frees the answer and job. */
typedef struct {
    char host[254], service[6];
    struct addrinfo hints, *answer;
    int done, abandoned;
} NetQuery;
static unsigned net_jobs;

#ifdef _WIN32
static unsigned __stdcall net_lookup(void *arg) {
#else
static void *net_lookup(void *arg) {
#endif
    NetQuery *q = (NetQuery *)arg;
    struct addrinfo *answer = NULL;
    if (getaddrinfo(q->host, q->service, &q->hints, &answer)) answer = NULL;
    r6_lock_acquire(&net_lock);
    int abandoned = q->abandoned;
    q->answer = answer;
    q->done = 1;
    --net_jobs;
    r6_lock_release(&net_lock);
    if (abandoned) {
        if (answer) freeaddrinfo(answer);
        free(q);
    }
    return 0;
}

static int net_start_query(NetQuery *q) {
#ifdef _WIN32
    uintptr_t thread = _beginthreadex(NULL, 0, net_lookup, q, 0, NULL);
    if (!thread) return 0;
    CloseHandle((HANDLE)thread);
    return 1;
#else
    pthread_attr_t attr;
    pthread_t thread;
    if (pthread_attr_init(&attr)) return 0;
    int ok = !pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED) &&
             !pthread_create(&thread, &attr, net_lookup, q);
    pthread_attr_destroy(&attr);
    return ok;
#endif
}

static struct addrinfo *net_timed_query(const char *host, const char *service,
                                        const struct addrinfo *hints) {
    if (strlen(host) > 253 || !net_remaining()) return NULL;
    NetQuery *q = (NetQuery *)calloc(1, sizeof *q);
    if (!q) return NULL;
    memcpy(q->host, host, strlen(host)+1);
    memcpy(q->service, service, strlen(service)+1);
    q->hints = *hints;
    r6_lock_acquire(&net_lock);
    int reserved = net_jobs < 8;
    if (reserved) ++net_jobs;
    r6_lock_release(&net_lock);
    if (!reserved || !net_start_query(q)) {
        r6_lock_acquire(&net_lock);
        if (reserved) --net_jobs;
        r6_lock_release(&net_lock);
        free(q);
        return NULL;
    }
    for (;;) {
        int left = net_remaining();
        r6_lock_acquire(&net_lock);
        int done = q->done;
        if (!left && !done) q->abandoned = 1;
        r6_lock_release(&net_lock);
        if (done) {
            struct addrinfo *answer = q->answer;
            free(q);
            if (left) return answer;
            if (answer) freeaddrinfo(answer);
        }
        if (!left) return NULL;
        r6_sleep_ms(left > 2 ? 2 : left);
    }
}

static struct addrinfo *net_resolve(const char *host, int64_t port, int type, int family) {
    if (!host || !*host || port < 0 || port > 65535 || !net_ready()) return NULL;
    struct addrinfo hints, *list = NULL;
    memset(&hints, 0, sizeof hints);
    hints.ai_family = family;
    hints.ai_socktype = type;
    hints.ai_flags = AI_NUMERICSERV;
    char service[6];
    snprintf(service, sizeof service, "%u", (unsigned)port);
    if (net_budget.end) return net_timed_query(host, service, &hints);
    if (getaddrinfo(host, service, &hints, &list)) return NULL;
    return list;
}

static uint64_t net_numeric_host(const struct sockaddr *addr, net_len_t len) {
    char name[128];
    if (getnameinfo(addr, len, name, sizeof name, NULL, 0, NI_NUMERICHOST)) return 0;
    return io_bytes(name, strlen(name));
}

uint64_t r6_dns_lookup(uint64_t host) {
    char *name = io_string(host);
    struct addrinfo *list = net_resolve(name, 0, SOCK_STREAM, AF_UNSPEC);
    free(name);
    if (!list) return 0;
    uint64_t out = net_numeric_host(list->ai_addr, (net_len_t)list->ai_addrlen);
    freeaddrinfo(list);
    return out;
}

/* Apply non-inheritance also on accepted sockets. */
static r6_socket_t net_prepare(r6_socket_t fd) {
    if (fd == NET_INVALID) return fd;
#ifdef _WIN32
    u_long one = 1;
    if (SetHandleInformation((HANDLE)fd, HANDLE_FLAG_INHERIT, 0) &&
        !ioctlsocket(fd, FIONBIO, &one)) return fd;
#else
    int flags = fcntl(fd, F_GETFL);
    if (flags >= 0 && !fcntl(fd, F_SETFL, flags | O_NONBLOCK) &&
        !fcntl(fd, F_SETFD, FD_CLOEXEC)) {
#ifdef SO_NOSIGPIPE
        int one = 1;
        if (!setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof one)) return fd;
#else
        return fd;
#endif
    }
#endif
    net_close_fd(fd);
    return NET_INVALID;
}

static r6_socket_t net_open(const char *host, int64_t port, int kind, int *family) {
    int type = kind == NET_UDP ? SOCK_DGRAM : SOCK_STREAM;
    struct addrinfo *list = net_resolve(host, port, type, AF_UNSPEC);
    if (!list) return NET_INVALID;
    r6_socket_t fd = NET_INVALID;
    for (struct addrinfo *a = list; a && net_remaining(); a = a->ai_next) {
#ifdef _WIN32
        fd = WSASocketW(a->ai_family, type, a->ai_protocol, NULL, 0,
                        WSA_FLAG_OVERLAPPED | WSA_FLAG_NO_HANDLE_INHERIT);
#elif defined(SOCK_CLOEXEC)
        fd = socket(a->ai_family, type | SOCK_CLOEXEC, a->ai_protocol);
#else
        fd = socket(a->ai_family, type, a->ai_protocol);
#endif
        fd = net_prepare(fd);
        if (fd == NET_INVALID) continue;
        net_len_t len = (net_len_t)a->ai_addrlen;
        int rc = kind == NET_STREAM ? net_connect(fd,a->ai_addr,len) : bind(fd,a->ai_addr,len);
        if (!rc && net_remaining() && (kind != NET_LISTENER || !listen(fd, 64))) {
            *family = a->ai_family;
            break;
        }
        net_close_fd(fd);
        fd = NET_INVALID;
    }
    freeaddrinfo(list);
    return fd;
}

static r6_socket_t net_connect_fd(const char *name, int64_t port) {
    int family;
    return port ? net_open(name, port, NET_STREAM, &family) : NET_INVALID;
}

uint64_t r6_tcp_connect(uint64_t host, int64_t port) {
    char *name = io_string(host);
    r6_socket_t fd = net_connect_fd(name, port);
    free(name);
    return net_install(fd, NET_STREAM, AF_UNSPEC);
}

static uint64_t net_bind(uint64_t host, int64_t port, int kind) {
    char *name = io_string(host);
    int family = AF_UNSPEC;
    r6_socket_t fd = net_open(name, port, kind, &family);
    free(name);
    return net_install(fd, kind, family);
}

uint64_t r6_tcp_listen(uint64_t host, int64_t port) { return net_bind(host, port, NET_LISTENER); }
uint64_t r6_udp_bind(uint64_t host, int64_t port) { return net_bind(host, port, NET_UDP); }

uint64_t r6_tcp_accept(uint64_t token) {
    R6Net *s = net_pin(token, NET_LISTENER);
    if (!s) return 0;
    r6_socket_t fd = net_wait(s->fd, 1, -1) > 0 ?
        net_prepare(accept(s->fd, NULL, NULL)) : NET_INVALID;
    net_unpin(s);
    return net_install(fd, NET_STREAM, AF_UNSPEC);
}

static int64_t net_address_port(const struct sockaddr_storage *sa) {
    if (sa->ss_family == AF_INET) return ntohs(((const struct sockaddr_in *)sa)->sin_port);
    if (sa->ss_family == AF_INET6) return ntohs(((const struct sockaddr_in6 *)sa)->sin6_port);
    return -1;
}

int64_t r6_net_port(uint64_t token) {
    R6Net *s = net_pin(token, 0);
    if (!s) return -1;
    struct sockaddr_storage sa;
    net_len_t len = sizeof sa;
    int rc = getsockname(s->fd, (struct sockaddr *)&sa, &len);
    net_unpin(s);
    return rc ? -1 : net_address_port(&sa);
}

int64_t r6_net_poll(uint64_t token, int64_t events, int64_t timeout_ms) {
    if (events < 1 || events > 3 || timeout_ms < 0 || timeout_ms > INT_MAX) return -1;
    R6Net *s = net_pin(token, 0);
    if (!s) return -1;
    int result = net_wait(s->fd, (int)events, (int)timeout_ms);
    net_unpin(s);
    return result;
}

int64_t r6_tcp_send(uint64_t token, uint64_t data) {
    R6Net *s = net_pin(token, NET_STREAM);
    if (!s) return -1;
    if (r6_len(data)>1048576) { net_unpin(s); return -1; }
    size_t n;
    uint8_t *bytes = r6_handle_copy_raw(data, &n);
    int flags = 0;
#ifdef MSG_NOSIGNAL
    flags = MSG_NOSIGNAL;
#endif
    int64_t rc = -1;
    if (n <= 1048576 && (!n || net_wait(s->fd, 2, -1) > 0) && net_remaining())
        rc = send(s->fd, (const char *)bytes, (int)n, flags);
    free(bytes);
    net_unpin(s);
    return rc;
}

int64_t r6_udp_send(uint64_t token, uint64_t host, int64_t port, uint64_t data) {
    if (port < 1 || port > 65535) return -1;
    R6Net *s = net_pin(token, NET_UDP);
    if (!s) return -1;
    char *name = io_string(host);
    struct addrinfo *a = net_resolve(name, port, SOCK_DGRAM, s->family);
    free(name);
    int64_t rc = -1;
    if (a && r6_len(data)>65507) { freeaddrinfo(a); a=NULL; }
    if (a) {
        size_t n;
        uint8_t *bytes = r6_handle_copy_raw(data, &n);
        if (n <= 65507 && net_wait(s->fd, 2, -1) > 0)
            rc = sendto(s->fd, (const char *)bytes, (int)n, 0, a->ai_addr, (net_len_t)a->ai_addrlen);
        free(bytes);
        freeaddrinfo(a);
    }
    net_unpin(s);
    return rc;
}

static uint64_t net_receive(uint64_t token, int64_t limit, int kind) {
    if (limit < 1 || limit > 16777216) return 0;
    R6Net *s = net_pin(token, kind);
    if (!s) return 0;
    /* Read the entire datagram to detect truncation on every platform. */
    int cap = kind == NET_UDP ? 65536 : (int)limit;
    char *buf = (char *)malloc((size_t)cap);
    int64_t got = -1;
    int ready = buf && net_wait(s->fd, 1, -1) > 0;
    if (ready && kind == NET_STREAM) got = recv(s->fd, buf, cap, 0);
    if (kind == NET_UDP) {
        struct sockaddr_storage peer = {0};
        net_len_t len = sizeof peer;
        if (ready) got = recvfrom(s->fd, buf, cap, 0, (struct sockaddr *)&peer, &len);
        r6_lock_acquire(&net_lock);
        s->peer = peer;
        s->peerlen = got >= 0 && got <= limit ? len : 0;
        r6_lock_release(&net_lock);
    }
    net_unpin(s);
    uint64_t out = got >= 0 && got <= limit ? io_bytes(buf, (size_t)got) : 0;
    free(buf);
    return out;
}

uint64_t r6_tcp_recv(uint64_t token, int64_t limit) { return net_receive(token, limit, NET_STREAM); }
uint64_t r6_udp_recv(uint64_t token, int64_t limit) { return net_receive(token, limit, NET_UDP); }

static net_len_t net_peer(uint64_t token, struct sockaddr_storage *peer) {
    R6Net *s = net_pin(token, NET_UDP);
    if (!s) return 0;
    r6_lock_acquire(&net_lock);
    net_len_t len = s->peerlen;
    if (len) *peer = s->peer;
    r6_lock_release(&net_lock);
    net_unpin(s);
    return len;
}

uint64_t r6_udp_peer_host(uint64_t token) {
    struct sockaddr_storage peer;
    net_len_t len = net_peer(token, &peer);
    return len ? net_numeric_host((struct sockaddr *)&peer, len) : 0;
}

int64_t r6_udp_peer_port(uint64_t token) {
    struct sockaddr_storage peer;
    return net_peer(token, &peer) ? net_address_port(&peer) : -1;
}

/* Synchronous TLS client. A connection owns its socket and SSL object.
 * OpenSSL's socket BIO never owns the descriptor passed to SSL_set_fd.
 */
#if defined(R6_OPENSSL)
#include <openssl/ssl.h>
#include <openssl/x509v3.h>
#include <openssl/err.h>
#if OPENSSL_VERSION_NUMBER < 0x30000000L
#error R6_OPENSSL requires OpenSSL 3 or later
#endif
#ifndef _WIN32
#include <arpa/inet.h>
#include <sys/time.h>
#endif

typedef struct {
    SSL *ssl;
    r6_socket_t fd;
    int failed;
} R6Tls;

static int tls_identity(SSL *ssl, const char *host) {
    unsigned char addr[16];
    if (inet_pton(AF_INET, host, addr) == 1 || inet_pton(AF_INET6, host, addr) == 1) {
        return X509_VERIFY_PARAM_set1_ip_asc(SSL_get0_param(ssl), host);
    }
    /* Require an ASCII DNS name (IDNs supplied as A-labels). */
    size_t label = 0;
    int numeric = 1;
    for (const char *p = host; *p; ++p) {
        if (*p == '.') {
            if (!label || p[-1] == '-') return 0;
            label = 0;
        } else {
            if (*p < '0' || *p > '9') {
                if (!((*p >= 'A' && *p <= 'Z') || (*p >= 'a' && *p <= 'z') ||
                      (*p == '-' && label))) return 0;
                numeric = 0;
            }
            if (++label > 63) return 0;
        }
    }
    if (numeric || !label || host[strlen(host)-1] == '-') return 0;
    SSL_set_hostflags(ssl, X509_CHECK_FLAG_NEVER_CHECK_SUBJECT |
                           X509_CHECK_FLAG_NO_PARTIAL_WILDCARDS);
    return SSL_set1_host(ssl, host) == 1 && SSL_set_tlsext_host_name(ssl, host) == 1;
}

/* The same absolute deadline applies to both directions of every retry.
 * OpenSSL requires identical buffer arguments on a retry. */
enum { TLS_CONNECT_OP, TLS_READ_OP, TLS_WRITE_OP, TLS_CLOSE_OP };
static int tls_drive(SSL *ssl, r6_socket_t fd, int op, void *buf, int len) {
    while (net_remaining()) {
        ERR_clear_error();
        int n;
        switch (op) {
        case TLS_CONNECT_OP: n = SSL_connect(ssl); break;
        case TLS_READ_OP: n = SSL_read(ssl, buf, len); break;
        case TLS_WRITE_OP: n = SSL_write(ssl, buf, len); break;
        default: n = SSL_shutdown(ssl); break;
        }
        if (n > 0 || (op == TLS_CLOSE_OP && !n)) return net_remaining() ? n : -1;
        int error = SSL_get_error(ssl, n);
        if (error == SSL_ERROR_ZERO_RETURN && op == TLS_READ_OP) return net_remaining() ? 0 : -1;
        if (error != SSL_ERROR_WANT_READ && error != SSL_ERROR_WANT_WRITE) break;
        if (net_wait(fd, error == SSL_ERROR_WANT_READ ? 1 : 2, -1) <= 0) break;
    }
    return -1;
}

static uint64_t tls_connect_scoped(uint64_t host_h, int64_t port) {
    if (!net_remaining()) return 0;
    if (!host_h || port < 1 || port > 65535 || !net_ready() || r6_len(host_h) > 253) return 0;
    char *host = io_string(host_h);
    if (!host || !*host || strlen(host) > 253) {
        free(host);
        return 0;
    }
    ERR_clear_error();
    uint64_t handle = 0;
    SSL_CTX *ctx = SSL_CTX_new(TLS_client_method());
    SSL *ssl = NULL;
    r6_socket_t fd = NET_INVALID;
    if (!ctx || SSL_CTX_set_min_proto_version(ctx, TLS1_2_VERSION) != 1 ||
        SSL_CTX_set_default_verify_paths(ctx) != 1) goto done;
    SSL_CTX_set_verify(ctx, SSL_VERIFY_PEER, NULL);
    ssl = SSL_new(ctx);
    if (!ssl || !tls_identity(ssl, host)) goto done;
    fd = net_connect_fd(host, port);
    if (fd == NET_INVALID) goto done;
#ifdef _WIN32
    /* SSL_set_fd accepts int even on Win64. Refuse truncation. */
    if (fd > INT_MAX) goto done;
#endif
    if (SSL_set_fd(ssl, (int)fd) != 1 || tls_drive(ssl, fd, TLS_CONNECT_OP, NULL, 0) != 1 ||
        !SSL_get0_peer_certificate(ssl) || SSL_get_verify_result(ssl) != X509_V_OK) goto done;
    {
        R6Tls *client = (R6Tls *)calloc(1, sizeof *client);
        if (!client) goto done;
        client->fd = fd;
        client->ssl = ssl;
        handle = io_register(2, client);
        if (!handle) free(client);
    }
done:
    if (!handle) {
        SSL_free(ssl);
        if (fd != NET_INVALID) net_close_fd(fd);
    }
    SSL_CTX_free(ctx);
    free(host);
    ERR_clear_error();
    return handle;
}

uint64_t r6_tls_connect(uint64_t host_h, int64_t port) {
    int local = !net_budget.end;
    if (local && r6_net_begin(10000, 0)) return 0;
    uint64_t result = tls_connect_scoped(host_h, port);
    if (local) r6_net_end();
    return result;
}

static int tls_transfer(R6Tls *c, int op, void *buf, int len) {
    int local = !net_budget.end;
    if (local && r6_net_begin(10000, 0)) return -1;
    int result = tls_drive(c->ssl, c->fd, op, buf, len);
    if (local) r6_net_end();
    return result;
}

uint64_t r6_tls_read(uint64_t h, int64_t limit) {
    if (limit <= 0 || limit > 1048576) return 0;
    R6Tls *client = (R6Tls *)io_acquire(2, h);
    if (!client) return 0;
    uint64_t result = 0;
    unsigned char *buf = (unsigned char *)malloc((size_t)limit);
    if (buf && !client->failed) {
        ERR_clear_error();
        int n = tls_transfer(client, TLS_READ_OP, buf, (int)limit);
        if (n >= 0) result = io_bytes(buf, (size_t)n);
        else client->failed = 1;
        ERR_clear_error();
    }
    free(buf);
    io_release(h);
    return result;
}

int64_t r6_tls_write(uint64_t h, uint64_t data_h) {
    if (!data_h || r6_len(data_h) > 1048576) return -1;
    R6Tls *client = (R6Tls *)io_acquire(2, h);
    if (!client) return -1;
    size_t len;
    uint8_t *buf = r6_handle_copy_raw(data_h, &len);
    int64_t result = -1;
    if (!client->failed && len <= 1048576) {
        ERR_clear_error();
        if (!len && net_remaining()) result = 0;
        else if (len && tls_transfer(client, TLS_WRITE_OP, buf, (int)len) == (int)len) result = (int64_t)len;
        else client->failed = 1;
        ERR_clear_error();
    }
    free(buf);
    io_release(h);
    return result;
}

int64_t r6_tls_close(uint64_t h) {
    R6Tls *client = (R6Tls *)io_take(2, h);
    if (!client) return -1;
    ERR_clear_error();
    int rc = client->failed ? -1 : tls_transfer(client, TLS_CLOSE_OP, NULL, 0);
    SSL_free(client->ssl);
    net_close_fd(client->fd);
    free(client);
    ERR_clear_error();
    return rc < 0 ? -1 : 0;
}
#else
uint64_t r6_tls_connect(uint64_t host, int64_t port) { (void)host; (void)port; return 0; }
uint64_t r6_tls_read(uint64_t h, int64_t limit) { (void)h; (void)limit; return 0; }
int64_t r6_tls_write(uint64_t h, uint64_t data) { (void)h; (void)data; return -1; }
int64_t r6_tls_close(uint64_t h) { (void)h; return -1; }
#endif

/* RFC 6455 section 4.2.2. SHA-1 is used only for the protocol challenge. */
uint64_t r6_ws_accept_key(uint64_t key_h) {
#ifdef R6_OPENSSL
    if (r6_len(key_h) != 24) return 0;
    size_t n;
    uint8_t *key = r6_handle_copy_raw(key_h,&n);
    unsigned char decoded[18], canonical[25], digest[EVP_MAX_MD_SIZE], result[29];
    unsigned char input[] = "........................258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    unsigned int length = 0;
    int valid = n == 24 && key[22]=='=' && key[23]=='=' &&
        EVP_DecodeBlock(decoded,key,24)==18 &&
        EVP_EncodeBlock(canonical,decoded,16)==24 && !memcmp(key,canonical,24);
    if (valid) memcpy(input,key,24);
    free(key);
    if (!valid || EVP_Digest(input,sizeof(input)-1,digest,&length,EVP_sha1(),NULL)!=1 ||
        length!=20 || EVP_EncodeBlock(result,digest,20)!=28) return 0;
    return io_bytes(result,28);
#else
    (void)key_h;
    return 0;
#endif
}

/* Entropy has no software fallback. */
#ifdef _WIN32
#include <bcrypt.h>
#else
#include <dlfcn.h>
#include <poll.h>
#include <spawn.h>
#if defined(__APPLE__)
#include <crt_externs.h>
#else
#include <sys/random.h>
extern char **environ;
#endif
#endif

uint64_t r6_random_bytes(int64_t count) {
    if (count < 0 || count > 16777216) return 0;
    if (!count) return r6_alloc(0);
    size_t n = (size_t)count;
    unsigned char *p = malloc(n);
    if (!p) return 0;
    int ok = 1;
#ifdef _WIN32
    ok = BCryptGenRandom(NULL, p, (ULONG)n, BCRYPT_USE_SYSTEM_PREFERRED_RNG) == 0;
#elif defined(__APPLE__)
    arc4random_buf(p, n);
#else
    for (size_t off = 0; off < n;) {
        ssize_t got = getrandom(p + off, n - off, 0);
        if (got < 0 && errno == EINTR) continue;
        if (got <= 0) { ok = 0; break; }
        off += (size_t)got;
    }
#endif
    uint64_t out = ok ? io_bytes(p,n) : 0;
    volatile unsigned char *wipe = p;
    while (n) wipe[--n] = 0;
    free(p);
    return out;
}

/* Trusted native code only. Do not search the working directory or expose
 * symbol addresses as language integers. */
#ifdef _WIN32
typedef HMODULE IOLib;
static int io_unload(IOLib p) { return FreeLibrary(p) ? 0 : -1; }
#else
typedef void *IOLib;
static int io_unload(IOLib p) { return dlclose(p) == 0 ? 0 : -1; }
#endif

static IOLib io_load_library(uint64_t path, int direct_only) {
    (void)direct_only;
    R6Path *s = r6_native_path(path);
    if (!s) return 0;
    IOLib lib = NULL;
#ifdef _WIN32
    if (s[0] && s[1] == ':' && (s[2] == '/' || s[2] == '\\'))
        lib = LoadLibraryExW(s,NULL,LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
#else
    int flags = RTLD_NOW | RTLD_LOCAL;
#if defined(__APPLE__)
    if (direct_only) flags |= RTLD_FIRST;
#endif
    if (s[0] == '/') lib = dlopen(s,flags);
#endif
    free(s);
    return lib;
}

uint64_t r6_dlopen(uint64_t path) {
    IOLib lib = io_load_library(path,0);
    if (!lib) return 0;
    uint64_t h = io_register(5,lib);
    if (!h) io_unload(lib);
    return h;
}

int64_t r6_dl_has(uint64_t h, uint64_t symbol) {
    char *name = io_string(symbol);
    if (!name || !*name) { free(name); return -1; }
    IOLib lib = io_acquire(5,h);
    int result = -1;
    if (lib) {
#ifdef _WIN32
        result = GetProcAddress(lib,name) != NULL;
#else
        result = dlsym(lib,name) != NULL;
#endif
        io_release(h);
    }
    free(name);
    return result;
}

int64_t r6_dlclose(uint64_t h) {
    IOLib lib = io_take(5,h);
    return lib ? io_unload(lib) : -1;
}

/* A trusted embedder selects one immutable library path at build time.
 * The program cannot choose a symbol, supply a code address or promote a
 * discovery handle to a callable one. Native constructors still require
 * out-of-band trust in the library and all its dependencies. */
typedef int32_t (*R6PairFn)(int64_t, int64_t, int64_t *);
typedef struct { IOLib lib; R6PairFn call; } R6Pair;

/* A dependency must not complete a partial pair ABI on the selected module.
 * Darwin uses RTLD_FIRST. Reject forwarded PE exports and ELF dependency
 * lookups before reading the signature or forming a callable pointer. */
#if defined(R6_TRUSTED_PAIR) && defined(_WIN32)
static int r6_pair_direct(IOLib lib, FARPROC symbol) {
    const void *address = NULL;
    MEMORY_BASIC_INFORMATION info;
    _Static_assert(sizeof(address)==sizeof(symbol), "unsupported PE symbol representation");
    memcpy(&address,&symbol,sizeof(address));
    return address && VirtualQuery(address,&info,sizeof(info)) == sizeof(info) &&
           info.AllocationBase == (void *)lib;
}
#elif defined(R6_TRUSTED_PAIR) && defined(__linux__)
#include <link.h>
static int r6_pair_direct(IOLib lib, void *symbol, int is_tag) {
    struct link_map *module = NULL;
    Dl_info info;
    void *owner = NULL, *entry = NULL;
    if (!symbol || dlinfo(lib,RTLD_DI_LINKMAP,&module) != 0 || !module ||
        !dladdr1(symbol,&info,&owner,RTLD_DL_LINKMAP) || owner != module ||
        !dladdr1(symbol,&info,&entry,RTLD_DL_SYMENT) || !entry ||
        info.dli_saddr != symbol) return 0;
    const ElfW(Sym) *sym = entry;
    unsigned type = ELF64_ST_TYPE(sym->st_info);
    return is_tag ? type == STT_OBJECT && sym->st_size == sizeof(uint64_t) : type == STT_FUNC;
}
#endif

uint64_t r6_pair_open(void) {
#ifndef R6_TRUSTED_PAIR
    return 0;
#else
    /* Build with a quoted, absolute UTF-8 path. */
    static const char path[] = R6_TRUSTED_PAIR;
    uint64_t name = io_bytes(path,sizeof(path)-1);
    IOLib lib = io_load_library(name,1);
    r6_free(name);
    if (!lib) return 0;
    R6Pair *pair = NULL;
    uint64_t h = 0;
#ifdef _WIN32
    FARPROC tag = GetProcAddress(lib,"runelle_pair_signature_v2");
    FARPROC symbol = GetProcAddress(lib,"runelle_pair_call_v2");
    if (!r6_pair_direct(lib,tag) || !r6_pair_direct(lib,symbol)) {
        io_unload(lib);
        return 0;
    }
#else
    void *tag = dlsym(lib,"runelle_pair_signature_v2");
    void *symbol = dlsym(lib,"runelle_pair_call_v2");
#ifdef __linux__
    if (!r6_pair_direct(lib,tag,1) || !r6_pair_direct(lib,symbol,0)) {
        io_unload(lib);
        return 0;
    }
#endif
#endif
    const void *signature = NULL;
    _Static_assert(sizeof(signature)==sizeof(tag) && sizeof(symbol)==sizeof(R6PairFn),
                   "unsupported dynamic symbol representation");
    memcpy(&signature,&tag,sizeof(tag));
    uint64_t magic = 0;
    if (signature && symbol) memcpy(&magic,signature,sizeof(magic));
    if (magic==UINT64_C(0x5236493634583202)) {
        pair = malloc(sizeof *pair);
        if (pair) {
            pair->lib = lib;
            memcpy(&pair->call,&symbol,sizeof(symbol));
            h = io_register(6,pair);
        }
    }
    if (!h) { free(pair); io_unload(lib); }
    return h;
#endif
}

uint64_t r6_pair_call(uint64_t h, int64_t a, int64_t b) {
    R6Pair *pair = io_acquire(6,h);
    if (!pair) return 0;
    int64_t value = 0;
    int32_t status = pair->call(a,b,&value);
    io_release(h);
    if (status != 0 && status != 2 && status != 3) return 0;
    int64_t record[2] = { status, status ? 0 : value };
    return io_bytes(record,sizeof(record));
}

int64_t r6_pair_close(uint64_t h) {
    R6Pair *pair = io_take(6,h);
    if (!pair) return -1;
    int status = io_unload(pair->lib);
    free(pair);
    return status;
}

/* Binary capture. Two little-endian u64 words (exit status, stdout
 * length), followed by stdout then stderr. No partial results on error. */
enum { IO_CAPTURE_LIMIT = 1048576 };
typedef struct {
    unsigned char data[IO_CAPTURE_LIMIT];
    size_t len;
    int eof;
} IOOutput;

typedef struct {
    uint64_t start, duration;
    R6Atomic *cancel;
} IOCaptureBudget;

/* Poll in short slices even when both descriptors have reached EOF. */
static int io_capture_slice(const IOCaptureBudget *budget) {
    if (budget->cancel && r6_atomic_load_i64(&budget->cancel->val)) return 0;
    uint64_t elapsed = r6_clock_ns() - budget->start;
    if (elapsed >= budget->duration) return 0;
    uint64_t ms = (budget->duration - elapsed + 999999) / 1000000;
    return ms > 10 ? 10 : (int)ms;
}

#ifdef _WIN32
static int io_capture(R6ArgvList *args, IOOutput *out, const IOCaptureBudget *budget) {
    SECURITY_ATTRIBUTES sa = {sizeof(sa), NULL, TRUE};
    HANDLE rd[2] = {NULL,NULL}, inherit[3] = {NULL,NULL,NULL};
    STARTUPINFOEXA si = {0};
    PROCESS_INFORMATION pi = {0};
    R6CmdBuf cmd = {NULL,0,0};
    SIZE_T size = 0;
    int status = -1, initialized = 0;
    DWORD code;
    HANDLE job = CreateJobObjectW(NULL,NULL);
    int assigned = 0;
    if (!job) goto done;
    for (int i=0; i<2; ++i) {
        if (!CreatePipe(&rd[i],&inherit[i],&sa,0) ||
            !SetHandleInformation(rd[i],HANDLE_FLAG_INHERIT,0)) goto done;
    }
    inherit[2] = CreateFileA("NUL",GENERIC_READ,FILE_SHARE_READ|FILE_SHARE_WRITE,
                             &sa,OPEN_EXISTING,0,NULL);
    if (inherit[2] == INVALID_HANDLE_VALUE) goto done;
    si.StartupInfo.cb = sizeof(si);
    si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    si.StartupInfo.hStdOutput = inherit[0];
    si.StartupInfo.hStdError = inherit[1];
    si.StartupInfo.hStdInput = inherit[2];
    InitializeProcThreadAttributeList(NULL,1,0,&size);
    si.lpAttributeList = malloc(size);
    if (!si.lpAttributeList ||
        !InitializeProcThreadAttributeList(si.lpAttributeList,1,0,&size)) goto done;
    initialized = 1;
    if (!UpdateProcThreadAttribute(si.lpAttributeList,0,PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
                                   inherit,sizeof(inherit),NULL,NULL)) goto done;
    for (size_t i=0;i<args->count;++i) r6_win_quote_append(&cmd,args->items[i],i!=0);
    if (!io_capture_slice(budget)) goto done;
    if (!CreateProcessA(NULL,cmd.data,NULL,NULL,TRUE,EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED,
                        NULL,NULL,&si.StartupInfo,&pi)) goto done;
    for (int i=0;i<3;++i) { CloseHandle(inherit[i]); inherit[i]=NULL; }
    if (!AssignProcessToJobObject(job,pi.hProcess)) goto done;
    assigned = 1;
    if (!io_capture_slice(budget) || ResumeThread(pi.hThread)==(DWORD)-1) goto done;
    while (!out[0].eof || !out[1].eof) {
        if (!io_capture_slice(budget)) goto done;
        int idle = 1;
        for (int i=0;i<2;++i) {
            DWORD avail, got;
            if (out[i].eof) continue;
            if (!PeekNamedPipe(rd[i],NULL,0,NULL,&avail,NULL)) {
                if (GetLastError()!=ERROR_BROKEN_PIPE) goto done;
                out[i].eof=1;
            } else if (avail) {
                if (avail > IO_CAPTURE_LIMIT-out[i].len ||
                    !ReadFile(rd[i],out[i].data+out[i].len,avail,&got,NULL)) goto done;
                out[i].len += got;
                idle = 0;
            }
        }
        if (idle) Sleep(1);
    }
    for (;;) {
        int slice = io_capture_slice(budget);
        if (!slice) goto done;
        DWORD wait = WaitForSingleObject(pi.hProcess,(DWORD)slice);
        if (wait == WAIT_TIMEOUT) continue;
        if (wait == WAIT_OBJECT_0 && io_capture_slice(budget) &&
            GetExitCodeProcess(pi.hProcess,&code)) status=(int)(code&255);
        break;
    }
done:
    if (pi.hProcess) {
        if (status<0) {
            if (!assigned || !TerminateJobObject(job,1)) TerminateProcess(pi.hProcess,1);
            WaitForSingleObject(pi.hProcess,1000);
        }
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
    }
    if (job) CloseHandle(job);
    for (int i=0;i<2;++i) if (rd[i]) CloseHandle(rd[i]);
    for (int i=0;i<3;++i) if (inherit[i] && inherit[i]!=INVALID_HANDLE_VALUE) CloseHandle(inherit[i]);
    if (initialized) DeleteProcThreadAttributeList(si.lpAttributeList);
    free(si.lpAttributeList);
    free(cmd.data);
    return status;
}
#else
static int io_capture(R6ArgvList *args, IOOutput *out, const IOCaptureBudget *budget) {
    /* A retained child PID is required until our own waitpid. */
    struct sigaction disposition;
    if (sigaction(SIGCHLD,NULL,&disposition) || disposition.sa_handler==SIG_IGN ||
        (disposition.sa_flags & SA_NOCLDWAIT)) return -1;
    posix_spawn_file_actions_t actions;
    if (posix_spawn_file_actions_init(&actions)) return -1;
    int ends[2][2] = {{-1,-1},{-1,-1}}, status = -1;
    struct pollfd fds[2];
    pid_t pid;
    if (posix_spawn_file_actions_addopen(&actions,0,"/dev/null",O_RDONLY,0)) goto done;
    for (int i=0;i<2;++i) {
        if (pipe(ends[i])) goto done;
        /* A host may have closed stdin, stdout or stderr. Keep both
         * endpoints out of the child redirect range, including when the
         * next pipe reuses one of those low descriptor numbers. */
        for (int j=0;j<2;++j) {
            int fd=ends[i][j];
            if (fd<=2) {
                int moved=fcntl(fd,F_DUPFD_CLOEXEC,3);
                if (moved<0) goto done;
                close(fd);
                ends[i][j]=moved;
            } else if (fcntl(fd,F_SETFD,FD_CLOEXEC)<0) goto done;
        }
        if (posix_spawn_file_actions_adddup2(&actions,ends[i][1],i+1)) goto done;
        fds[i]=(struct pollfd){ends[i][0],POLLIN,0};
    }
#ifdef __APPLE__
    char **env = *_NSGetEnviron();
#else
    char **env = environ;
#endif
    posix_spawnattr_t attr;
    if (posix_spawnattr_init(&attr)) goto done;
    int failed = posix_spawnattr_setpgroup(&attr,0) ||
                 posix_spawnattr_setflags(&attr,POSIX_SPAWN_SETPGROUP) ||
                 !io_capture_slice(budget) ||
                 posix_spawnp(&pid,args->items[0],&actions,&attr,args->items,env);
    posix_spawnattr_destroy(&attr);
    if (failed) goto done;
    for (int i=0;i<2;++i) { close(ends[i][1]); ends[i][1]=-1; }
    for (;;) {
        int slice = io_capture_slice(budget);
        if (!slice) goto fail;
        if (fds[0].fd<0 && fds[1].fd<0) {
            int rc;
            pid_t got = waitpid(pid,&rc,WNOHANG);
            if (got == pid) {
                if (WIFEXITED(rc) && io_capture_slice(budget)) status = WEXITSTATUS(rc);
                goto done;
            }
            if (got<0) {
                if (errno==EINTR) continue;
                goto done;
            }
        }
        if (poll(fds,2,slice)<0) {
            if (errno==EINTR) continue;
            goto fail;
        }
        for (int i=0;i<2;++i) if (fds[i].revents) {
            unsigned char buf[8192];
            ssize_t n=read(fds[i].fd,buf,sizeof(buf));
            if (n<0 && errno==EINTR) continue;
            if (n<0 || (size_t)n>IO_CAPTURE_LIMIT-out[i].len) goto fail;
            if (!n) fds[i].fd=-1;
            else {
                memcpy(out[i].data+out[i].len,buf,(size_t)n);
                out[i].len+=(size_t)n;
            }
        }
    }
fail:
    /* Leave the leader unreaped during draining so the group ID is reserved. */
    (void)kill(-pid,SIGKILL);
    (void)kill(pid,SIGKILL);
    while (waitpid(pid,NULL,0)<0 && errno==EINTR) {}
done:
    posix_spawn_file_actions_destroy(&actions);
    for (int i=0;i<2;++i) for (int j=0;j<2;++j)
        if (ends[i][j]>=0) close(ends[i][j]);
    return status;
}
#endif

uint64_t r6_spawn_capture_timed(uint64_t argv_h, int64_t timeout_ms, uint64_t cancel_h) {
    if (timeout_ms < 1 || timeout_ms > 86400000) return 0;
    IOCaptureBudget budget = {r6_clock_ns(), (uint64_t)timeout_ms * 1000000, NULL};
    if (!budget.start) return 0;
    uint32_t slot = 0;
    if (cancel_h) budget.cancel = r6_sync_acquire(cancel_h, R6_SYNC_ATOMIC, &slot);
    size_t len;
    uint8_t *raw=r6_handle_copy_raw(argv_h,&len);
    R6ArgvList args;
    r6_parse_argv_nul(raw,len,&args);
    free(raw);
    IOOutput *out=calloc(2,sizeof(*out));
    int status=out && args.count && *args.items[0] && io_capture_slice(&budget)
        ? io_capture(&args,out,&budget) : -1;
    if (cancel_h) r6_sync_release(slot);
    r6_argv_free(&args);
    uint64_t result=0;
    if (status>=0) {
        size_t n=16+out[0].len+out[1].len;
        unsigned char *p=malloc(n);
        if (p) {
            uint64_t header[2]={(uint64_t)status,out[0].len};
            memcpy(p,header,16);
            memcpy(p+16,out[0].data,out[0].len);
            memcpy(p+16+out[0].len,out[1].data,out[1].len);
            result=io_bytes(p,n);
            free(p);
        }
    }
    free(out);
    return result;
}

uint64_t r6_spawn_capture(uint64_t argv_h) {
    return r6_spawn_capture_timed(argv_h,60000,0);
}
