/*
 * Runelle Stage-4 Portable Synergy Companion Runtime (Pure C11)
 *
 * Provides zero-copy shared-memory frame rings, bidirectional process pipes
 * with 0x1F unit-separator argv/env encoding, zombie-aware parent watchdog,
 * non-blocking exclusive directory locks, fsync'd atomic file replacement,
 * and wrap-safe monotonic millisecond clock.
 *
 * Portability:
 *   - Linux   : glibc 2.34+ links libc.so.6 only (older glibc: pass -lrt)
 *   - macOS   : POSIX shm_open/mmap/flock/poll/clock_gettime + kill(pid, 0)
 *   - Windows : CreateFileMappingA/MapViewOfFile/CreateProcessA/LockFileEx/
 *               MoveFileExA/GetTickCount64 (MSVC /std:c11 /W4 /WX clean)
 *
 * Note:
 *   Compile with -DR4_SYNERGY_SHM_ONLY when linking alongside
 *   runtime-stage4-agent-portable.c to omit the 10 r4_proc_* definitions
 *   (which conflict with runtime-stage4-agent-portable.c) while keeping
 *   r4_shm_*, r4_parent_alive, r4_dir_*, r4_atomic_write_sync, and r4_mono_*.
 *   Without -DR4_SYNERGY_SHM_ONLY, all 23 symbols are exported.
 *
 * Interop with runtime-stage4(-portable).o strictly via public helpers:
 *   r4_alloc, r4_realloc, r4_free, r4_len, r4_get8, r4_set8, r4_get32, r4_set32
 *
 * Process spawn encoding (ASCII 0x1F Unit Separator, decimal 31):
 *   - cmd_argv_sep_h : "exe\x1farg1\x1farg2" (max 256 args, no NUL bytes)
 *   - env_sep_h      : "KEY1=VAL1\x1fKEY2=VAL2", or empty / <= 0 to inherit
 *                      the parent process environment
 *   - flags          : bit 0 (1) = create child in a new process group
 *
 * Process stdout/stderr read return contract:
 *   - positive handle : newly allocated byte buffer containing read bytes
 *                       (length > 0 on data, length == 0 on poll timeout)
 *   - -1              : EOF reached (pipe closed) or unrecoverable read error
 *   Caller owns every returned positive handle and must call r4_free().
 *
 * Shared-memory header layout (64 bytes = 16 x uint32_t, little-endian host):
 *   [0] magic       = 0x52345348 ("R4SH")
 *   [1] cap         = pixel buffer capacity in bytes (excluding 64B header)
 *   [2] seq         = atomic frame sequence number (release store / acquire load)
 *   [3] width       = frame width in pixels
 *   [4] height      = frame height in pixels
 *   [5] fmt         = pixel format (1 = RGBA8, 2 = BGRA8, caller-defined otherwise)
 *   [6] stride      = row stride in bytes
 *   [7] payload_len = byte count written into pixel buffer at offset +64
 *   [8] lock_flag   = odd during active write, even when committed (seqlock)
 *   [9..15]         = reserved (zero)
 *
 * Generational handle layout (positive 31-bit int32_t, disjoint partitions):
 *   - shm   handles : slots [  1 .. 256]
 *   - proc  handles : slots [257 .. 512]
 *   - lock  handles : slots [513 .. 768]
 *
 * Deterministic trap codes:
 *   exit 2: invalid/0/negative/wrong-gen/wrong-kind handle, double-close,
 *           double-unlock, negative size/max_bytes.
 *   exit 3: host OOM or handle table exhaustion.
 *
 * Exported symbols (23):
 *   r4_shm_create, r4_shm_open, r4_shm_write_frame, r4_shm_read_frame,
 *   r4_shm_seq, r4_shm_close, r4_shm_unlink,
 *   r4_proc_spawn, r4_proc_write, r4_proc_close_stdin,
 *   r4_proc_read_stdout, r4_proc_read_stderr, r4_proc_pid, r4_proc_alive,
 *   r4_proc_kill, r4_proc_wait, r4_proc_close,
 *   r4_parent_alive, r4_dir_lock, r4_dir_unlock,
 *   r4_atomic_write_sync, r4_mono_ms, r4_mono_diff_ms
 */

#if defined(_WIN32)
#ifndef _CRT_SECURE_NO_WARNINGS
#define _CRT_SECURE_NO_WARNINGS
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <io.h>
#include <limits.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#else
#if defined(__APPLE__)
#define _DARWIN_C_SOURCE
#else
#ifndef _DEFAULT_SOURCE
#define _DEFAULT_SOURCE
#endif
#ifndef _POSIX_C_SOURCE
#define _POSIX_C_SOURCE 200809L
#endif
#endif
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
extern char **environ;
#endif

extern int32_t r4_alloc(int32_t bytes);
extern int32_t r4_realloc(int32_t h, int32_t new_bytes);
extern int32_t r4_free(int32_t h);
extern int32_t r4_len(int32_t h);
extern int32_t r4_get8(int32_t h, int32_t idx);
extern int32_t r4_set8(int32_t h, int32_t idx, int32_t v);
extern int32_t r4_get32(int32_t h, int32_t idx);
extern int32_t r4_set32(int32_t h, int32_t idx, int32_t v);

#if defined(_MSC_VER)
#define R4S_NORETURN __declspec(noreturn)
#define R4S_EXIT(code) _exit(code)
#else
#define R4S_NORETURN _Noreturn
#define R4S_EXIT(code) _exit(code)
#endif

static R4S_NORETURN void r4s_trap_safety(void) {
    R4S_EXIT(2);
}

static R4S_NORETURN void r4s_trap_fatal(void) {
    R4S_EXIT(3);
}

/* ============================================================================
 * Constants & Generational Handle Tables
 * ============================================================================
 */

enum {
    R4S_SLOT_BITS = 17U,
    R4S_SLOT_MASK = (1U << 17) - 1U,
    R4S_GEN_MAX   = 16383U,

    R4S_SHM_BASE  = 1U,
    R4S_SHM_COUNT = 256U,

    R4S_PROC_BASE  = 257U,
    R4S_PROC_COUNT = 256U,

    R4S_LOCK_BASE  = 513U,
    R4S_LOCK_COUNT = 256U,

    R4S_SHM_MAGIC       = 0x52345348U, /* "R4SH" */
    R4S_SHM_HDR_BYTES   = 64U,
    R4S_SHM_MAX_CAP     = 268435456U,  /* 256 MiB */
    R4S_SHM_MAX_NAME    = 200U,
    R4S_SHM_READ_TRIES  = 8,

    R4S_PROC_SEP        = 0x1F,
    R4S_PROC_MAX_ARGS   = 256,
    R4S_PROC_MAX_ENV    = 256,
    R4S_PROC_MAX_READ   = 16777216,    /* 16 MiB per read call */
    R4S_PROC_FLAG_PGROUP = 1
};

typedef struct {
    uint8_t *base;
    size_t   map_size;
    uint32_t cap;
#if defined(_WIN32)
    HANDLE   mapping;
#endif
    uint16_t gen;
    uint8_t  alive;
} R4ShmSlot;

#ifndef R4_SYNERGY_SHM_ONLY
typedef struct {
#if defined(_WIN32)
    HANDLE   h_proc;
    HANDLE   h_stdin;
    HANDLE   h_stdout;
    HANDLE   h_stderr;
    DWORD    pid;
#else
    pid_t    pid;
    int      fd_stdin;
    int      fd_stdout;
    int      fd_stderr;
#endif
    int32_t  exit_code;
    uint8_t  exited;
    uint8_t  is_pgroup;
    uint16_t gen;
    uint8_t  alive;
} R4ProcSlot;
#endif

typedef struct {
#if defined(_WIN32)
    HANDLE   h_file;
#else
    int      fd;
#endif
    uint16_t gen;
    uint8_t  alive;
} R4LockSlot;

static R4ShmSlot  g_shms[R4S_SHM_COUNT];
static uint32_t   g_shm_free_q[R4S_SHM_COUNT];
static uint32_t   g_shm_free_head = 0, g_shm_free_tail = 0, g_shm_free_cnt = 0, g_shm_next = 0;

#ifndef R4_SYNERGY_SHM_ONLY
static R4ProcSlot g_procs[R4S_PROC_COUNT];
static uint32_t   g_proc_free_q[R4S_PROC_COUNT];
static uint32_t   g_proc_free_head = 0, g_proc_free_tail = 0, g_proc_free_cnt = 0, g_proc_next = 0;
#endif

static R4LockSlot g_locks[R4S_LOCK_COUNT];
static uint32_t   g_lock_free_q[R4S_LOCK_COUNT];
static uint32_t   g_lock_free_head = 0, g_lock_free_tail = 0, g_lock_free_cnt = 0, g_lock_next = 0;

static int32_t r4s_make_handle(uint32_t slot, uint16_t gen) {
    return (int32_t)(((uint32_t)gen << R4S_SLOT_BITS) | slot);
}

