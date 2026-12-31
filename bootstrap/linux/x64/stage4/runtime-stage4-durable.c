#if defined(_WIN32)
#ifndef _CRT_SECURE_NO_WARNINGS
#define _CRT_SECURE_NO_WARNINGS
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <bcrypt.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#ifdef _MSC_VER
#pragma comment(lib, "bcrypt.lib")
#endif
#else
#if defined(__APPLE__)
#define _DARWIN_C_SOURCE
#else
#ifndef _DEFAULT_SOURCE
#define _DEFAULT_SOURCE
#endif
#define _POSIX_C_SOURCE 200809L
#endif
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <time.h>
#include <unistd.h>
#if defined(__linux__)
#include <sys/random.h>
#endif
#endif

/* ============================================================================
 * Runelle Stage-4 Durable Storage, CSPRNG, File Lock & Wall-Clock Runtime (C11)
 *
 * Pure C11 portable across:
 *   - Linux x64 / ARM64 (getrandom, fsync, flock, rename, clock_gettime;
 *                        links libc.so.6 only, zero extra libs)
 *   - macOS ARM64       (arc4random_buf, fsync, flock, rename, clock_gettime)
 *   - Windows x64 MSVC  (BCryptGenRandom + bcrypt.lib, FlushFileBuffers,
 *                        LockFileEx, MoveFileExA, GetSystemTimeAsFileTime;
 *                        clean under /std:c11 /W4 /WX)
 *
 * Interop with runtime-stage4(-portable).o strictly via public helpers:
 *   r4_len, r4_get8, r4_set8
 *
 * Disjoint generational flock handle partition (matching runtime-stage4.c,
 * strictly positive 31-bit signed int32_t; disjoint from eventloop 1..36864
 * and gui/audio 40961..41472):
 *   bits  0..16 (17 bits): slot in [46000 .. 46511] (max 512 live locks)
 *   bits 17..30 (14 bits): generation in [1 .. 16383]
 *   bit  31              : 0
 *
 * Deterministic trap codes:
 *   exit 2: invalid/0/negative/wrong-gen/wrong-kind handle, UAF,
 *           double-unlock, OOB or negative off/len, empty/NUL/oversized path.
 *   exit 3: CSPRNG failure (fail-closed), wall-clock failure, flock table
 *           exhaustion, or OOM.
 *
 * Exact 8 exported symbols:
 *   r4_rand_bytes, r4_fsync, r4_dir_sync, r4_flock_try, r4_flock_unlock,
 *   r4_rename_atomic, r4_time_unix_ms_lo, r4_time_unix_ms_hi
 * ============================================================================
 */

extern int32_t r4_len(int32_t h);
extern int32_t r4_get8(int32_t h, int32_t idx);
extern int32_t r4_set8(int32_t h, int32_t idx, int32_t v);

#if defined(_MSC_VER)
#define R4D_NORETURN __declspec(noreturn)
#else
#define R4D_NORETURN _Noreturn
#endif

static R4D_NORETURN void r4d_trap_safety(void) {
    _exit(2);
}

static R4D_NORETURN void r4d_trap_fatal(void) {
    _exit(3);
}

enum {
    R4D_SLOT_BITS       = 17U,
    R4D_SLOT_MASK       = (1U << 17) - 1U,
    R4D_GEN_MAX         = 16383U,
    R4D_FLOCK_SLOT_BASE = 46000U,
    R4D_FLOCK_MAX_COUNT = 512U,
    R4D_MAX_PATH_BYTES  = 65535U,
    R4D_RAND_STACK_CAP  = 256U
};

static char *r4d_path_to_cstr(int32_t path_h) {
    if (path_h <= 0) r4d_trap_safety();
    int32_t len = r4_len(path_h);
    if (len <= 0 || (uint32_t)len > R4D_MAX_PATH_BYTES) {
        r4d_trap_safety();
    }
    size_t n = (size_t)len;
    char *buf = (char *)malloc(n + 1U);
    if (!buf) r4d_trap_fatal();
    for (int32_t i = 0; i < len; i++) {
        uint8_t b = (uint8_t)(r4_get8(path_h, i) & 0xff);
        if (b == 0U) {
            free(buf);
            r4d_trap_safety();
        }
        buf[i] = (char)b;
    }
    buf[n] = '\0';
    return buf;
}

static void r4d_wipe_bytes(uint8_t *buf, size_t n) {
    volatile uint8_t *vp = buf;
    for (size_t i = 0; i < n; i++) {
        vp[i] = 0U;
    }
}

