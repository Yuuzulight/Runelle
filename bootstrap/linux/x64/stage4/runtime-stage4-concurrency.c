#if defined(_WIN32)
#define _CRT_SECURE_NO_WARNINGS
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <process.h>
#include <limits.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#else
#if defined(__APPLE__)
#define _DARWIN_C_SOURCE
#else
#define _POSIX_C_SOURCE 200809L
#endif
#include <limits.h>
#include <pthread.h>
#include <sched.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#endif

/* ============================================================================
 * Runelle Stage-4 Portable Native OS Concurrency Runtime (`sync` + `thread`)
 *
 * Pure C11 portable across:
 *   - Linux x86-64 (gcc/clang, glibc 2.34+ libc.so.6 only, no -lpthread)
 *   - Linux ARM64  (gcc/clang, AArch64 ELF64)
 *   - macOS ARM64  (Apple clang, Mach-O, libSystem pthreads)
 *   - Windows x64  (MSVC cl.exe /std:c11 /W4 /WX, Win32 kernel32 only)
 *
 * Thread entry architecture (zero weak symbols, zero inline asm):
 *   All Stage-4 native compilers (rc4_3, rc4opt_3, rc4_dwarf, rc4_win64,
 *   rc4_arm64) export `runelle_stage4_entry(void) -> int32_t`, which saves
 *   callee-saved registers, initializes the call-depth budget register, and
 *   invokes `main()`. Spawned threads and pool workers set thread-local
 *   context (`tls_is_worker`, `tls_task_id`, `tls_task_arg`) and call
 *   `runelle_stage4_entry()`.
 *
 * Worker safety invariant:
 *   Worker code must use only scalar operations and `sync`/`thread` externs.
 *   Do NOT invoke single-threaded `runtime-stage4.c` /
 *   `runtime-stage4-portable.c` heap, string-literal, cell, or I/O helpers
 *   from worker threads.
 *
 * Deterministic trap codes:
 *   exit 2: invalid/null/wrong-kind handle, use-after-free, double-free,
 *           unlocking an unlocked or foreign-owned mutex, re-locking a
 *           non-recursive mutex on the same thread, freeing a locked/busy
 *           mutex, bad channel capacity (not 1..65536), bad pool worker
 *           count (not 1..32), invalid pool job index, self-join/self-wait.
 *   exit 3: signed Int32 overflow in `r4_atomic_add`, OS thread spawn
 *           failure, handle-table exhaustion, job-table exhaustion, or OOM.
 * ============================================================================
 */

#if defined(_MSC_VER)
#define R4C_NORETURN __declspec(noreturn)
#define R4C_TLS      __declspec(thread)
#else
#define R4C_NORETURN _Noreturn
#define R4C_TLS      _Thread_local
#endif

static R4C_NORETURN void r4c_trap_safety(void) {
    _exit(2);
}

static R4C_NORETURN void r4c_trap_fatal(void) {
    _exit(3);
}

/* Exported by every Stage-4 compiler backend (rc4_3, rc4opt_3, rc4_dwarf,
 * rc4_win64, rc4_arm64). Zero weak symbols, zero inline assembly. */
extern int32_t runelle_stage4_entry(void);

/* ============================================================================
 * Platform Primitives (Locks, Condvars, Atomics, Threads, TLS)
 * ============================================================================
 */

#if defined(_WIN32)

typedef SRWLOCK            r4c_lock_t;
typedef CONDITION_VARIABLE r4c_cond_t;
typedef HANDLE             r4c_os_thread_t;
typedef DWORD              r4c_os_tid_t;
typedef LONG volatile      r4c_atomic_i32_t;

#define R4C_LOCK_INITIALIZER SRWLOCK_INIT

static void r4c_lock_init(r4c_lock_t *l) {
    InitializeSRWLock(l);
}

static void r4c_lock_destroy(r4c_lock_t *l) {
    (void)l;
}

static void r4c_lock_acquire(r4c_lock_t *l) {
    AcquireSRWLockExclusive(l);
}

static void r4c_lock_release(r4c_lock_t *l) {
    ReleaseSRWLockExclusive(l);
}

static void r4c_cond_init(r4c_cond_t *c) {
    InitializeConditionVariable(c);
}

static void r4c_cond_destroy(r4c_cond_t *c) {
    (void)c;
}

static void r4c_cond_wait(r4c_cond_t *c, r4c_lock_t *l) {
    if (!SleepConditionVariableSRW(c, l, INFINITE, 0)) {
        r4c_trap_fatal();
    }
}

static void r4c_cond_signal(r4c_cond_t *c) {
    WakeConditionVariable(c);
}

static void r4c_cond_broadcast(r4c_cond_t *c) {
    WakeAllConditionVariable(c);
}

static void r4c_atomic_init_i32(r4c_atomic_i32_t *a, int32_t v) {
    InterlockedExchange(a, (LONG)v);
}

static int32_t r4c_atomic_load_i32(r4c_atomic_i32_t *a) {
    return (int32_t)InterlockedCompareExchange(a, 0, 0);
}

static void r4c_atomic_store_i32(r4c_atomic_i32_t *a, int32_t v) {
    (void)InterlockedExchange(a, (LONG)v);
}

static int r4c_atomic_cas_i32(r4c_atomic_i32_t *a, int32_t *expected, int32_t desired) {
    LONG exp = (LONG)(*expected);
    LONG prev = InterlockedCompareExchange(a, (LONG)desired, exp);
    if (prev == exp) return 1;
    *expected = (int32_t)prev;
    return 0;
}

static volatile LONG64 g_next_tid = 1;

static uint64_t r4c_alloc_tid(void) {
    return (uint64_t)InterlockedIncrement64(&g_next_tid);
}