static uint16_t r4s_next_gen(uint16_t gen) {
    return (gen == 0 || gen >= R4S_GEN_MAX) ? 1U : (uint16_t)(gen + 1U);
}

static R4ShmSlot *r4s_resolve_shm(int32_t h) {
    if (h <= 0) r4s_trap_safety();
    uint32_t uh = (uint32_t)h;
    uint32_t slot = uh & R4S_SLOT_MASK;
    uint32_t gen = uh >> R4S_SLOT_BITS;
    if (slot < R4S_SHM_BASE || slot >= R4S_SHM_BASE + R4S_SHM_COUNT) r4s_trap_safety();
    if (gen == 0 || gen > R4S_GEN_MAX) r4s_trap_safety();
    uint32_t idx = slot - R4S_SHM_BASE;
    if (idx >= g_shm_next) r4s_trap_safety();
    R4ShmSlot *s = &g_shms[idx];
    if (!s->alive || (uint32_t)s->gen != gen) r4s_trap_safety();
    return s;
}

static int32_t r4s_alloc_shm_slot(uint8_t *base, size_t map_size, uint32_t cap) {
    uint32_t idx = 0;
    if (g_shm_free_cnt > 0) {
        idx = g_shm_free_q[g_shm_free_head];
        g_shm_free_head = (g_shm_free_head + 1U) % R4S_SHM_COUNT;
        g_shm_free_cnt--;
    } else {
        if (g_shm_next >= R4S_SHM_COUNT) r4s_trap_fatal();
        idx = g_shm_next++;
        g_shms[idx].gen = 1U;
    }
    R4ShmSlot *s = &g_shms[idx];
    if (s->gen == 0) s->gen = 1U;
    s->base = base;
    s->map_size = map_size;
    s->cap = cap;
#if defined(_WIN32)
    s->mapping = NULL;
#endif
    s->alive = 1U;
    return r4s_make_handle(R4S_SHM_BASE + idx, s->gen);
}

static void r4s_release_shm_slot(uint32_t idx) {
    R4ShmSlot *s = &g_shms[idx];
    s->base = NULL;
    s->map_size = 0;
    s->cap = 0;
#if defined(_WIN32)
    s->mapping = NULL;
#endif
    s->alive = 0;
    s->gen = r4s_next_gen(s->gen);
    g_shm_free_q[g_shm_free_tail] = idx;
    g_shm_free_tail = (g_shm_free_tail + 1U) % R4S_SHM_COUNT;
    g_shm_free_cnt++;
}

#ifndef R4_SYNERGY_SHM_ONLY
static R4ProcSlot *r4s_resolve_proc(int32_t h) {
    if (h <= 0) r4s_trap_safety();
    uint32_t uh = (uint32_t)h;
    uint32_t slot = uh & R4S_SLOT_MASK;
    uint32_t gen = uh >> R4S_SLOT_BITS;
    if (slot < R4S_PROC_BASE || slot >= R4S_PROC_BASE + R4S_PROC_COUNT) r4s_trap_safety();
    if (gen == 0 || gen > R4S_GEN_MAX) r4s_trap_safety();
    uint32_t idx = slot - R4S_PROC_BASE;
    if (idx >= g_proc_next) r4s_trap_safety();
    R4ProcSlot *s = &g_procs[idx];
    if (!s->alive || (uint32_t)s->gen != gen) r4s_trap_safety();
    return s;
}

static int32_t r4s_alloc_proc_slot(void) {
    uint32_t idx = 0;
    if (g_proc_free_cnt > 0) {
        idx = g_proc_free_q[g_proc_free_head];
        g_proc_free_head = (g_proc_free_head + 1U) % R4S_PROC_COUNT;
        g_proc_free_cnt--;
    } else {
        if (g_proc_next >= R4S_PROC_COUNT) r4s_trap_fatal();
        idx = g_proc_next++;
        g_procs[idx].gen = 1U;
    }
    R4ProcSlot *s = &g_procs[idx];
    uint16_t gen = s->gen ? s->gen : 1U;
    memset(s, 0, sizeof(*s));
#if !defined(_WIN32)
    s->pid = -1;
    s->fd_stdin = -1;
    s->fd_stdout = -1;
    s->fd_stderr = -1;
#endif
    s->exit_code = -1;
    s->gen = gen;
    s->alive = 1U;
    return r4s_make_handle(R4S_PROC_BASE + idx, gen);
}

static void r4s_release_proc_slot(uint32_t idx) {
    R4ProcSlot *s = &g_procs[idx];
    uint16_t next_gen = r4s_next_gen(s->gen);
    memset(s, 0, sizeof(*s));
#if !defined(_WIN32)
    s->pid = -1;
    s->fd_stdin = -1;
    s->fd_stdout = -1;
    s->fd_stderr = -1;
#endif
    s->gen = next_gen;
    g_proc_free_q[g_proc_free_tail] = idx;
    g_proc_free_tail = (g_proc_free_tail + 1U) % R4S_PROC_COUNT;
    g_proc_free_cnt++;
}
#endif

static R4LockSlot *r4s_resolve_lock(int32_t h) {
    if (h <= 0) r4s_trap_safety();
    uint32_t uh = (uint32_t)h;
    uint32_t slot = uh & R4S_SLOT_MASK;
    uint32_t gen = uh >> R4S_SLOT_BITS;
    if (slot < R4S_LOCK_BASE || slot >= R4S_LOCK_BASE + R4S_LOCK_COUNT) r4s_trap_safety();
    if (gen == 0 || gen > R4S_GEN_MAX) r4s_trap_safety();
    uint32_t idx = slot - R4S_LOCK_BASE;
    if (idx >= g_lock_next) r4s_trap_safety();
    R4LockSlot *s = &g_locks[idx];
    if (!s->alive || (uint32_t)s->gen != gen) r4s_trap_safety();
    return s;
}

static int32_t r4s_alloc_lock_slot(void) {
    uint32_t idx = 0;
    if (g_lock_free_cnt > 0) {
        idx = g_lock_free_q[g_lock_free_head];
        g_lock_free_head = (g_lock_free_head + 1U) % R4S_LOCK_COUNT;
        g_lock_free_cnt--;
    } else {
        if (g_lock_next >= R4S_LOCK_COUNT) r4s_trap_fatal();
        idx = g_lock_next++;
        g_locks[idx].gen = 1U;
    }
    R4LockSlot *s = &g_locks[idx];
    if (s->gen == 0) s->gen = 1U;
#if defined(_WIN32)
    s->h_file = INVALID_HANDLE_VALUE;
#else
    s->fd = -1;
#endif
    s->alive = 1U;
    return r4s_make_handle(R4S_LOCK_BASE + idx, s->gen);
}

static void r4s_release_lock_slot(uint32_t idx) {
    R4LockSlot *s = &g_locks[idx];
#if defined(_WIN32)
    s->h_file = INVALID_HANDLE_VALUE;
#else
    s->fd = -1;
#endif
    s->alive = 0;
    s->gen = r4s_next_gen(s->gen);
    g_lock_free_q[g_lock_free_tail] = idx;
    g_lock_free_tail = (g_lock_free_tail + 1U) % R4S_LOCK_COUNT;
    g_lock_free_cnt++;
}

/* ============================================================================
 * Shared Helpers (Handle Copy, Atomics, Monotonic Clock, Path/Name Validation)
 * ============================================================================
 */

static void r4s_copy_from_handle(uint8_t *dst, int32_t src_h, int32_t len) {
    int32_t words = len / 4;
    for (int32_t i = 0; i < words; i++) {
        uint32_t w = (uint32_t)r4_get32(src_h, i);
        memcpy(dst + (size_t)i * 4U, &w, 4U);
    }
    for (int32_t i = words * 4; i < len; i++) {
        dst[i] = (uint8_t)(r4_get8(src_h, i) & 0xff);
    }
}

static void r4s_copy_to_handle(int32_t dst_h, const uint8_t *src, int32_t len) {
    int32_t words = len / 4;
    for (int32_t i = 0; i < words; i++) {
        uint32_t w = 0;
        memcpy(&w, src + (size_t)i * 4U, 4U);
        (void)r4_set32(dst_h, i, (int32_t)w);
    }
    for (int32_t i = words * 4; i < len; i++) {
        (void)r4_set8(dst_h, i, (int32_t)src[i]);
    }
}

static char *r4s_dup_cstr_checked(int32_t h, int32_t max_len, int32_t *out_len) {
    int32_t len = r4_len(h);
    if (len < 0 || len > max_len) return NULL;
    char *s = (char *)malloc((size_t)len + 1U);
    if (!s) r4s_trap_fatal();
    if (len > 0) r4s_copy_from_handle((uint8_t *)s, h, len);
    s[len] = '\0';
    for (int32_t i = 0; i < len; i++) {
        if (s[i] == '\0') {
            free(s);
            return NULL;
        }
    }
    if (out_len) *out_len = len;
    return s;
}