/* ============================================================================
 * 1. Disjoint Flock Handle Table (slots 46000..46511, 14-bit generation)
 * ============================================================================
 */

#if defined(_WIN32)
typedef HANDLE r4d_lock_fd_t;
#define R4D_INVALID_LOCK_FD INVALID_HANDLE_VALUE
#else
typedef int r4d_lock_fd_t;
#define R4D_INVALID_LOCK_FD (-1)
#endif

typedef struct {
    r4d_lock_fd_t fd;
    uint16_t      gen;
    uint8_t       alive;
} R4DFlockSlot;

static R4DFlockSlot g_r4d_flocks[R4D_FLOCK_MAX_COUNT];
static uint32_t     g_r4d_flock_next = 0U;
static uint32_t     g_r4d_flock_free[R4D_FLOCK_MAX_COUNT];
static uint32_t     g_r4d_flock_free_head = 0U;
static uint32_t     g_r4d_flock_free_tail = 0U;
static uint32_t     g_r4d_flock_free_count = 0U;

static int32_t r4d_pack_handle(uint32_t idx, uint16_t gen) {
    uint32_t slot = R4D_FLOCK_SLOT_BASE + idx;
    uint32_t packed = (((uint32_t)gen) << R4D_SLOT_BITS) | slot;
    return (int32_t)packed;
}

static uint32_t r4d_flock_alloc_idx(void) {
    if (g_r4d_flock_free_count > 0U) {
        uint32_t idx = g_r4d_flock_free[g_r4d_flock_free_head];
        g_r4d_flock_free_head = (g_r4d_flock_free_head + 1U) % R4D_FLOCK_MAX_COUNT;
        g_r4d_flock_free_count--;
        return idx;
    }
    if (g_r4d_flock_next >= R4D_FLOCK_MAX_COUNT) {
        r4d_trap_fatal();
    }
    return g_r4d_flock_next++;
}

static uint32_t r4d_flock_resolve_idx(int32_t lock_h) {
    if (lock_h <= 0) r4d_trap_safety();
    uint32_t uh = (uint32_t)lock_h;
    uint32_t slot = uh & R4D_SLOT_MASK;
    uint32_t gen = uh >> R4D_SLOT_BITS;
    if (slot < R4D_FLOCK_SLOT_BASE || slot >= R4D_FLOCK_SLOT_BASE + R4D_FLOCK_MAX_COUNT) {
        r4d_trap_safety();
    }
    if (gen == 0U || gen > R4D_GEN_MAX) {
        r4d_trap_safety();
    }
    uint32_t idx = slot - R4D_FLOCK_SLOT_BASE;
    if (idx >= g_r4d_flock_next) {
        r4d_trap_safety();
    }
    R4DFlockSlot *sl = &g_r4d_flocks[idx];
    if (!sl->alive || (uint32_t)sl->gen != gen) {
        r4d_trap_safety();
    }
    return idx;
}

static void r4d_flock_release_slot(uint32_t idx) {
    R4DFlockSlot *sl = &g_r4d_flocks[idx];
    sl->alive = 0U;
    sl->fd = R4D_INVALID_LOCK_FD;
    uint32_t next_gen = (uint32_t)sl->gen + 1U;
    if (next_gen > R4D_GEN_MAX) next_gen = 1U;
    sl->gen = (uint16_t)next_gen;
    g_r4d_flock_free[g_r4d_flock_free_tail] = idx;
    g_r4d_flock_free_tail = (g_r4d_flock_free_tail + 1U) % R4D_FLOCK_MAX_COUNT;
    g_r4d_flock_free_count++;
}

static int32_t r4d_flock_register(r4d_lock_fd_t fd) {
    uint32_t idx = r4d_flock_alloc_idx();
    R4DFlockSlot *sl = &g_r4d_flocks[idx];
    if (sl->gen == 0U || sl->gen > R4D_GEN_MAX) {
        sl->gen = 1U;
    }
    sl->fd = fd;
    sl->alive = 1U;
    return r4d_pack_handle(idx, sl->gen);
}

/* ============================================================================
 * 2. Platform Primitives (CSPRNG, fsync, dir_sync, flock, rename, unix_ms)
 * ============================================================================
 */

#if defined(_WIN32)