static int32_t r4c_os_cpu_count(void) {
    SYSTEM_INFO si;
    GetSystemInfo(&si);
    DWORD n = si.dwNumberOfProcessors;
    if (n < 1U) return 1;
    if (n > 1024U) return 1024;
    return (int32_t)n;
}

static void r4c_os_yield(void) {
    (void)SwitchToThread();
}

static int r4c_os_thread_is_self(r4c_os_thread_t th, r4c_os_tid_t tid) {
    (void)th;
    return (GetCurrentThreadId() == tid) ? 1 : 0;
}

static void r4c_os_thread_join(r4c_os_thread_t th) {
    DWORD rc = WaitForSingleObject(th, INFINITE);
    (void)CloseHandle(th);
    if (rc != WAIT_OBJECT_0) {
        r4c_trap_fatal();
    }
}

#else /* POSIX (Linux x64 / Linux ARM64 / macOS ARM64) */

typedef pthread_mutex_t r4c_lock_t;
typedef pthread_cond_t  r4c_cond_t;
typedef pthread_t       r4c_os_thread_t;
typedef uint32_t        r4c_os_tid_t;
typedef _Atomic int32_t r4c_atomic_i32_t;

#define R4C_LOCK_INITIALIZER PTHREAD_MUTEX_INITIALIZER

static void r4c_lock_init(r4c_lock_t *l) {
    if (pthread_mutex_init(l, NULL) != 0) r4c_trap_fatal();
}

static void r4c_lock_destroy(r4c_lock_t *l) {
    (void)pthread_mutex_destroy(l);
}

static void r4c_lock_acquire(r4c_lock_t *l) {
    if (pthread_mutex_lock(l) != 0) r4c_trap_fatal();
}

static void r4c_lock_release(r4c_lock_t *l) {
    if (pthread_mutex_unlock(l) != 0) r4c_trap_fatal();
}

static void r4c_cond_init(r4c_cond_t *c) {
    if (pthread_cond_init(c, NULL) != 0) r4c_trap_fatal();
}

static void r4c_cond_destroy(r4c_cond_t *c) {
    (void)pthread_cond_destroy(c);
}

static void r4c_cond_wait(r4c_cond_t *c, r4c_lock_t *l) {
    if (pthread_cond_wait(c, l) != 0) r4c_trap_fatal();
}

static void r4c_cond_signal(r4c_cond_t *c) {
    if (pthread_cond_signal(c) != 0) r4c_trap_fatal();
}

static void r4c_cond_broadcast(r4c_cond_t *c) {
    if (pthread_cond_broadcast(c) != 0) r4c_trap_fatal();
}

static void r4c_atomic_init_i32(r4c_atomic_i32_t *a, int32_t v) {
    atomic_init(a, v);
}

static int32_t r4c_atomic_load_i32(r4c_atomic_i32_t *a) {
    return atomic_load_explicit(a, memory_order_seq_cst);
}

static void r4c_atomic_store_i32(r4c_atomic_i32_t *a, int32_t v) {
    atomic_store_explicit(a, v, memory_order_seq_cst);
}

static int r4c_atomic_cas_i32(r4c_atomic_i32_t *a, int32_t *expected, int32_t desired) {
    return atomic_compare_exchange_strong_explicit(
               a, expected, desired, memory_order_seq_cst, memory_order_seq_cst)
               ? 1
               : 0;
}

static _Atomic uint64_t g_next_tid = 1;

static uint64_t r4c_alloc_tid(void) {
    return atomic_fetch_add_explicit(&g_next_tid, 1ULL, memory_order_relaxed) + 1ULL;
}

static int32_t r4c_os_cpu_count(void) {
    long n = sysconf(_SC_NPROCESSORS_ONLN);
    if (n < 1L) return 1;
    if (n > 1024L) return 1024;
    return (int32_t)n;
}

static void r4c_os_yield(void) {
    (void)sched_yield();
}

static int r4c_os_thread_is_self(r4c_os_thread_t th, r4c_os_tid_t tid) {
    (void)tid;
    return pthread_equal(pthread_self(), th) ? 1 : 0;
}

static void r4c_os_thread_join(r4c_os_thread_t th) {
    if (pthread_join(th, NULL) != 0) {
        r4c_trap_fatal();
    }
}

#endif

/* ============================================================================
 * Thread-Local Worker Context & Object Types
 * ============================================================================
 */

typedef struct R4CPool R4CPool;

static R4C_TLS int32_t  tls_is_worker = 0;
static R4C_TLS int32_t  tls_task_id = 0;
static R4C_TLS int32_t  tls_task_arg = 0;
static R4C_TLS uint64_t tls_tid = 0;
static R4C_TLS R4CPool *tls_cur_pool = NULL;

static uint64_t r4c_self_tid(void) {
    if (tls_tid == 0) {
        tls_tid = r4c_alloc_tid();
    }
    return tls_tid;
}

enum {
    R4C_SLOT_BITS     = 17,
    R4C_SLOT_MASK     = (1U << R4C_SLOT_BITS) - 1U,
    R4C_MAX_SLOTS     = 131072U,
    R4C_GEN_MAX       = 16383U,
    R4C_MAX_CHAN_CAP  = 65536,
    R4C_MAX_WORKERS   = 32,
    R4C_MAX_POOL_JOBS = 16777216U
};

enum {
    R4C_KIND_NONE   = 0,
    R4C_KIND_ATOMIC = 1,
    R4C_KIND_MUTEX  = 2,
    R4C_KIND_CHAN   = 3,
    R4C_KIND_THREAD = 4,
    R4C_KIND_POOL   = 5
};

typedef struct {
    r4c_atomic_i32_t val;
} R4CAtomic;