static uint32_t r4s_atomic_load_acq(const uint32_t *p) {
#if defined(_MSC_VER)
    return (uint32_t)InterlockedCompareExchange((volatile LONG *)p, 0, 0);
#else
    return __atomic_load_n(p, __ATOMIC_ACQUIRE);
#endif
}

static void r4s_atomic_store_rel(uint32_t *p, uint32_t v) {
#if defined(_MSC_VER)
    (void)InterlockedExchange((volatile LONG *)p, (LONG)v);
#else
    __atomic_store_n(p, v, __ATOMIC_RELEASE);
#endif
}

#ifndef R4_SYNERGY_SHM_ONLY
static void r4s_sleep_brief_ms(int32_t ms) {
#if defined(_WIN32)
    Sleep((DWORD)(ms > 0 ? ms : 1));
#else
    struct timespec req;
    req.tv_sec = ms / 1000;
    req.tv_nsec = (long)(ms % 1000) * 1000000L;
    (void)nanosleep(&req, NULL);
#endif
}
#endif

static void r4s_cpu_yield(void) {
#if defined(_WIN32)
    SwitchToThread();
#else
    struct timespec req = { 0, 100000L }; /* 100 us */
    (void)nanosleep(&req, NULL);
#endif
}

static uint64_t r4s_now_mono_ms_u64(void) {
#if defined(_WIN32)
    return (uint64_t)GetTickCount64();
#else
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0) return 0ULL;
    return (uint64_t)ts.tv_sec * 1000ULL + (uint64_t)(ts.tv_nsec / 1000000L);
#endif
}

int32_t r4_mono_ms(void) {
    return (int32_t)(uint32_t)(r4s_now_mono_ms_u64() & 0xFFFFFFFFULL);
}

int32_t r4_mono_diff_ms(int32_t start_ms, int32_t end_ms) {
    return (int32_t)((uint32_t)end_ms - (uint32_t)start_ms);
}

/* Normalizes a shared-memory name to "/<body>" (or "Local\\<body>" on Win32).
 * Rejects empty names, embedded NUL, "..", and any '/' beyond leading slash.
 */
static int r4s_normalize_shm_name(int32_t name_h, char *out, size_t out_cap) {
    int32_t raw_len = 0;
    char *raw = r4s_dup_cstr_checked(name_h, (int32_t)R4S_SHM_MAX_NAME, &raw_len);
    if (!raw || raw_len == 0) {
        free(raw);
        return -1;
    }
    const char *body = raw;
    if (body[0] == '/') body++;
    size_t body_len = strlen(body);
    if (body_len == 0 || body_len > R4S_SHM_MAX_NAME) {
        free(raw);
        return -1;
    }
    for (size_t i = 0; i < body_len; i++) {
        unsigned char c = (unsigned char)body[i];
        if (c == '/' || c == '\\' || c < 32U || c == 127U) {
            free(raw);
            return -1;
        }
        if (c == '.' && i + 1U < body_len && body[i + 1U] == '.') {
            free(raw);
            return -1;
        }
    }
#if defined(_WIN32)
    int n = snprintf(out, out_cap, "Local\\%s", body);
#else
    int n = snprintf(out, out_cap, "/%s", body);
#endif
    free(raw);
    if (n < 0 || (size_t)n >= out_cap) return -1;
    return 0;
}

/* ============================================================================
 * 1. Zero-Copy Shared-Memory Frame Ring (r4_shm_*)
 * ============================================================================
 */