static void r4d_os_rand_fill(uint8_t *buf, size_t n) {
    size_t pos = 0U;
    while (pos < n) {
        size_t rem = n - pos;
        ULONG chunk = (rem > 16777216U) ? 16777216UL : (ULONG)rem;
        NTSTATUS st = BCryptGenRandom(NULL, (PUCHAR)(buf + pos), chunk, BCRYPT_USE_SYSTEM_PREFERRED_RNG);
        if (st < 0) {
            r4d_wipe_bytes(buf, n);
            r4d_trap_fatal();
        }
        pos += (size_t)chunk;
    }
}

static uint64_t r4d_os_unix_ms(void) {
    FILETIME ft;
    GetSystemTimeAsFileTime(&ft);
    uint64_t ticks = ((uint64_t)ft.dwHighDateTime << 32) | (uint64_t)ft.dwLowDateTime;
    const uint64_t epoch_diff = 116444736000000000ULL;
    if (ticks < epoch_diff) {
        return 0ULL;
    }
    return (ticks - epoch_diff) / 10000ULL;
}

int32_t r4_fsync(int32_t path_h) {
    char *path = r4d_path_to_cstr(path_h);
    HANDLE hf = CreateFileA(
        path,
        GENERIC_WRITE,
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
        NULL,
        OPEN_EXISTING,
        FILE_ATTRIBUTE_NORMAL,
        NULL
    );
    free(path);
    if (hf == INVALID_HANDLE_VALUE) {
        return -1;
    }
    int ok = FlushFileBuffers(hf) ? 0 : -1;
    (void)CloseHandle(hf);
    return ok;
}

int32_t r4_dir_sync(int32_t dir_h) {
    char *dir = r4d_path_to_cstr(dir_h);
    DWORD attrs = GetFileAttributesA(dir);
    if (attrs == INVALID_FILE_ATTRIBUTES || (attrs & FILE_ATTRIBUTE_DIRECTORY) == 0U) {
        free(dir);
        return -1;
    }
    HANDLE hd = CreateFileA(
        dir,
        GENERIC_READ,
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
        NULL,
        OPEN_EXISTING,
        FILE_FLAG_BACKUP_SEMANTICS,
        NULL
    );
    free(dir);
    if (hd == INVALID_HANDLE_VALUE) {
        return -1;
    }
    int ok = 0;
    if (!FlushFileBuffers(hd)) {
        DWORD err = GetLastError();
        if (err != ERROR_ACCESS_DENIED && err != ERROR_INVALID_FUNCTION) {
            ok = -1;
        }
    }
    (void)CloseHandle(hd);
    return ok;
}

int32_t r4_flock_try(int32_t path_h) {
    char *path = r4d_path_to_cstr(path_h);
    HANDLE hf = CreateFileA(
        path,
        GENERIC_READ | GENERIC_WRITE,
        FILE_SHARE_READ | FILE_SHARE_WRITE,
        NULL,
        OPEN_ALWAYS,
        FILE_ATTRIBUTE_NORMAL,
        NULL
    );
    free(path);
    if (hf == INVALID_HANDLE_VALUE) {
        return -1;
    }
    OVERLAPPED ov;
    memset(&ov, 0, sizeof(ov));
    if (!LockFileEx(hf, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, 0U, 1U, 0U, &ov)) {
        DWORD err = GetLastError();
        (void)CloseHandle(hf);
        if (err == ERROR_LOCK_VIOLATION) {
            return 0;
        }
        return -1;
    }
    return r4d_flock_register(hf);
}

int32_t r4_flock_unlock(int32_t lock_h) {
    uint32_t idx = r4d_flock_resolve_idx(lock_h);
    HANDLE hf = g_r4d_flocks[idx].fd;
    r4d_flock_release_slot(idx);
    OVERLAPPED ov;
    memset(&ov, 0, sizeof(ov));
    int ok = UnlockFileEx(hf, 0U, 1U, 0U, &ov) ? 0 : -1;
    (void)CloseHandle(hf);
    return ok;
}

int32_t r4_rename_atomic(int32_t src_h, int32_t dst_h) {
    char *src = r4d_path_to_cstr(src_h);
    char *dst = r4d_path_to_cstr(dst_h);
    BOOL ok = MoveFileExA(src, dst, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH);
    free(src);
    free(dst);
    return ok ? 0 : -1;
}

#else