typedef struct {
    r4c_lock_t lock;
    r4c_cond_t cv;
    uint64_t   owner;
    uint32_t   waiters;
    uint8_t    locked;
} R4CMutex;

typedef struct {
    r4c_lock_t lock;
    r4c_cond_t not_full;
    r4c_cond_t not_empty;
    int32_t   *buf;
    uint32_t   cap;
    uint32_t   head;
    uint32_t   tail;
    uint32_t   count;
    uint32_t   waiters_send;
    uint32_t   waiters_recv;
    uint8_t    closed;
} R4CChan;

typedef struct {
    r4c_os_thread_t os_thread;
    r4c_os_tid_t    os_tid;
    int32_t         task_id;
    int32_t         arg;
    int32_t         result;
} R4CThread;

typedef struct {
    int32_t task_id;
    int32_t arg;
    int32_t result;
    uint8_t done;
} R4CJob;

struct R4CPool {
    r4c_lock_t       lock;
    r4c_cond_t       cv_work;
    r4c_cond_t       cv_done;
    r4c_os_thread_t *threads;
    r4c_os_tid_t    *tids;
    uint32_t         n_workers;
    uint32_t         spawned;
    R4CJob          *jobs;
    uint32_t         job_count;
    uint32_t         job_cap;
    uint32_t         next_job_idx;
    uint32_t         pending_count;
    uint8_t          shutdown;
};

/* ============================================================================
 * Generation-Checked Handle Table (Lock-Order Leaf: Never Held While Blocking)
 *
 * Handle layout (strictly positive 31-bit signed int32_t):
 *   bits  0..16 (17 bits): slot index in [1 .. 131071]
 *   bits 17..30 (14 bits): generation in [1 .. 16383]
 *   bit  31              : 0
 *
 * Strict lock ordering:
 *   `g_table_lock` is NEVER held while acquiring any object lock, waiting on
 *   any condition variable, or joining any thread. Object locks NEVER acquire
 *   `g_table_lock`. Deadlock from lock ordering is impossible.
 * ============================================================================
 */

typedef struct {
    void    *obj;
    uint32_t refs;
    uint16_t gen;
    uint8_t  kind;
    uint8_t  alive;
} R4CSlot;

static r4c_lock_t g_table_lock = R4C_LOCK_INITIALIZER;
static R4CSlot   *g_slots = NULL;
static uint32_t   g_slot_cap = 0;
static uint32_t   g_slot_next = 1; /* slot 0 is permanently invalid */

static uint32_t  *g_free_queue = NULL;
static uint32_t   g_free_cap = 0;
static uint32_t   g_free_head = 0;
static uint32_t   g_free_tail = 0;
static uint32_t   g_free_count = 0;

static uint16_t r4c_next_gen(uint16_t g) {
    return (uint16_t)(g >= R4C_GEN_MAX ? 1U : (uint32_t)g + 1U);
}

static void r4c_grow_slots_locked(void) {
    uint32_t new_cap = g_slot_cap ? g_slot_cap * 2U : 256U;
    if (new_cap > R4C_MAX_SLOTS) new_cap = R4C_MAX_SLOTS;
    if (new_cap <= g_slot_cap) {
        r4c_lock_release(&g_table_lock);
        r4c_trap_fatal();
    }
    R4CSlot *ns = (R4CSlot *)realloc(g_slots, (size_t)new_cap * sizeof(R4CSlot));
    if (!ns) {
        r4c_lock_release(&g_table_lock);
        r4c_trap_fatal();
    }
    memset(ns + g_slot_cap, 0, (size_t)(new_cap - g_slot_cap) * sizeof(R4CSlot));
    g_slots = ns;
    g_slot_cap = new_cap;
}