int32_t r4_shm_create(int32_t name_h, int32_t cap_bytes) {
    if (cap_bytes <= 0 || (uint32_t)cap_bytes > R4S_SHM_MAX_CAP) return -1;
    char norm[256];
    if (r4s_normalize_shm_name(name_h, norm, sizeof(norm)) != 0) return -1;

    uint32_t cap = (uint32_t)cap_bytes;
    size_t total = (size_t)R4S_SHM_HDR_BYTES + (size_t)cap;

#if defined(_WIN32)
    DWORD hi = (DWORD)(((uint64_t)total >> 32) & 0xFFFFFFFFULL);
    DWORD lo = (DWORD)((uint64_t)total & 0xFFFFFFFFULL);
    HANDLE hmap = CreateFileMappingA(INVALID_HANDLE_VALUE, NULL, PAGE_READWRITE, hi, lo, norm);
    if (!hmap) return -1;
    void *ptr = MapViewOfFile(hmap, FILE_MAP_ALL_ACCESS, 0, 0, total);
    if (!ptr) {
        (void)CloseHandle(hmap);
        return -1;
    }
    uint8_t *base = (uint8_t *)ptr;
    uint32_t *hdr = (uint32_t *)base;
    memset(hdr, 0, R4S_SHM_HDR_BYTES);
    hdr[1] = cap;
    r4s_atomic_store_rel(&hdr[8], 0U);
    r4s_atomic_store_rel(&hdr[2], 0U);
    r4s_atomic_store_rel(&hdr[0], R4S_SHM_MAGIC);
    int32_t h = r4s_alloc_shm_slot(base, total, cap);
    R4ShmSlot *s = r4s_resolve_shm(h);
    s->mapping = hmap;
    return h;
#else
    int fd = shm_open(norm, O_CREAT | O_RDWR, 0600);
    if (fd < 0) return -1;
    if (ftruncate(fd, (off_t)total) != 0) {
        (void)close(fd);
        return -1;
    }
    void *ptr = mmap(NULL, total, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    int saved_err = errno;
    (void)close(fd);
    errno = saved_err;
    if (ptr == MAP_FAILED) return -1;

    uint8_t *base = (uint8_t *)ptr;
    uint32_t *hdr = (uint32_t *)base;
    memset(hdr, 0, R4S_SHM_HDR_BYTES);
    hdr[1] = cap;
    r4s_atomic_store_rel(&hdr[8], 0U);
    r4s_atomic_store_rel(&hdr[2], 0U);
    r4s_atomic_store_rel(&hdr[0], R4S_SHM_MAGIC);
    return r4s_alloc_shm_slot(base, total, cap);
#endif
}

int32_t r4_shm_open(int32_t name_h) {
    char norm[256];
    if (r4s_normalize_shm_name(name_h, norm, sizeof(norm)) != 0) return -1;

#if defined(_WIN32)
    HANDLE hmap = OpenFileMappingA(FILE_MAP_ALL_ACCESS, FALSE, norm);
    if (!hmap) return -1;
    void *ptr = MapViewOfFile(hmap, FILE_MAP_ALL_ACCESS, 0, 0, 0);
    if (!ptr) {
        (void)CloseHandle(hmap);
        return -1;
    }
    MEMORY_BASIC_INFORMATION mbi;
    memset(&mbi, 0, sizeof(mbi));
    if (VirtualQuery(ptr, &mbi, sizeof(mbi)) == 0 || mbi.RegionSize < R4S_SHM_HDR_BYTES) {
        (void)UnmapViewOfFile(ptr);
        (void)CloseHandle(hmap);
        return -1;
    }
    uint8_t *base = (uint8_t *)ptr;
    uint32_t *hdr = (uint32_t *)base;
    uint32_t magic = r4s_atomic_load_acq(&hdr[0]);
    uint32_t cap = hdr[1];
    if (magic != R4S_SHM_MAGIC || cap == 0 || cap > R4S_SHM_MAX_CAP ||
        (size_t)R4S_SHM_HDR_BYTES + (size_t)cap > mbi.RegionSize) {
        (void)UnmapViewOfFile(ptr);
        (void)CloseHandle(hmap);
        return -1;
    }
    size_t total = (size_t)R4S_SHM_HDR_BYTES + (size_t)cap;
    int32_t h = r4s_alloc_shm_slot(base, total, cap);
    R4ShmSlot *s = r4s_resolve_shm(h);
    s->mapping = hmap;
    return h;
#else
    int fd = shm_open(norm, O_RDWR, 0);
    if (fd < 0) return -1;
    struct stat st;
    if (fstat(fd, &st) != 0 || st.st_size < (off_t)R4S_SHM_HDR_BYTES ||
        (uint64_t)st.st_size > (uint64_t)R4S_SHM_HDR_BYTES + (uint64_t)R4S_SHM_MAX_CAP) {
        (void)close(fd);
        return -1;
    }
    size_t total = (size_t)st.st_size;
    void *ptr = mmap(NULL, total, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    (void)close(fd);
    if (ptr == MAP_FAILED) return -1;

    uint8_t *base = (uint8_t *)ptr;
    uint32_t *hdr = (uint32_t *)base;
    uint32_t magic = r4s_atomic_load_acq(&hdr[0]);
    uint32_t cap = hdr[1];
    if (magic != R4S_SHM_MAGIC || cap == 0 || cap > R4S_SHM_MAX_CAP ||
        (size_t)R4S_SHM_HDR_BYTES + (size_t)cap > total) {
        (void)munmap(ptr, total);
        return -1;
    }
    return r4s_alloc_shm_slot(base, total, cap);
#endif
}

int32_t r4_shm_write_frame(
    int32_t shm_h,
    int32_t width,
    int32_t height,
    int32_t fmt,
    int32_t seq,
    int32_t pix_h
) {
    R4ShmSlot *s = r4s_resolve_shm(shm_h);
    if (width < 0 || height < 0) return -1;
    int32_t plen = r4_len(pix_h);
    if (plen < 0 || (uint32_t)plen > s->cap) return -1;

    uint32_t stride = 0;
    if (fmt == 1 || fmt == 2) {
        uint64_t row_bytes = (uint64_t)(uint32_t)width * 4ULL;
        if (row_bytes > (uint64_t)UINT32_MAX) return -1;
        if (height > 0 && row_bytes * (uint64_t)(uint32_t)height > (uint64_t)(uint32_t)plen) {
            return -1;
        }
        stride = (uint32_t)row_bytes;
    } else if (height > 0) {
        stride = (uint32_t)plen / (uint32_t)height;
    } else {
        stride = (uint32_t)plen;
    }

    uint32_t *hdr = (uint32_t *)s->base;
    if (r4s_atomic_load_acq(&hdr[0]) != R4S_SHM_MAGIC) return -1;

    uint32_t gen_odd = (hdr[8] & ~1U) + 1U;
    r4s_atomic_store_rel(&hdr[8], gen_odd);

    hdr[3] = (uint32_t)width;
    hdr[4] = (uint32_t)height;
    hdr[5] = (uint32_t)fmt;
    hdr[6] = stride;
    hdr[7] = (uint32_t)plen;
    if (plen > 0) {
        r4s_copy_from_handle(s->base + R4S_SHM_HDR_BYTES, pix_h, plen);
    }
    r4s_atomic_store_rel(&hdr[2], (uint32_t)seq);
    r4s_atomic_store_rel(&hdr[8], gen_odd + 1U);
    return plen;
}

int32_t r4_shm_read_frame(int32_t shm_h, int32_t meta_out_h, int32_t pix_out_h) {
    R4ShmSlot *s = r4s_resolve_shm(shm_h);
    if (r4_len(meta_out_h) < 24) return -1;
    (void)r4_len(pix_out_h); /* validate handle upfront */

    uint32_t *hdr = (uint32_t *)s->base;
    for (int attempt = 0; attempt < R4S_SHM_READ_TRIES; attempt++) {
        uint32_t magic = r4s_atomic_load_acq(&hdr[0]);
        uint32_t cap = hdr[1];
        if (magic != R4S_SHM_MAGIC || cap == 0 || cap > R4S_SHM_MAX_CAP ||
            (size_t)R4S_SHM_HDR_BYTES + (size_t)cap > s->map_size) {
            return -1;
        }
        uint32_t l1 = r4s_atomic_load_acq(&hdr[8]);
        if (l1 & 1U) {
            r4s_cpu_yield();
            continue;
        }
        uint32_t seq1   = r4s_atomic_load_acq(&hdr[2]);
        uint32_t width  = hdr[3];
        uint32_t height = hdr[4];
        uint32_t fmt    = hdr[5];
        uint32_t stride = hdr[6];
        uint32_t plen   = hdr[7];
        if (plen > cap || (size_t)R4S_SHM_HDR_BYTES + (size_t)plen > s->map_size) {
            return -1;
        }
        if ((int32_t)plen > r4_len(pix_out_h)) {
            (void)r4_realloc(pix_out_h, (int32_t)plen);
        }
        if (plen > 0) {
            r4s_copy_to_handle(pix_out_h, s->base + R4S_SHM_HDR_BYTES, (int32_t)plen);
        }
        uint32_t l2 = r4s_atomic_load_acq(&hdr[8]);
        uint32_t seq2 = r4s_atomic_load_acq(&hdr[2]);
        if (l1 == l2 && seq1 == seq2) {
            (void)r4_set32(meta_out_h, 0, (int32_t)seq1);
            (void)r4_set32(meta_out_h, 1, (int32_t)width);
            (void)r4_set32(meta_out_h, 2, (int32_t)height);
            (void)r4_set32(meta_out_h, 3, (int32_t)fmt);
            (void)r4_set32(meta_out_h, 4, (int32_t)stride);
            (void)r4_set32(meta_out_h, 5, (int32_t)plen);
            return (int32_t)plen;
        }
        r4s_cpu_yield();
    }
    return -1;
}

int32_t r4_shm_seq(int32_t shm_h) {
    R4ShmSlot *s = r4s_resolve_shm(shm_h);
    uint32_t *hdr = (uint32_t *)s->base;
    if (r4s_atomic_load_acq(&hdr[0]) != R4S_SHM_MAGIC) return -1;
    return (int32_t)r4s_atomic_load_acq(&hdr[2]);
}

int32_t r4_shm_close(int32_t shm_h) {
    R4ShmSlot *s = r4s_resolve_shm(shm_h);
    uint32_t idx = ((uint32_t)shm_h & R4S_SLOT_MASK) - R4S_SHM_BASE;
#if defined(_WIN32)
    if (s->base) (void)UnmapViewOfFile(s->base);
    if (s->mapping) (void)CloseHandle(s->mapping);
#else
    if (s->base && s->map_size > 0) (void)munmap(s->base, s->map_size);
#endif
    r4s_release_shm_slot(idx);
    return 0;
}

int32_t r4_shm_unlink(int32_t name_h) {
    char norm[256];
    if (r4s_normalize_shm_name(name_h, norm, sizeof(norm)) != 0) return -1;
#if defined(_WIN32)
    return 0;
#else
    return (shm_unlink(norm) == 0) ? 0 : -1;
#endif
}

/* ============================================================================
 * 2. Unified Process Pipes & Watchdog (r4_proc_*, r4_parent_alive)
 * ============================================================================
 */

#ifndef R4_SYNERGY_SHM_ONLY
static int r4s_split_sep(const char *src, int32_t len, char **out_ptrs, int max_items, char **out_buf) {
    char *copy = (char *)malloc((size_t)len + 1U);
    if (!copy) r4s_trap_fatal();
    memcpy(copy, src, (size_t)len);
    copy[len] = '\0';
    int count = 0;
    char *p = copy;
    while (count < max_items) {
        out_ptrs[count++] = p;
        char *sep = strchr(p, (char)R4S_PROC_SEP);
        if (!sep) break;
        *sep = '\0';
        p = sep + 1;
        if (count == max_items) {
            free(copy);
            return -1;
        }
    }
    if (count == max_items && strchr(out_ptrs[count - 1], (char)R4S_PROC_SEP) != NULL) {
        free(copy);
        return -1;
    }
    out_ptrs[count] = NULL;
    *out_buf = copy;
    return count;
}
#endif

#if defined(_WIN32)

#ifndef R4_SYNERGY_SHM_ONLY
static void r4s_win_append_quoted(char **buf, size_t *len, size_t *cap, const char *arg) {
    size_t alen = strlen(arg);
    size_t need = *len + alen * 2U + 4U;
    if (need > *cap) {
        size_t ncap = (*cap ? *cap * 2U : 256U);
        while (ncap < need) ncap *= 2U;
        char *nb = (char *)realloc(*buf, ncap);
        if (!nb) r4s_trap_fatal();
        *buf = nb;
        *cap = ncap;
    }
    if (*len > 0) (*buf)[(*len)++] = ' ';
    int quote = (alen == 0 || strchr(arg, ' ') != NULL || strchr(arg, '\t') != NULL || strchr(arg, '"') != NULL);
    if (!quote) {
        memcpy(*buf + *len, arg, alen);
        *len += alen;
        (*buf)[*len] = '\0';
        return;
    }
    (*buf)[(*len)++] = '"';
    size_t bs = 0;
    for (size_t i = 0; i < alen; i++) {
        if (arg[i] == '\\') {
            bs++;
        } else if (arg[i] == '"') {
            for (size_t j = 0; j < bs * 2U + 1U; j++) (*buf)[(*len)++] = '\\';
            (*buf)[(*len)++] = '"';
            bs = 0;
        } else {
            for (size_t j = 0; j < bs; j++) (*buf)[(*len)++] = '\\';
            (*buf)[(*len)++] = arg[i];
            bs = 0;
        }
    }
    for (size_t j = 0; j < bs * 2U; j++) (*buf)[(*len)++] = '\\';
    (*buf)[(*len)++] = '"';
    (*buf)[*len] = '\0';
}

static char *r4s_win_build_env_block(char **envp, int envc) {
    size_t total = 2U;
    for (int i = 0; i < envc; i++) total += strlen(envp[i]) + 1U;
    char *blk = (char *)malloc(total);
    if (!blk) r4s_trap_fatal();
    size_t pos = 0;
    for (int i = 0; i < envc; i++) {
        size_t n = strlen(envp[i]) + 1U;
        memcpy(blk + pos, envp[i], n);
        pos += n;
    }
    blk[pos++] = '\0';
    blk[pos] = '\0';
    return blk;
}

int32_t r4_proc_spawn(int32_t cmd_argv_sep_h, int32_t env_sep_h, int32_t flags) {
    int32_t cmd_len = 0;
    char *cmd_raw = r4s_dup_cstr_checked(cmd_argv_sep_h, 65536, &cmd_len);
    if (!cmd_raw || cmd_len == 0) {
        free(cmd_raw);
        return -1;
    }
    char *argv_ptrs[R4S_PROC_MAX_ARGS + 1];
    char *argv_buf = NULL;
    int argc = r4s_split_sep(cmd_raw, cmd_len, argv_ptrs, R4S_PROC_MAX_ARGS, &argv_buf);
    free(cmd_raw);
    if (argc <= 0 || argv_ptrs[0][0] == '\0') {
        free(argv_buf);
        return -1;
    }

    char *env_block = NULL;
    if (env_sep_h > 0 && r4_len(env_sep_h) > 0) {
        int32_t env_len = 0;
        char *env_raw = r4s_dup_cstr_checked(env_sep_h, 65536, &env_len);
        if (!env_raw) {
            free(argv_buf);
            return -1;
        }
        char *env_ptrs[R4S_PROC_MAX_ENV + 1];
        char *env_buf = NULL;
        int envc = r4s_split_sep(env_raw, env_len, env_ptrs, R4S_PROC_MAX_ENV, &env_buf);
        free(env_raw);
        if (envc < 0) {
            free(env_buf);
            free(argv_buf);
            return -1;
        }
        env_block = r4s_win_build_env_block(env_ptrs, envc);
        free(env_buf);
    }

    char *cmdline = NULL;
    size_t cl_len = 0, cl_cap = 0;
    for (int i = 0; i < argc; i++) {
        r4s_win_append_quoted(&cmdline, &cl_len, &cl_cap, argv_ptrs[i]);
    }
    free(argv_buf);

    SECURITY_ATTRIBUTES sa;
    sa.nLength = sizeof(sa);
    sa.lpSecurityDescriptor = NULL;
    sa.bInheritHandle = TRUE;

    HANDLE in_r = NULL, in_w = NULL, out_r = NULL, out_w = NULL, err_r = NULL, err_w = NULL;
    if (!CreatePipe(&in_r, &in_w, &sa, 0) ||
        !CreatePipe(&out_r, &out_w, &sa, 0) ||
        !CreatePipe(&err_r, &err_w, &sa, 0)) {
        if (in_r) CloseHandle(in_r);
        if (in_w) CloseHandle(in_w);
        if (out_r) CloseHandle(out_r);
        if (out_w) CloseHandle(out_w);
        if (err_r) CloseHandle(err_r);
        if (err_w) CloseHandle(err_w);
        free(env_block);
        free(cmdline);
        return -1;
    }
    (void)SetHandleInformation(in_w, HANDLE_FLAG_INHERIT, 0);
    (void)SetHandleInformation(out_r, HANDLE_FLAG_INHERIT, 0);
    (void)SetHandleInformation(err_r, HANDLE_FLAG_INHERIT, 0);

    STARTUPINFOA si;
    PROCESS_INFORMATION pi;
    memset(&si, 0, sizeof(si));
    memset(&pi, 0, sizeof(pi));
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdInput = in_r;
    si.hStdOutput = out_w;
    si.hStdError = err_w;

    DWORD cflags = (flags & R4S_PROC_FLAG_PGROUP) ? CREATE_NEW_PROCESS_GROUP : 0;
    BOOL ok = CreateProcessA(NULL, cmdline, NULL, NULL, TRUE, cflags, env_block, NULL, &si, &pi);
    free(env_block);
    free(cmdline);
    (void)CloseHandle(in_r);
    (void)CloseHandle(out_w);
    (void)CloseHandle(err_w);
    if (!ok) {
        (void)CloseHandle(in_w);
        (void)CloseHandle(out_r);
        (void)CloseHandle(err_r);
        return -1;
    }
    (void)CloseHandle(pi.hThread);
    int32_t h = r4s_alloc_proc_slot();
    R4ProcSlot *s = r4s_resolve_proc(h);
    s->h_proc = pi.hProcess;
    s->h_stdin = in_w;
    s->h_stdout = out_r;
    s->h_stderr = err_r;
    s->pid = pi.dwProcessId;
    s->is_pgroup = (flags & R4S_PROC_FLAG_PGROUP) ? 1U : 0U;
    return h;
}

int32_t r4_proc_write(int32_t proc_h, int32_t data_h) {
    R4ProcSlot *s = r4s_resolve_proc(proc_h);
    if (!s->h_stdin || s->h_stdin == INVALID_HANDLE_VALUE) return -1;
    int32_t len = r4_len(data_h);
    if (len == 0) return 0;
    uint8_t *tmp = (uint8_t *)malloc((size_t)len);
    if (!tmp) r4s_trap_fatal();
    r4s_copy_from_handle(tmp, data_h, len);
    DWORD off = 0;
    while (off < (DWORD)len) {
        DWORD chunk = (DWORD)len - off;
        DWORD wrote = 0;
        if (!WriteFile(s->h_stdin, tmp + off, chunk, &wrote, NULL)) {
            free(tmp);
            return off > 0 ? (int32_t)off : -1;
        }
        if (wrote == 0) break;
        off += wrote;
    }
    free(tmp);
    return (int32_t)off;
}

int32_t r4_proc_close_stdin(int32_t proc_h) {
    R4ProcSlot *s = r4s_resolve_proc(proc_h);
    if (s->h_stdin && s->h_stdin != INVALID_HANDLE_VALUE) {
        (void)CloseHandle(s->h_stdin);
        s->h_stdin = INVALID_HANDLE_VALUE;
    }
    return 0;
}

static int32_t r4s_win_read_pipe(HANDLE *hp, int32_t max_bytes, int32_t timeout_ms) {
    if (max_bytes < 0) r4s_trap_safety();
    if (max_bytes == 0) return r4_alloc(0);
    if (max_bytes > R4S_PROC_MAX_READ) max_bytes = R4S_PROC_MAX_READ;
    if (!*hp || *hp == INVALID_HANDLE_VALUE) return -1;

    uint64_t deadline = r4s_now_mono_ms_u64() + (uint64_t)(timeout_ms > 0 ? timeout_ms : 0);
    for (;;) {
        DWORD avail = 0;
        if (!PeekNamedPipe(*hp, NULL, 0, NULL, &avail, NULL)) {
            (void)CloseHandle(*hp);
            *hp = INVALID_HANDLE_VALUE;
            return -1;
        }
        if (avail > 0) {
            DWORD want = (avail < (DWORD)max_bytes) ? avail : (DWORD)max_bytes;
            uint8_t *tmp = (uint8_t *)malloc((size_t)want);
            if (!tmp) r4s_trap_fatal();
            DWORD got = 0;
            if (!ReadFile(*hp, tmp, want, &got, NULL)) {
                free(tmp);
                (void)CloseHandle(*hp);
                *hp = INVALID_HANDLE_VALUE;
                return -1;
            }
            if (got == 0) {
                free(tmp);
                (void)CloseHandle(*hp);
                *hp = INVALID_HANDLE_VALUE;
                return -1;
            }
            int32_t out = r4_alloc((int32_t)got);
            r4s_copy_to_handle(out, tmp, (int32_t)got);
            free(tmp);
            return out;
        }
        if (timeout_ms <= 0 || r4s_now_mono_ms_u64() >= deadline) {
            return r4_alloc(0);
        }
        r4s_sleep_brief_ms(2);
    }
}

int32_t r4_proc_read_stdout(int32_t proc_h, int32_t max_bytes, int32_t timeout_ms) {
    R4ProcSlot *s = r4s_resolve_proc(proc_h);
    return r4s_win_read_pipe(&s->h_stdout, max_bytes, timeout_ms);
}

int32_t r4_proc_read_stderr(int32_t proc_h, int32_t max_bytes, int32_t timeout_ms) {
    R4ProcSlot *s = r4s_resolve_proc(proc_h);
    return r4s_win_read_pipe(&s->h_stderr, max_bytes, timeout_ms);
}

int32_t r4_proc_pid(int32_t proc_h) {
    R4ProcSlot *s = r4s_resolve_proc(proc_h);
    return (int32_t)s->pid;
}

int32_t r4_proc_alive(int32_t proc_h) {
    R4ProcSlot *s = r4s_resolve_proc(proc_h);
    if (s->exited) return 0;
    DWORD wr = WaitForSingleObject(s->h_proc, 0);
    if (wr == WAIT_TIMEOUT) return 1;
    DWORD code = 0;
    if (GetExitCodeProcess(s->h_proc, &code)) s->exit_code = (int32_t)code;
    s->exited = 1U;
    return 0;
}

int32_t r4_proc_kill(int32_t proc_h) {
    R4ProcSlot *s = r4s_resolve_proc(proc_h);
    if (!s->exited && s->h_proc) {
        (void)TerminateProcess(s->h_proc, 137U);
    }
    return 0;
}

int32_t r4_proc_wait(int32_t proc_h, int32_t timeout_ms) {
    R4ProcSlot *s = r4s_resolve_proc(proc_h);
    if (s->exited) return s->exit_code;
    DWORD wait_ms = (timeout_ms < 0) ? INFINITE : (DWORD)timeout_ms;
    DWORD wr = WaitForSingleObject(s->h_proc, wait_ms);
    if (wr == WAIT_TIMEOUT) return -1;
    if (wr != WAIT_OBJECT_0) return -1;
    DWORD code = 0;
    if (GetExitCodeProcess(s->h_proc, &code)) s->exit_code = (int32_t)code;
    else s->exit_code = -1;
    s->exited = 1U;
    return s->exit_code;
}

int32_t r4_proc_close(int32_t proc_h) {
    R4ProcSlot *s = r4s_resolve_proc(proc_h);
    uint32_t idx = ((uint32_t)proc_h & R4S_SLOT_MASK) - R4S_PROC_BASE;
    if (s->h_stdin && s->h_stdin != INVALID_HANDLE_VALUE) (void)CloseHandle(s->h_stdin);
    if (s->h_stdout && s->h_stdout != INVALID_HANDLE_VALUE) (void)CloseHandle(s->h_stdout);
    if (s->h_stderr && s->h_stderr != INVALID_HANDLE_VALUE) (void)CloseHandle(s->h_stderr);
    if (s->h_proc) (void)CloseHandle(s->h_proc);
    r4s_release_proc_slot(idx);
    return 0;
}
#endif /* !R4_SYNERGY_SHM_ONLY */

int32_t r4_parent_alive(int32_t pid) {
    if (pid <= 0) return 0;
    HANDLE hp = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, (DWORD)pid);
    if (!hp) return 0;
    DWORD code = 0;
    BOOL ok = GetExitCodeProcess(hp, &code);
    (void)CloseHandle(hp);
    return (ok && code == STILL_ACTIVE) ? 1 : 0;
}

#else /* POSIX */

static int r4s_set_cloexec(int fd) {
    int fl = fcntl(fd, F_GETFD);
    if (fl < 0) return -1;
    return fcntl(fd, F_SETFD, fl | FD_CLOEXEC);
}

#ifndef R4_SYNERGY_SHM_ONLY
static void r4s_ignore_sigpipe_once(void) {
    static int done = 0;
    if (done) return;
    done = 1;
    struct sigaction old_sa;
    if (sigaction(SIGPIPE, NULL, &old_sa) == 0 && old_sa.sa_handler == SIG_DFL) {
        struct sigaction new_sa;
        memset(&new_sa, 0, sizeof(new_sa));
        new_sa.sa_handler = SIG_IGN;
        (void)sigaction(SIGPIPE, &new_sa, NULL);
    }
}

static int r4s_set_nonblock(int fd) {
    int fl = fcntl(fd, F_GETFL);
    if (fl < 0) return -1;
    return fcntl(fd, F_SETFL, fl | O_NONBLOCK);
}

static const char *r4s_find_env_path(char **envp, int envc) {
    if (envp) {
        for (int i = 0; i < envc; i++) {
            if (strncmp(envp[i], "PATH=", 5U) == 0) return envp[i] + 5;
        }
    }
    const char *p = getenv("PATH");
    return p ? p : "/usr/bin:/bin";
}

static void r4s_child_exec_with_env(char *const argv[], char *const envp[], int envc) {
    if (strchr(argv[0], '/') != NULL) {
        (void)execve(argv[0], argv, envp);
        return;
    }
    const char *path_env = r4s_find_env_path((char **)envp, envc);
    size_t cmd_len = strlen(argv[0]);
    const char *cur = path_env;
    char candidate[PATH_MAX];
    for (;;) {
        const char *colon = strchr(cur, ':');
        size_t dir_len = colon ? (size_t)(colon - cur) : strlen(cur);
        if (dir_len == 0) {
            if (cmd_len + 3U <= sizeof(candidate)) {
                candidate[0] = '.';
                candidate[1] = '/';
                memcpy(candidate + 2, argv[0], cmd_len + 1U);
                (void)execve(candidate, argv, envp);
                if (errno != ENOENT && errno != EACCES && errno != ENOTDIR) return;
            }
        } else if (dir_len + 1U + cmd_len + 1U <= sizeof(candidate)) {
            memcpy(candidate, cur, dir_len);
            candidate[dir_len] = '/';
            memcpy(candidate + dir_len + 1U, argv[0], cmd_len + 1U);
            (void)execve(candidate, argv, envp);
            if (errno != ENOENT && errno != EACCES && errno != ENOTDIR) return;
        }
        if (!colon) break;
        cur = colon + 1;
    }
}

static int32_t r4s_decode_wait_status(int st) {
    if (WIFEXITED(st)) return (int32_t)WEXITSTATUS(st);
    if (WIFSIGNALED(st)) return 128 + (int32_t)WTERMSIG(st);
    return -1;
}

int32_t r4_proc_spawn(int32_t cmd_argv_sep_h, int32_t env_sep_h, int32_t flags) {
    int32_t cmd_len = 0;
    char *cmd_raw = r4s_dup_cstr_checked(cmd_argv_sep_h, 65536, &cmd_len);
    if (!cmd_raw || cmd_len == 0) {
        free(cmd_raw);
        return -1;
    }
    char *argv_ptrs[R4S_PROC_MAX_ARGS + 1];
    char *argv_buf = NULL;
    int argc = r4s_split_sep(cmd_raw, cmd_len, argv_ptrs, R4S_PROC_MAX_ARGS, &argv_buf);
    free(cmd_raw);
    if (argc <= 0 || argv_ptrs[0][0] == '\0') {
        free(argv_buf);
        return -1;
    }

    int use_custom_env = 0;
    int envc = 0;
    char *env_ptrs[R4S_PROC_MAX_ENV + 1];
    char *env_buf = NULL;
    if (env_sep_h > 0 && r4_len(env_sep_h) > 0) {
        int32_t env_len = 0;
        char *env_raw = r4s_dup_cstr_checked(env_sep_h, 65536, &env_len);
        if (!env_raw) {
            free(argv_buf);
            return -1;
        }
        envc = r4s_split_sep(env_raw, env_len, env_ptrs, R4S_PROC_MAX_ENV, &env_buf);
        free(env_raw);
        if (envc < 0) {
            free(env_buf);
            free(argv_buf);
            return -1;
        }
        use_custom_env = 1;
    }

    int in_p[2] = { -1, -1 };
    int out_p[2] = { -1, -1 };
    int err_p[2] = { -1, -1 };
    int exec_p[2] = { -1, -1 };
    if (pipe(in_p) != 0 || pipe(out_p) != 0 || pipe(err_p) != 0 || pipe(exec_p) != 0) {
        int fds[8] = { in_p[0], in_p[1], out_p[0], out_p[1], err_p[0], err_p[1], exec_p[0], exec_p[1] };
        for (int i = 0; i < 8; i++) {
            if (fds[i] >= 0) (void)close(fds[i]);
        }
        free(env_buf);
        free(argv_buf);
        return -1;
    }
    (void)r4s_set_cloexec(exec_p[0]);
    (void)r4s_set_cloexec(exec_p[1]);
    (void)r4s_set_cloexec(in_p[1]);
    (void)r4s_set_cloexec(out_p[0]);
    (void)r4s_set_cloexec(err_p[0]);

    pid_t pid = fork();
    if (pid < 0) {
        (void)close(in_p[0]); (void)close(in_p[1]);
        (void)close(out_p[0]); (void)close(out_p[1]);
        (void)close(err_p[0]); (void)close(err_p[1]);
        (void)close(exec_p[0]); (void)close(exec_p[1]);
        free(env_buf);
        free(argv_buf);
        return -1;
    }
    if (pid == 0) {
        if (flags & R4S_PROC_FLAG_PGROUP) {
            (void)setpgid(0, 0);
        }
        (void)dup2(in_p[0], STDIN_FILENO);
        (void)dup2(out_p[1], STDOUT_FILENO);
        (void)dup2(err_p[1], STDERR_FILENO);
        (void)close(in_p[0]); (void)close(in_p[1]);
        (void)close(out_p[0]); (void)close(out_p[1]);
        (void)close(err_p[0]); (void)close(err_p[1]);
        (void)close(exec_p[0]);

        if (use_custom_env) {
            r4s_child_exec_with_env(argv_ptrs, env_ptrs, envc);
        } else {
            (void)execvp(argv_ptrs[0], argv_ptrs);
        }
        int err = errno ? errno : ENOENT;
        ssize_t wr = write(exec_p[1], &err, sizeof(err));
        (void)wr;
        (void)close(exec_p[1]);
        _exit(127);
    }

    /* Parent */
    (void)close(in_p[0]);
    (void)close(out_p[1]);
    (void)close(err_p[1]);
    (void)close(exec_p[1]);
    free(env_buf);
    free(argv_buf);

    int exec_err = 0;
    ssize_t rn = 0;
    do {
        rn = read(exec_p[0], &exec_err, sizeof(exec_err));
    } while (rn < 0 && errno == EINTR);
    (void)close(exec_p[0]);
    if (rn > 0) {
        int st = 0;
        while (waitpid(pid, &st, 0) < 0 && errno == EINTR) {}
        (void)close(in_p[1]);
        (void)close(out_p[0]);
        (void)close(err_p[0]);
        return -1;
    }

    (void)r4s_set_nonblock(in_p[1]);
    (void)r4s_set_nonblock(out_p[0]);
    (void)r4s_set_nonblock(err_p[0]);

    int32_t h = r4s_alloc_proc_slot();
    R4ProcSlot *s = r4s_resolve_proc(h);
    s->pid = pid;
    s->fd_stdin = in_p[1];
    s->fd_stdout = out_p[0];
    s->fd_stderr = err_p[0];
    s->is_pgroup = (flags & R4S_PROC_FLAG_PGROUP) ? 1U : 0U;
    return h;
}

int32_t r4_proc_write(int32_t proc_h, int32_t data_h) {
    R4ProcSlot *s = r4s_resolve_proc(proc_h);
    if (s->fd_stdin < 0) return -1;
    int32_t len = r4_len(data_h);
    if (len == 0) return 0;
    r4s_ignore_sigpipe_once();

    uint8_t *tmp = (uint8_t *)malloc((size_t)len);
    if (!tmp) r4s_trap_fatal();
    r4s_copy_from_handle(tmp, data_h, len);

    size_t off = 0;
    uint64_t deadline = r4s_now_mono_ms_u64() + 1000ULL;
    while (off < (size_t)len) {
        ssize_t n = write(s->fd_stdin, tmp + off, (size_t)len - off);
        if (n > 0) {
            off += (size_t)n;
            continue;
        }
        if (n < 0 && errno == EINTR) continue;
        if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
            uint64_t now = r4s_now_mono_ms_u64();
            if (now >= deadline) break;
            struct pollfd pfd;
            pfd.fd = s->fd_stdin;
            pfd.events = POLLOUT;
            pfd.revents = 0;
            int rem = (int)(deadline - now);
            int pr = poll(&pfd, 1, rem > 0 ? rem : 0);
            if (pr <= 0) break;
            continue;
        }
        free(tmp);
        return off > 0 ? (int32_t)off : -1;
    }
    free(tmp);
    return (int32_t)off;
}