#if defined(__linux__)
static void r4d_os_rand_fill(uint8_t *buf, size_t n) {
    size_t pos = 0U;
    while (pos < n) {
        size_t rem = n - pos;
        size_t chunk = (rem > 256U) ? 256U : rem;
        ssize_t got = getrandom(buf + pos, chunk, 0U);
        if (got < 0) {
            if (errno == EINTR) continue;
            r4d_wipe_bytes(buf, n);
            r4d_trap_fatal();
        }
        if (got == 0) {
            r4d_wipe_bytes(buf, n);
            r4d_trap_fatal();
        }
        pos += (size_t)got;
    }
}
#elif defined(__APPLE__)
static void r4d_os_rand_fill(uint8_t *buf, size_t n) {
    arc4random_buf(buf, n);
}
#else
#error "Unsupported POSIX platform for runtime-stage4-durable.c"
#endif

static uint64_t r4d_os_unix_ms(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_REALTIME, &ts) != 0) {
        r4d_trap_fatal();
    }
    if (ts.tv_sec < 0) {
        return 0ULL;
    }
    return (uint64_t)ts.tv_sec * 1000ULL + (uint64_t)(ts.tv_nsec / 1000000L);
}

int32_t r4_fsync(int32_t path_h) {
    char *path = r4d_path_to_cstr(path_h);
    int fd = open(path, O_RDONLY);
    free(path);
    if (fd < 0) {
        return -1;
    }
    int rc = fsync(fd);
    (void)close(fd);
    return (rc == 0) ? 0 : -1;
}

int32_t r4_dir_sync(int32_t dir_h) {
    char *dir = r4d_path_to_cstr(dir_h);
    int fd = open(dir, O_RDONLY | O_DIRECTORY);
    free(dir);
    if (fd < 0) {
        return -1;
    }
    int rc = fsync(fd);
    (void)close(fd);
    return (rc == 0) ? 0 : -1;
}

int32_t r4_flock_try(int32_t path_h) {
    char *path = r4d_path_to_cstr(path_h);
    int fd = open(path, O_RDWR | O_CREAT, 0644);
    free(path);
    if (fd < 0) {
        return -1;
    }
    if (flock(fd, LOCK_EX | LOCK_NB) != 0) {
        int err = errno;
        (void)close(fd);
        if (err == EWOULDBLOCK || err == EAGAIN) {
            return 0;
        }
        return -1;
    }
    return r4d_flock_register(fd);
}

int32_t r4_flock_unlock(int32_t lock_h) {
    uint32_t idx = r4d_flock_resolve_idx(lock_h);
    int fd = g_r4d_flocks[idx].fd;
    r4d_flock_release_slot(idx);
    int rc = flock(fd, LOCK_UN);
    (void)close(fd);
    return (rc == 0) ? 0 : -1;
}

int32_t r4_rename_atomic(int32_t src_h, int32_t dst_h) {
    char *src = r4d_path_to_cstr(src_h);
    char *dst = r4d_path_to_cstr(dst_h);
    int rc = rename(src, dst);
    free(src);
    free(dst);
    return (rc == 0) ? 0 : -1;
}

#endif

/* ============================================================================
 * 3. Shared Cross-Platform Entrypoints
 * ============================================================================
 */

int32_t r4_rand_bytes(int32_t out_h, int32_t off, int32_t len) {
    if (out_h <= 0 || off < 0 || len < 0) {
        r4d_trap_safety();
    }
    int32_t cap = r4_len(out_h);
    if (cap < 0 || (int64_t)off + (int64_t)len > (int64_t)cap) {
        r4d_trap_safety();
    }
    if (len == 0) {
        return 0;
    }
    size_t n = (size_t)len;
    uint8_t stack_buf[R4D_RAND_STACK_CAP];
    uint8_t *buf = stack_buf;
    if (n > R4D_RAND_STACK_CAP) {
        buf = (uint8_t *)malloc(n);
        if (!buf) r4d_trap_fatal();
    }
    r4d_os_rand_fill(buf, n);
    for (int32_t i = 0; i < len; i++) {
        (void)r4_set8(out_h, off + i, (int32_t)buf[i]);
    }
    r4d_wipe_bytes(buf, n);
    if (buf != stack_buf) {
        free(buf);
    }
    return len;
}

int32_t r4_time_unix_ms_lo(void) {
    uint64_t ms = r4d_os_unix_ms();
    return (int32_t)(uint32_t)(ms & 0xFFFFFFFFULL);
}

int32_t r4_time_unix_ms_hi(void) {
    uint64_t ms = r4d_os_unix_ms();
    return (int32_t)(uint32_t)((ms >> 32) & 0xFFFFFFFFULL);
}