static void r4c_free_queue_push_locked(uint32_t slot) {
    if (g_free_count == g_free_cap) {
        uint32_t new_cap = g_free_cap ? g_free_cap * 2U : 256U;
        if (new_cap > R4C_MAX_SLOTS) new_cap = R4C_MAX_SLOTS;
        uint32_t *nq = (uint32_t *)malloc((size_t)new_cap * sizeof(uint32_t));
        if (!nq) {
            r4c_lock_release(&g_table_lock);
            r4c_trap_fatal();
        }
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

static uint32_t r4c_free_queue_pop_locked(void) {
    uint32_t slot = g_free_queue[g_free_head];
    g_free_head = (g_free_head + 1U) % g_free_cap;
    g_free_count--;
    return slot;
}

static void r4c_destroy_object(uint8_t kind, void *obj) {
    if (!obj) return;
    switch (kind) {
    case R4C_KIND_ATOMIC:
        free(obj);
        break;
    case R4C_KIND_MUTEX: {
        R4CMutex *m = (R4CMutex *)obj;
        r4c_cond_destroy(&m->cv);
        r4c_lock_destroy(&m->lock);
        free(m);
        break;
    }
    case R4C_KIND_CHAN: {
        R4CChan *ch = (R4CChan *)obj;
        r4c_cond_destroy(&ch->not_empty);
        r4c_cond_destroy(&ch->not_full);
        r4c_lock_destroy(&ch->lock);
        free(ch->buf);
        free(ch);
        break;
    }
    case R4C_KIND_THREAD:
        free(obj);
        break;
    case R4C_KIND_POOL: {
        R4CPool *p = (R4CPool *)obj;
        r4c_cond_destroy(&p->cv_done);
        r4c_cond_destroy(&p->cv_work);
        r4c_lock_destroy(&p->lock);
        free(p->jobs);
        free(p->threads);
        free(p->tids);
        free(p);
        break;
    }
    default:
        r4c_trap_fatal();
    }
}

static int32_t r4c_slot_alloc(uint8_t kind, void *obj) {
    r4c_lock_acquire(&g_table_lock);
    uint32_t slot = 0;
    if (g_free_count > 0) {
        slot = r4c_free_queue_pop_locked();
    } else {
        if (g_slot_next >= g_slot_cap) {
            r4c_grow_slots_locked();
        }
        slot = g_slot_next++;
        g_slots[slot].gen = 1;
    }
    R4CSlot *s = &g_slots[slot];
    if (s->gen == 0) s->gen = 1;
    s->obj = obj;
    s->refs = 0;
    s->kind = kind;
    s->alive = 1;
    int32_t h = (int32_t)(((uint32_t)s->gen << R4C_SLOT_BITS) | slot);
    r4c_lock_release(&g_table_lock);
    return h;
}

static void *r4c_slot_acquire(int32_t h, uint8_t expect_kind, uint32_t *out_slot) {
    if (h <= 0) r4c_trap_safety();
    uint32_t uh = (uint32_t)h;
    uint32_t slot = uh & R4C_SLOT_MASK;
    uint32_t gen = uh >> R4C_SLOT_BITS;

    r4c_lock_acquire(&g_table_lock);
    if (slot == 0 || slot >= g_slot_next || gen == 0 || gen > R4C_GEN_MAX) {
        r4c_lock_release(&g_table_lock);
        r4c_trap_safety();
    }
    R4CSlot *s = &g_slots[slot];
    if (!s->alive || (uint32_t)s->gen != gen || s->kind != expect_kind || s->obj == NULL) {
        r4c_lock_release(&g_table_lock);
        r4c_trap_safety();
    }
    s->refs++;
    void *obj = s->obj;
    r4c_lock_release(&g_table_lock);

    *out_slot = slot;
    return obj;
}

static void r4c_slot_release(uint32_t slot) {
    void *destroy_obj = NULL;
    uint8_t destroy_kind = R4C_KIND_NONE;

    r4c_lock_acquire(&g_table_lock);
    R4CSlot *s = &g_slots[slot];
    if (s->refs == 0) {
        r4c_lock_release(&g_table_lock);
        r4c_trap_fatal();
    }
    s->refs--;
    if (s->refs == 0 && !s->alive && s->obj != NULL) {
        destroy_obj = s->obj;
        destroy_kind = s->kind;
        s->obj = NULL;
        s->kind = R4C_KIND_NONE;
        r4c_free_queue_push_locked(slot);
    }
    r4c_lock_release(&g_table_lock);

    if (destroy_obj != NULL) {
        r4c_destroy_object(destroy_kind, destroy_obj);
    }
}

/* Marks the handle dead, bumps generation immediately so concurrent callers
 * trap with exit 2, and grants the caller one ownership ref so the object
 * stays alive until caller finishes close/shutdown/join and calls
 * `r4c_slot_release(slot)`. */
static void *r4c_slot_begin_free(int32_t h, uint8_t expect_kind, uint32_t *out_slot) {
    if (h <= 0) r4c_trap_safety();
    uint32_t uh = (uint32_t)h;
    uint32_t slot = uh & R4C_SLOT_MASK;
    uint32_t gen = uh >> R4C_SLOT_BITS;

    r4c_lock_acquire(&g_table_lock);
    if (slot == 0 || slot >= g_slot_next || gen == 0 || gen > R4C_GEN_MAX) {
        r4c_lock_release(&g_table_lock);
        r4c_trap_safety();
    }
    R4CSlot *s = &g_slots[slot];
    if (!s->alive || (uint32_t)s->gen != gen || s->kind != expect_kind || s->obj == NULL) {
        r4c_lock_release(&g_table_lock);
        r4c_trap_safety();
    }
    s->alive = 0;
    s->gen = r4c_next_gen(s->gen);
    s->refs++;
    void *obj = s->obj;
    r4c_lock_release(&g_table_lock);

    *out_slot = slot;
    return obj;
}

static void r4c_slot_rollback(int32_t h) {
    uint32_t uh = (uint32_t)h;
    uint32_t slot = uh & R4C_SLOT_MASK;
    r4c_lock_acquire(&g_table_lock);
    R4CSlot *s = &g_slots[slot];
    s->obj = NULL;
    s->refs = 0;
    s->kind = R4C_KIND_NONE;
    s->alive = 0;
    s->gen = r4c_next_gen(s->gen);
    r4c_free_queue_push_locked(slot);
    r4c_lock_release(&g_table_lock);
}

/* ============================================================================
 * 1. Thread Query, Spawn, Join, CPU Count, Yield
 * ============================================================================
 */

static void r4c_run_spawned_thread(R4CThread *t) {
    tls_is_worker = 1;
    tls_task_id = t->task_id;
    tls_task_arg = t->arg;
    tls_cur_pool = NULL;
    t->result = runelle_stage4_entry();
}

static void r4c_run_pool_worker(R4CPool *p) {
    int32_t prev_worker = tls_is_worker;
    int32_t prev_tid = tls_task_id;
    int32_t prev_arg = tls_task_arg;
    R4CPool *prev_pool = tls_cur_pool;

    tls_is_worker = 1;
    tls_cur_pool = p;

    for (;;) {
        r4c_lock_acquire(&p->lock);
        while (p->next_job_idx >= p->job_count && !p->shutdown) {
            r4c_cond_wait(&p->cv_work, &p->lock);
        }
        if (p->next_job_idx >= p->job_count && p->shutdown) {
            r4c_lock_release(&p->lock);
            break;
        }
        uint32_t idx = p->next_job_idx++;
        int32_t tid = p->jobs[idx].task_id;
        int32_t arg = p->jobs[idx].arg;
        r4c_lock_release(&p->lock);

        tls_task_id = tid;
        tls_task_arg = arg;
        int32_t rc = runelle_stage4_entry();

        r4c_lock_acquire(&p->lock);
        p->jobs[idx].result = rc;
        p->jobs[idx].done = 1;
        p->pending_count--;
        if (p->pending_count == 0) {
            r4c_cond_broadcast(&p->cv_done);
        }
        r4c_lock_release(&p->lock);
    }

    tls_is_worker = prev_worker;
    tls_task_id = prev_tid;
    tls_task_arg = prev_arg;
    tls_cur_pool = prev_pool;
}

#if defined(_WIN32)
static unsigned __stdcall r4c_thread_trampoline(void *param) {
    r4c_run_spawned_thread((R4CThread *)param);
    return 0U;
}

static unsigned __stdcall r4c_pool_trampoline(void *param) {
    r4c_run_pool_worker((R4CPool *)param);
    return 0U;
}

static int r4c_os_spawn(r4c_os_thread_t *out_th, r4c_os_tid_t *out_tid,
                        unsigned (__stdcall *entry)(void *), void *arg) {
    unsigned tid = 0U;
    uintptr_t h = _beginthreadex(NULL, 0U, entry, arg, 0U, &tid);
    if (h == 0U) return -1;
    *out_th = (HANDLE)h;
    *out_tid = (DWORD)tid;
    return 0;
}
#else
static void *r4c_thread_trampoline(void *param) {
    r4c_run_spawned_thread((R4CThread *)param);
    return NULL;
}

static void *r4c_pool_trampoline(void *param) {
    r4c_run_pool_worker((R4CPool *)param);
    return NULL;
}

static int r4c_os_spawn(r4c_os_thread_t *out_th, r4c_os_tid_t *out_tid,
                        void *(*entry)(void *), void *arg) {
    *out_tid = 0U;
    return (pthread_create(out_th, NULL, entry, arg) == 0) ? 0 : -1;
}
#endif

int32_t r4_thread_is_worker(void) {
    return tls_is_worker;
}

int32_t r4_thread_task_id(void) {
    return tls_task_id;
}

int32_t r4_thread_task_arg(void) {
    return tls_task_arg;
}

int32_t r4_thread_spawn(int32_t task_id, int32_t arg) {
    R4CThread *t = (R4CThread *)calloc(1, sizeof(R4CThread));
    if (!t) r4c_trap_fatal();
    t->task_id = task_id;
    t->arg = arg;
    int32_t h = r4c_slot_alloc(R4C_KIND_THREAD, t);
    if (r4c_os_spawn(&t->os_thread, &t->os_tid, r4c_thread_trampoline, t) != 0) {
        r4c_slot_rollback(h);
        free(t);
        r4c_trap_fatal();
    }
    return h;
}

int32_t r4_thread_join(int32_t h) {
    uint32_t slot = 0;
    R4CThread *t = (R4CThread *)r4c_slot_begin_free(h, R4C_KIND_THREAD, &slot);
    if (r4c_os_thread_is_self(t->os_thread, t->os_tid)) {
        r4c_trap_safety();
    }
    r4c_os_thread_join(t->os_thread);
    int32_t rc = t->result;
    r4c_slot_release(slot);
    return rc;
}

int32_t r4_thread_cpu_count(void) {
    return r4c_os_cpu_count();
}

int32_t r4_thread_yield(void) {
    r4c_os_yield();
    return 0;
}

/* ============================================================================
 * 2. Atomics (Sequentially Consistent, Overflow-Checked Add)
 * ============================================================================
 */

int32_t r4_atomic_new(int32_t init) {
    R4CAtomic *a = (R4CAtomic *)calloc(1, sizeof(R4CAtomic));
    if (!a) r4c_trap_fatal();
    r4c_atomic_init_i32(&a->val, init);
    return r4c_slot_alloc(R4C_KIND_ATOMIC, a);
}

int32_t r4_atomic_load(int32_t h) {
    uint32_t slot = 0;
    R4CAtomic *a = (R4CAtomic *)r4c_slot_acquire(h, R4C_KIND_ATOMIC, &slot);
    int32_t v = r4c_atomic_load_i32(&a->val);
    r4c_slot_release(slot);
    return v;
}

int32_t r4_atomic_store(int32_t h, int32_t v) {
    uint32_t slot = 0;
    R4CAtomic *a = (R4CAtomic *)r4c_slot_acquire(h, R4C_KIND_ATOMIC, &slot);
    r4c_atomic_store_i32(&a->val, v);
    r4c_slot_release(slot);
    return 0;
}

/* Overflow-checked atomic add: returns the NEW value after adding `delta`.
 * Traps exit 3 without modifying the stored value on signed Int32 overflow. */
int32_t r4_atomic_add(int32_t h, int32_t delta) {
    uint32_t slot = 0;
    R4CAtomic *a = (R4CAtomic *)r4c_slot_acquire(h, R4C_KIND_ATOMIC, &slot);
    int32_t cur = r4c_atomic_load_i32(&a->val);
    for (;;) {
        int64_t next = (int64_t)cur + (int64_t)delta;
        if (next < (int64_t)INT32_MIN || next > (int64_t)INT32_MAX) {
            r4c_slot_release(slot);
            r4c_trap_fatal();
        }
        int32_t desired = (int32_t)next;
        if (r4c_atomic_cas_i32(&a->val, &cur, desired)) {
            r4c_slot_release(slot);
            return desired;
        }
    }
}

int32_t r4_atomic_cas(int32_t h, int32_t expected, int32_t desired) {
    uint32_t slot = 0;
    R4CAtomic *a = (R4CAtomic *)r4c_slot_acquire(h, R4C_KIND_ATOMIC, &slot);
    int32_t exp = expected;
    int ok = r4c_atomic_cas_i32(&a->val, &exp, desired);
    r4c_slot_release(slot);
    return ok ? 1 : 0;
}

int32_t r4_atomic_free(int32_t h) {
    uint32_t slot = 0;
    (void)r4c_slot_begin_free(h, R4C_KIND_ATOMIC, &slot);
    r4c_slot_release(slot);
    return 0;
}

/* ============================================================================
 * 3. Non-Recursive Checked Mutexes (Deterministic Trap on Unlocked/Bad Unlock)
 * ============================================================================
 */

int32_t r4_mutex_new(void) {
    R4CMutex *m = (R4CMutex *)calloc(1, sizeof(R4CMutex));
    if (!m) r4c_trap_fatal();
    r4c_lock_init(&m->lock);
    r4c_cond_init(&m->cv);
    m->owner = 0;
    m->waiters = 0;
    m->locked = 0;
    return r4c_slot_alloc(R4C_KIND_MUTEX, m);
}

int32_t r4_mutex_lock(int32_t h) {
    uint32_t slot = 0;
    uint64_t self = r4c_self_tid();
    R4CMutex *m = (R4CMutex *)r4c_slot_acquire(h, R4C_KIND_MUTEX, &slot);

    r4c_lock_acquire(&m->lock);
    if (m->locked && m->owner == self) {
        r4c_lock_release(&m->lock);
        r4c_slot_release(slot);
        r4c_trap_safety();
    }
    while (m->locked) {
        m->waiters++;
        r4c_cond_wait(&m->cv, &m->lock);
        m->waiters--;
    }
    m->locked = 1;
    m->owner = self;
    r4c_lock_release(&m->lock);

    r4c_slot_release(slot);
    return 0;
}

int32_t r4_mutex_unlock(int32_t h) {
    uint32_t slot = 0;
    uint64_t self = r4c_self_tid();
    R4CMutex *m = (R4CMutex *)r4c_slot_acquire(h, R4C_KIND_MUTEX, &slot);

    r4c_lock_acquire(&m->lock);
    if (!m->locked || m->owner != self) {
        r4c_lock_release(&m->lock);
        r4c_slot_release(slot);
        r4c_trap_safety();
    }
    m->locked = 0;
    m->owner = 0;
    if (m->waiters > 0) {
        r4c_cond_signal(&m->cv);
    }
    r4c_lock_release(&m->lock);

    r4c_slot_release(slot);
    return 0;
}

int32_t r4_mutex_free(int32_t h) {
    if (h <= 0) r4c_trap_safety();
    uint32_t uh = (uint32_t)h;
    uint32_t slot = uh & R4C_SLOT_MASK;
    uint32_t gen = uh >> R4C_SLOT_BITS;

    r4c_lock_acquire(&g_table_lock);
    if (slot == 0 || slot >= g_slot_next || gen == 0 || gen > R4C_GEN_MAX) {
        r4c_lock_release(&g_table_lock);
        r4c_trap_safety();
    }
    R4CSlot *s = &g_slots[slot];
    if (!s->alive || (uint32_t)s->gen != gen || s->kind != R4C_KIND_MUTEX || s->obj == NULL) {
        r4c_lock_release(&g_table_lock);
        r4c_trap_safety();
    }
    if (s->refs > 0) {
        r4c_lock_release(&g_table_lock);
        r4c_trap_safety();
    }
    R4CMutex *m = (R4CMutex *)s->obj;
    if (m->locked) {
        r4c_lock_release(&g_table_lock);
        r4c_trap_safety();
    }
    s->alive = 0;
    s->gen = r4c_next_gen(s->gen);
    s->obj = NULL;
    s->kind = R4C_KIND_NONE;
    r4c_free_queue_push_locked(slot);
    r4c_lock_release(&g_table_lock);

    r4c_destroy_object(R4C_KIND_MUTEX, m);
    return 0;
}

/* ============================================================================
 * 4. Bounded MPMC Ring-Buffer Channels
 * ============================================================================
 */

static void r4c_chan_close_internal(R4CChan *ch) {
    r4c_lock_acquire(&ch->lock);
    ch->closed = 1;
    r4c_cond_broadcast(&ch->not_full);
    r4c_cond_broadcast(&ch->not_empty);
    r4c_lock_release(&ch->lock);
}

int32_t r4_chan_new(int32_t cap) {
    if (cap < 1 || cap > R4C_MAX_CHAN_CAP) r4c_trap_safety();
    R4CChan *ch = (R4CChan *)calloc(1, sizeof(R4CChan));
    if (!ch) r4c_trap_fatal();
    ch->buf = (int32_t *)calloc((size_t)cap, sizeof(int32_t));
    if (!ch->buf) {
        free(ch);
        r4c_trap_fatal();
    }
    r4c_lock_init(&ch->lock);
    r4c_cond_init(&ch->not_full);
    r4c_cond_init(&ch->not_empty);
    ch->cap = (uint32_t)cap;
    return r4c_slot_alloc(R4C_KIND_CHAN, ch);
}

int32_t r4_chan_send(int32_t h, int32_t val) {
    uint32_t slot = 0;
    R4CChan *ch = (R4CChan *)r4c_slot_acquire(h, R4C_KIND_CHAN, &slot);

    r4c_lock_acquire(&ch->lock);
    while (ch->count == ch->cap && !ch->closed) {
        ch->waiters_send++;
        r4c_cond_wait(&ch->not_full, &ch->lock);
        ch->waiters_send--;
    }
    if (ch->closed) {
        r4c_lock_release(&ch->lock);
        r4c_slot_release(slot);
        return -1;
    }
    ch->buf[ch->tail] = val;
    ch->tail = (ch->tail + 1U) % ch->cap;
    ch->count++;
    if (ch->waiters_recv > 0) {
        r4c_cond_signal(&ch->not_empty);
    }
    r4c_lock_release(&ch->lock);

    r4c_slot_release(slot);
    return 0;
}

int32_t r4_chan_try_send(int32_t h, int32_t val) {
    uint32_t slot = 0;
    R4CChan *ch = (R4CChan *)r4c_slot_acquire(h, R4C_KIND_CHAN, &slot);

    r4c_lock_acquire(&ch->lock);
    if (ch->closed) {
        r4c_lock_release(&ch->lock);
        r4c_slot_release(slot);
        return -1;
    }
    if (ch->count == ch->cap) {
        r4c_lock_release(&ch->lock);
        r4c_slot_release(slot);
        return 1;
    }
    ch->buf[ch->tail] = val;
    ch->tail = (ch->tail + 1U) % ch->cap;
    ch->count++;
    if (ch->waiters_recv > 0) {
        r4c_cond_signal(&ch->not_empty);
    }
    r4c_lock_release(&ch->lock);

    r4c_slot_release(slot);
    return 0;
}

int32_t r4_chan_recv_into(int32_t h, int32_t atomic_out_h) {
    uint32_t ch_slot = 0;
    uint32_t out_slot = 0;
    R4CChan *ch = (R4CChan *)r4c_slot_acquire(h, R4C_KIND_CHAN, &ch_slot);
    R4CAtomic *out = (R4CAtomic *)r4c_slot_acquire(atomic_out_h, R4C_KIND_ATOMIC, &out_slot);

    r4c_lock_acquire(&ch->lock);
    while (ch->count == 0 && !ch->closed) {
        ch->waiters_recv++;
        r4c_cond_wait(&ch->not_empty, &ch->lock);
        ch->waiters_recv--;
    }
    if (ch->count == 0 && ch->closed) {
        r4c_lock_release(&ch->lock);
        r4c_slot_release(out_slot);
        r4c_slot_release(ch_slot);
        return 0;
    }
    int32_t val = ch->buf[ch->head];
    ch->head = (ch->head + 1U) % ch->cap;
    ch->count--;
    if (ch->waiters_send > 0) {
        r4c_cond_signal(&ch->not_full);
    }
    r4c_lock_release(&ch->lock);

    r4c_atomic_store_i32(&out->val, val);
    r4c_slot_release(out_slot);
    r4c_slot_release(ch_slot);
    return 1;
}

int32_t r4_chan_try_recv_into(int32_t h, int32_t atomic_out_h) {
    uint32_t ch_slot = 0;
    uint32_t out_slot = 0;
    R4CChan *ch = (R4CChan *)r4c_slot_acquire(h, R4C_KIND_CHAN, &ch_slot);
    R4CAtomic *out = (R4CAtomic *)r4c_slot_acquire(atomic_out_h, R4C_KIND_ATOMIC, &out_slot);

    r4c_lock_acquire(&ch->lock);
    if (ch->count == 0) {
        int32_t rc = ch->closed ? 0 : 2;
        r4c_lock_release(&ch->lock);
        r4c_slot_release(out_slot);
        r4c_slot_release(ch_slot);
        return rc;
    }
    int32_t val = ch->buf[ch->head];
    ch->head = (ch->head + 1U) % ch->cap;
    ch->count--;
    if (ch->waiters_send > 0) {
        r4c_cond_signal(&ch->not_full);
    }
    r4c_lock_release(&ch->lock);

    r4c_atomic_store_i32(&out->val, val);
    r4c_slot_release(out_slot);
    r4c_slot_release(ch_slot);
    return 1;
}

int32_t r4_chan_recv(int32_t h) {
    uint32_t slot = 0;
    R4CChan *ch = (R4CChan *)r4c_slot_acquire(h, R4C_KIND_CHAN, &slot);

    r4c_lock_acquire(&ch->lock);
    while (ch->count == 0 && !ch->closed) {
        ch->waiters_recv++;
        r4c_cond_wait(&ch->not_empty, &ch->lock);
        ch->waiters_recv--;
    }
    if (ch->count == 0 && ch->closed) {
        r4c_lock_release(&ch->lock);
        r4c_slot_release(slot);
        return -1;
    }
    int32_t val = ch->buf[ch->head];
    ch->head = (ch->head + 1U) % ch->cap;
    ch->count--;
    if (ch->waiters_send > 0) {
        r4c_cond_signal(&ch->not_full);
    }
    r4c_lock_release(&ch->lock);

    r4c_slot_release(slot);
    return val;
}

int32_t r4_chan_close(int32_t h) {
    uint32_t slot = 0;
    R4CChan *ch = (R4CChan *)r4c_slot_acquire(h, R4C_KIND_CHAN, &slot);
    r4c_chan_close_internal(ch);
    r4c_slot_release(slot);
    return 0;
}

int32_t r4_chan_len(int32_t h) {
    uint32_t slot = 0;
    R4CChan *ch = (R4CChan *)r4c_slot_acquire(h, R4C_KIND_CHAN, &slot);
    r4c_lock_acquire(&ch->lock);
    int32_t n = (int32_t)ch->count;
    r4c_lock_release(&ch->lock);
    r4c_slot_release(slot);
    return n;
}

int32_t r4_chan_free(int32_t h) {
    uint32_t slot = 0;
    R4CChan *ch = (R4CChan *)r4c_slot_begin_free(h, R4C_KIND_CHAN, &slot);
    r4c_chan_close_internal(ch);
    r4c_slot_release(slot);
    return 0;
}

/* ============================================================================
 * 5. Worker Pool (1..32 Workers, Dynamic Job Table)
 * ============================================================================
 */

int32_t r4_pool_new(int32_t n_workers) {
    if (n_workers < 1 || n_workers > R4C_MAX_WORKERS) r4c_trap_safety();
    R4CPool *p = (R4CPool *)calloc(1, sizeof(R4CPool));
    if (!p) r4c_trap_fatal();
    p->threads = (r4c_os_thread_t *)calloc((size_t)n_workers, sizeof(r4c_os_thread_t));
    p->tids = (r4c_os_tid_t *)calloc((size_t)n_workers, sizeof(r4c_os_tid_t));
    if (!p->threads || !p->tids) {
        free(p->threads);
        free(p->tids);
        free(p);
        r4c_trap_fatal();
    }
    r4c_lock_init(&p->lock);
    r4c_cond_init(&p->cv_work);
    r4c_cond_init(&p->cv_done);
    p->n_workers = (uint32_t)n_workers;

    int32_t h = r4c_slot_alloc(R4C_KIND_POOL, p);
    for (uint32_t i = 0; i < p->n_workers; i++) {
        if (r4c_os_spawn(&p->threads[i], &p->tids[i], r4c_pool_trampoline, p) != 0) {
            r4c_lock_acquire(&p->lock);
            p->shutdown = 1;
            r4c_cond_broadcast(&p->cv_work);
            r4c_lock_release(&p->lock);
            for (uint32_t j = 0; j < p->spawned; j++) {
                r4c_os_thread_join(p->threads[j]);
            }
            r4c_slot_rollback(h);
            r4c_destroy_object(R4C_KIND_POOL, p);
            r4c_trap_fatal();
        }
        p->spawned++;
    }
    return h;
}

int32_t r4_pool_submit(int32_t pool_h, int32_t task_id, int32_t arg) {
    uint32_t slot = 0;
    R4CPool *p = (R4CPool *)r4c_slot_acquire(pool_h, R4C_KIND_POOL, &slot);

    r4c_lock_acquire(&p->lock);
    if (p->shutdown) {
        r4c_lock_release(&p->lock);
        r4c_slot_release(slot);
        return -1;
    }
    if (p->job_count >= R4C_MAX_POOL_JOBS) {
        r4c_lock_release(&p->lock);
        r4c_slot_release(slot);
        r4c_trap_fatal();
    }
    if (p->job_count == p->job_cap) {
        uint32_t new_cap = p->job_cap ? p->job_cap * 2U : 64U;
        if (new_cap > R4C_MAX_POOL_JOBS) new_cap = R4C_MAX_POOL_JOBS;
        R4CJob *nj = (R4CJob *)realloc(p->jobs, (size_t)new_cap * sizeof(R4CJob));
        if (!nj) {
            r4c_lock_release(&p->lock);
            r4c_slot_release(slot);
            r4c_trap_fatal();
        }
        p->jobs = nj;
        p->job_cap = new_cap;
    }
    uint32_t idx = p->job_count++;
    p->jobs[idx].task_id = task_id;
    p->jobs[idx].arg = arg;
    p->jobs[idx].result = 0;
    p->jobs[idx].done = 0;
    p->pending_count++;
    r4c_cond_signal(&p->cv_work);
    r4c_lock_release(&p->lock);

    r4c_slot_release(slot);
    return (int32_t)idx;
}

int32_t r4_pool_wait_all(int32_t pool_h) {
    uint32_t slot = 0;
    R4CPool *p = (R4CPool *)r4c_slot_acquire(pool_h, R4C_KIND_POOL, &slot);
    if (tls_cur_pool == p) {
        r4c_slot_release(slot);
        r4c_trap_safety();
    }

    r4c_lock_acquire(&p->lock);
    while (p->pending_count > 0) {
        r4c_cond_wait(&p->cv_done, &p->lock);
    }
    r4c_lock_release(&p->lock);

    r4c_slot_release(slot);
    return 0;
}

int32_t r4_pool_result(int32_t pool_h, int32_t job_idx) {
    uint32_t slot = 0;
    R4CPool *p = (R4CPool *)r4c_slot_acquire(pool_h, R4C_KIND_POOL, &slot);

    r4c_lock_acquire(&p->lock);
    if (job_idx < 0 || (uint32_t)job_idx >= p->job_count) {
        r4c_lock_release(&p->lock);
        r4c_slot_release(slot);
        r4c_trap_safety();
    }
    if (!p->jobs[(uint32_t)job_idx].done && tls_cur_pool == p) {
        r4c_lock_release(&p->lock);
        r4c_slot_release(slot);
        r4c_trap_safety();
    }
    while (!p->jobs[(uint32_t)job_idx].done) {
        r4c_cond_wait(&p->cv_done, &p->lock);
    }
    int32_t rc = p->jobs[(uint32_t)job_idx].result;
    r4c_lock_release(&p->lock);

    r4c_slot_release(slot);
    return rc;
}

int32_t r4_pool_free(int32_t pool_h) {
    uint32_t slot = 0;
    R4CPool *p = (R4CPool *)r4c_slot_begin_free(pool_h, R4C_KIND_POOL, &slot);
    if (tls_cur_pool == p) {
        r4c_trap_safety();
    }

    r4c_lock_acquire(&p->lock);
    p->shutdown = 1;
    r4c_cond_broadcast(&p->cv_work);
    r4c_lock_release(&p->lock);

    for (uint32_t i = 0; i < p->spawned; i++) {
        r4c_os_thread_join(p->threads[i]);
    }
    p->spawned = 0;
    r4c_slot_release(slot);
    return 0;
}