int32_t r4_proc_close_stdin(int32_t proc_h) {
    R4ProcSlot *s = r4s_resolve_proc(proc_h);
    if (s->fd_stdin >= 0) {
        (void)close(s->fd_stdin);
        s->fd_stdin = -1;
    }
    return 0;
}

static int32_t r4s_posix_read_pipe(int *fdp, int32_t max_bytes, int32_t timeout_ms) {
    if (max_bytes < 0) r4s_trap_safety();
    if (max_bytes == 0) return r4_alloc(0);
    if (max_bytes > R4S_PROC_MAX_READ) max_bytes = R4S_PROC_MAX_READ;
    if (*fdp < 0) return -1;

    uint64_t deadline = r4s_now_mono_ms_u64() + (uint64_t)(timeout_ms > 0 ? timeout_ms : 0);
    for (;;) {
        int wait_ms = 0;
        if (timeout_ms > 0) {
            uint64_t now = r4s_now_mono_ms_u64();
            if (now >= deadline) wait_ms = 0;
            else {
                uint64_t rem = deadline - now;
                wait_ms = rem > (uint64_t)INT_MAX ? INT_MAX : (int)rem;
            }
        }
        struct pollfd pfd;
        pfd.fd = *fdp;
        pfd.events = POLLIN;
        pfd.revents = 0;
        int pr = poll(&pfd, 1, wait_ms);
        if (pr < 0) {
            if (errno == EINTR) continue;
            (void)close(*fdp);
            *fdp = -1;
            return -1;
        }
        if (pr == 0) {
            return r4_alloc(0);
        }
        size_t cap = (size_t)(max_bytes < 4096 ? max_bytes : 4096);
        uint8_t *buf = (uint8_t *)malloc(cap);
        if (!buf) r4s_trap_fatal();
        size_t total = 0;
        int saw_eof = 0;
        int saw_err = 0;
        while (total < (size_t)max_bytes) {
            if (total == cap) {
                size_t ncap = cap * 2U;
                if (ncap > (size_t)max_bytes) ncap = (size_t)max_bytes;
                uint8_t *nb = (uint8_t *)realloc(buf, ncap);
                if (!nb) {
                    free(buf);
                    r4s_trap_fatal();
                }
                buf = nb;
                cap = ncap;
            }
            ssize_t n = read(*fdp, buf + total, cap - total);
            if (n > 0) {
                total += (size_t)n;
                continue;
            }
            if (n == 0) {
                saw_eof = 1;
                break;
            }
            if (errno == EINTR) continue;
            if (errno == EAGAIN || errno == EWOULDBLOCK) break;
            saw_err = 1;
            break;
        }
        if (total > 0) {
            int32_t out = r4_alloc((int32_t)total);
            r4s_copy_to_handle(out, buf, (int32_t)total);
            free(buf);
            if (saw_eof || saw_err) {
                (void)close(*fdp);
                *fdp = -1;
            }
            return out;
        }
        free(buf);
        if (saw_eof || saw_err) {
            (void)close(*fdp);
            *fdp = -1;
            return -1;
        }
        return r4_alloc(0);
    }
}

int32_t r4_proc_read_stdout(int32_t proc_h, int32_t max_bytes, int32_t timeout_ms) {
    R4ProcSlot *s = r4s_resolve_proc(proc_h);
    return r4s_posix_read_pipe(&s->fd_stdout, max_bytes, timeout_ms);
}

int32_t r4_proc_read_stderr(int32_t proc_h, int32_t max_bytes, int32_t timeout_ms) {
    R4ProcSlot *s = r4s_resolve_proc(proc_h);
    return r4s_posix_read_pipe(&s->fd_stderr, max_bytes, timeout_ms);
}

int32_t r4_proc_pid(int32_t proc_h) {
    R4ProcSlot *s = r4s_resolve_proc(proc_h);
    return (int32_t)s->pid;
}

int32_t r4_proc_alive(int32_t proc_h) {
    R4ProcSlot *s = r4s_resolve_proc(proc_h);
    if (s->exited) return 0;
    int st = 0;
    pid_t wr = waitpid(s->pid, &st, WNOHANG);
    if (wr == 0) return 1;
    if (wr == s->pid) {
        s->exit_code = r4s_decode_wait_status(st);
        s->exited = 1U;
        return 0;
    }
    if (errno == ECHILD) {
        s->exited = 1U;
    }
    return 0;
}

int32_t r4_proc_kill(int32_t proc_h) {
    R4ProcSlot *s = r4s_resolve_proc(proc_h);
    if (!s->exited && s->pid > 0) {
        if (s->is_pgroup) {
            if (kill(-s->pid, SIGKILL) != 0) (void)kill(s->pid, SIGKILL);
        } else {
            (void)kill(s->pid, SIGKILL);
        }
    }
    return 0;
}

int32_t r4_proc_wait(int32_t proc_h, int32_t timeout_ms) {
    R4ProcSlot *s = r4s_resolve_proc(proc_h);
    if (s->exited) return s->exit_code;
    int st = 0;
    if (timeout_ms < 0) {
        pid_t wr;
        do {
            wr = waitpid(s->pid, &st, 0);
        } while (wr < 0 && errno == EINTR);
        if (wr == s->pid) {
            s->exit_code = r4s_decode_wait_status(st);
            s->exited = 1U;
            return s->exit_code;
        }
        return -1;
    }
    uint64_t deadline = r4s_now_mono_ms_u64() + (uint64_t)timeout_ms;
    for (;;) {
        pid_t wr = waitpid(s->pid, &st, WNOHANG);
        if (wr == s->pid) {
            s->exit_code = r4s_decode_wait_status(st);
            s->exited = 1U;
            return s->exit_code;
        }
        if (wr < 0) {
            if (errno == EINTR) continue;
            s->exited = 1U;
            return -1;
        }
        if (timeout_ms == 0 || r4s_now_mono_ms_u64() >= deadline) {
            return -1;
        }
        r4s_sleep_brief_ms(2);
    }
}

int32_t r4_proc_close(int32_t proc_h) {
    R4ProcSlot *s = r4s_resolve_proc(proc_h);
    uint32_t idx = ((uint32_t)proc_h & R4S_SLOT_MASK) - R4S_PROC_BASE;
    if (s->fd_stdin >= 0) (void)close(s->fd_stdin);
    if (s->fd_stdout >= 0) (void)close(s->fd_stdout);
    if (s->fd_stderr >= 0) (void)close(s->fd_stderr);
    if (!s->exited && s->pid > 0) {
        int st = 0;
        (void)waitpid(s->pid, &st, WNOHANG);
    }
    r4s_release_proc_slot(idx);
    return 0;
}
#endif /* !R4_SYNERGY_SHM_ONLY */

int32_t r4_parent_alive(int32_t pid) {
    if (pid <= 0) return 0;
#if defined(__linux__)
    char path[64];
    int n = snprintf(path, sizeof(path), "/proc/%d/stat", (int)pid);
    if (n > 0 && (size_t)n < sizeof(path)) {
        int fd = open(path, O_RDONLY | O_CLOEXEC);
        if (fd >= 0) {
            char buf[512];
            ssize_t rn = read(fd, buf, sizeof(buf) - 1U);
            (void)close(fd);
            if (rn > 0) {
                buf[rn] = '\0';
                char *rp = strrchr(buf, ')');
                if (rp && rp[1] == ' ' && rp[2] != '\0') {
                    char st = rp[2];
                    if (st == 'Z' || st == 'X' || st == 'x') return 0;
                    return 1;
                }
            }
        } else if (errno == ENOENT) {
            return 0;
        }
    }
#endif
    if (kill((pid_t)pid, 0) == 0 || errno == EPERM) return 1;
    return 0;
}

#endif /* _WIN32 / POSIX */

/* ============================================================================
 * 3. Exclusive Directory Lock & Fsync'd Atomic Write (r4_dir_*, r4_atomic_*)
 * ============================================================================
 */

static char *r4s_join_lock_path(int32_t dir_h) {
    int32_t dlen = 0;
    char *dir = r4s_dup_cstr_checked(dir_h, 4096, &dlen);
    if (!dir || dlen == 0) {
        free(dir);
        return NULL;
    }
    while (dlen > 1 && (dir[dlen - 1] == '/' || dir[dlen - 1] == '\\')) {
        dir[--dlen] = '\0';
    }
    const char *leaf = ".runelle.lock";
    size_t out_cap = (size_t)dlen + strlen(leaf) + 2U;
    char *out = (char *)malloc(out_cap);
    if (!out) {
        free(dir);
        r4s_trap_fatal();
    }
    if (dlen == 1 && (dir[0] == '/' || dir[0] == '\\')) {
        (void)snprintf(out, out_cap, "%s%s", dir, leaf);
    } else {
        (void)snprintf(out, out_cap, "%s/%s", dir, leaf);
    }
    free(dir);
    return out;
}

int32_t r4_dir_lock(int32_t dir_h) {
    char *lock_path = r4s_join_lock_path(dir_h);
    if (!lock_path) return -1;

#if defined(_WIN32)
    HANDLE hf = CreateFileA(
        lock_path,
        GENERIC_READ | GENERIC_WRITE,
        FILE_SHARE_READ | FILE_SHARE_WRITE,
        NULL,
        OPEN_ALWAYS,
        FILE_ATTRIBUTE_NORMAL,
        NULL
    );
    free(lock_path);
    if (hf == INVALID_HANDLE_VALUE) return -1;
    OVERLAPPED ov;
    memset(&ov, 0, sizeof(ov));
    if (!LockFileEx(hf, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &ov)) {
        (void)CloseHandle(hf);
        return -1;
    }
    int32_t h = r4s_alloc_lock_slot();
    R4LockSlot *s = r4s_resolve_lock(h);
    s->h_file = hf;
    return h;
#else
    int fd = open(lock_path, O_CREAT | O_RDWR | O_CLOEXEC, 0600);
    free(lock_path);
    if (fd < 0) return -1;
    if (flock(fd, LOCK_EX | LOCK_NB) != 0) {
        (void)close(fd);
        return -1;
    }
    int32_t h = r4s_alloc_lock_slot();
    R4LockSlot *s = r4s_resolve_lock(h);
    s->fd = fd;
    return h;
#endif
}

int32_t r4_dir_unlock(int32_t lock_h) {
    R4LockSlot *s = r4s_resolve_lock(lock_h);
    uint32_t idx = ((uint32_t)lock_h & R4S_SLOT_MASK) - R4S_LOCK_BASE;
#if defined(_WIN32)
    if (s->h_file != INVALID_HANDLE_VALUE) {
        OVERLAPPED ov;
        memset(&ov, 0, sizeof(ov));
        (void)UnlockFileEx(s->h_file, 0, 1, 0, &ov);
        (void)CloseHandle(s->h_file);
    }
#else
    if (s->fd >= 0) {
        (void)flock(s->fd, LOCK_UN);
        (void)close(s->fd);
    }
#endif
    r4s_release_lock_slot(idx);
    return 0;
}

int32_t r4_atomic_write_sync(int32_t path_h, int32_t data_h) {
    int32_t plen = 0;
    char *target = r4s_dup_cstr_checked(path_h, 4096, &plen);
    if (!target || plen == 0 || target[plen - 1] == '/' || target[plen - 1] == '\\') {
        free(target);
        return -1;
    }
    int32_t dlen = r4_len(data_h);
    uint8_t *data = NULL;
    if (dlen > 0) {
        data = (uint8_t *)malloc((size_t)dlen);
        if (!data) {
            free(target);
            r4s_trap_fatal();
        }
        r4s_copy_from_handle(data, data_h, dlen);
    }

    const char *slash = strrchr(target, '/');
#if defined(_WIN32)
    const char *bslash = strrchr(target, '\\');
    if (bslash && (!slash || bslash > slash)) slash = bslash;
#endif
    char *dir = NULL;
    if (!slash) {
        dir = (char *)malloc(2U);
        if (!dir) {
            free(data);
            free(target);
            r4s_trap_fatal();
        }
        dir[0] = '.';
        dir[1] = '\0';
    } else if (slash == target) {
        dir = (char *)malloc(2U);
        if (!dir) {
            free(data);
            free(target);
            r4s_trap_fatal();
        }
        dir[0] = slash[0];
        dir[1] = '\0';
    } else {
        size_t dl = (size_t)(slash - target);
        dir = (char *)malloc(dl + 1U);
        if (!dir) {
            free(data);
            free(target);
            r4s_trap_fatal();
        }
        memcpy(dir, target, dl);
        dir[dl] = '\0';
    }

#if defined(_WIN32)
    static LONG g_tmp_seq = 0;
    LONG seq = InterlockedIncrement(&g_tmp_seq);
    size_t tcap = strlen(dir) + 64U;
    char *tmp_path = (char *)malloc(tcap);
    if (!tmp_path) {
        free(dir);
        free(data);
        free(target);
        r4s_trap_fatal();
    }
    (void)snprintf(tmp_path, tcap, "%s\\.r4tmp.%lu.%ld", dir, (unsigned long)GetCurrentProcessId(), (long)seq);
    HANDLE hf = CreateFileA(tmp_path, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (hf == INVALID_HANDLE_VALUE) {
        free(tmp_path);
        free(dir);
        free(data);
        free(target);
        return -1;
    }
    DWORD off = 0;
    int ok = 1;
    while (off < (DWORD)dlen) {
        DWORD wrote = 0;
        if (!WriteFile(hf, data + off, (DWORD)dlen - off, &wrote, NULL) || wrote == 0) {
            ok = 0;
            break;
        }
        off += wrote;
    }
    if (ok && !FlushFileBuffers(hf)) ok = 0;
    (void)CloseHandle(hf);
    if (ok && !MoveFileExA(tmp_path, target, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
        ok = 0;
    }
    if (!ok) (void)DeleteFileA(tmp_path);
    free(tmp_path);
    free(dir);
    free(data);
    free(target);
    return ok ? 0 : -1;
#else
    size_t dir_len = strlen(dir);
    size_t tcap = dir_len + 32U;
    char *tmp_path = (char *)malloc(tcap);
    if (!tmp_path) {
        free(dir);
        free(data);
        free(target);
        r4s_trap_fatal();
    }
    if (dir_len == 1U && dir[0] == '/') {
        (void)snprintf(tmp_path, tcap, "/.r4tmp.XXXXXX");
    } else {
        (void)snprintf(tmp_path, tcap, "%s/.r4tmp.XXXXXX", dir);
    }

    int fd = mkstemp(tmp_path);
    if (fd < 0) {
        free(tmp_path);
        free(dir);
        free(data);
        free(target);
        return -1;
    }
    (void)r4s_set_cloexec(fd);

    size_t off = 0;
    int ok = 1;
    while (off < (size_t)dlen) {
        ssize_t n = write(fd, data + off, (size_t)dlen - off);
        if (n < 0) {
            if (errno == EINTR) continue;
            ok = 0;
            break;
        }
        off += (size_t)n;
    }
    if (ok && fsync(fd) != 0) ok = 0;
    if (close(fd) != 0) ok = 0;
    if (ok && rename(tmp_path, target) != 0) ok = 0;
    if (!ok) {
        (void)unlink(tmp_path);
        free(tmp_path);
        free(dir);
        free(data);
        free(target);
        return -1;
    }
    int dfd = open(dir, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (dfd >= 0) {
        if (fsync(dfd) != 0 && errno != EINVAL && errno != EROFS) {
            ok = 0;
        }
        (void)close(dfd);
    }
    free(tmp_path);
    free(dir);
    free(data);
    free(target);
    return ok ? 0 : -1;
#endif
}
