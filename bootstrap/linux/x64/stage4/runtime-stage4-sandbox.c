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
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#else
#if defined(__APPLE__)
#define _DARWIN_C_SOURCE
#else
#define _POSIX_C_SOURCE 200809L
#endif
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#if defined(__linux__)
#include <sys/prctl.h>
#elif defined(__APPLE__)
#include <mach/mach.h>
#include <sys/sysctl.h>
#endif
#endif

/* ============================================================================
 * Runelle Stage-4 Portable Process-Tree Sandbox & System Telemetry Runtime
 *
 * Pure C11 portable across:
 *   - Linux x64 / ARM64 (setsid + PR_SET_NO_NEW_PRIVS + RLIMIT_AS/CORE +
 *                        clean execve + poll pipes + kill(-pid, SIGKILL),
 *                        links libc.so.6 only)
 *   - macOS ARM64       (setsid + RLIMIT_DATA/CORE + clean execve +
 *                        poll pipes + kill(-pid, SIGKILL))
 *   - Windows x64 MSVC  (Job Object KILL_ON_JOB_CLOSE + JobMemoryLimit +
 *                        CREATE_SUSPENDED -> AssignProcessToJobObject ->
 *                        ResumeThread + clean env block + TerminateJobObject)
 *
 * Interop with runtime-stage4(-portable).o strictly via public helpers:
 *   r4_len, r4_get8, r4_set8, r4_alloc, r4_realloc
 *
 * Note on r4_sb_run arity:
 *   Stage-4 compilers (runellec4, runellec4-dwarf, runellec4-win64,
 *   runellec4-arm64) cap function/extern arity at 8 parameters. Accordingly,
 *   r4_sb_run packs (timeout_ms, max_mem_mb, max_out_bytes) as 3 little-endian
 *   int32_t values inside the 12-byte handle limits_h (7 parameters total).
 *
 * Deterministic trap codes:
 *   exit 2: invalid/null/freed handle, wrong limits_h size (!= 12), aliased
 *           output handles, negative timeout_ms/max_mem_mb/max_out_bytes.
 *   exit 3: fatal internal OOM.
 *
 * Exported symbols (10):
 *   r4_sb_run
 *   r4_sys_cpu_count, r4_sys_mem_total_mb, r4_sys_mem_avail_mb,
 *   r4_sys_pid, r4_sys_os_id, r4_sys_arch_id,
 *   r4_sys_list_dir, r4_sys_stat_size, r4_sys_is_dir
 * ============================================================================
 */

extern int32_t r4_len(int32_t h);
extern int32_t r4_get8(int32_t h, int32_t idx);
extern int32_t r4_set8(int32_t h, int32_t idx, int32_t v);
extern int32_t r4_alloc(int32_t bytes);
extern int32_t r4_realloc(int32_t h, int32_t new_bytes);

#if defined(_MSC_VER)
#define R4SB_NORETURN __declspec(noreturn)
#else
#define R4SB_NORETURN _Noreturn
#endif

static R4SB_NORETURN void r4sb_trap_safety(void) {
    _exit(2);
}

static R4SB_NORETURN void r4sb_trap_fatal(void) {
    _exit(3);
}

enum {
    R4SB_ERR_EXEC       = -1,
    R4SB_ERR_TIMEOUT    = -2,
    R4SB_ERR_OUTPUT_CAP = -3
};

static const size_t R4SB_DEFAULT_OUT_CAP = 16777216U; /* 16 MiB */
static const size_t R4SB_MAX_OUT_CAP     = 67108864U; /* 64 MiB */

/* ============================================================================
 * Shared Buffer & Handle Copy Helpers
 * ============================================================================
 */

typedef struct {
    uint8_t *data;
    size_t   len;
    size_t   cap;
} R4SbBuf;

static void r4sb_buf_free(R4SbBuf *b) {
    free(b->data);
    b->data = NULL;
    b->len = 0;
    b->cap = 0;
}

static int r4sb_buf_append(R4SbBuf *b, const uint8_t *src, size_t n) {
    if (n == 0) return 0;
    if (n > R4SB_MAX_OUT_CAP || b->len > R4SB_MAX_OUT_CAP - n) return -1;
    size_t need = b->len + n;
    if (need > b->cap) {
        size_t ncap = b->cap ? b->cap : 1024U;
        while (ncap < need) {
            if (ncap > R4SB_MAX_OUT_CAP / 2U) {
                ncap = R4SB_MAX_OUT_CAP;
                break;
            }
            ncap *= 2U;
        }
        uint8_t *nd = (uint8_t *)realloc(b->data, ncap);
        if (!nd) r4sb_trap_fatal();
        b->data = nd;
        b->cap = ncap;
    }
    memcpy(b->data + b->len, src, n);
    b->len = need;
    return 0;
}

static uint8_t *r4sb_copy_handle_bytes(int32_t h, size_t *out_len) {
    int32_t n = r4_len(h);
    if (n < 0) r4sb_trap_safety();
    size_t un = (size_t)n;
    uint8_t *buf = (uint8_t *)malloc(un + 1U);
    if (!buf) r4sb_trap_fatal();
    for (size_t i = 0; i < un; i++) {
        buf[i] = (uint8_t)(r4_get8(h, (int32_t)i) & 0xFF);
    }
    buf[un] = 0;
    *out_len = un;
    return buf;
}

static char *r4sb_handle_to_cstr(int32_t h, size_t *out_len) {
    size_t n = 0;
    uint8_t *raw = r4sb_copy_handle_bytes(h, &n);
    for (size_t i = 0; i < n; i++) {
        if (raw[i] == 0) {
            free(raw);
            return NULL;
        }
    }
    if (out_len) *out_len = n;
    return (char *)raw;
}

static void r4sb_write_handle(int32_t h, const uint8_t *data, size_t len) {
    if (len > (size_t)INT32_MAX) r4sb_trap_fatal();
    int32_t rh = r4_realloc(h, (int32_t)len);
    for (size_t i = 0; i < len; i++) {
        (void)r4_set8(rh, (int32_t)i, (int32_t)data[i]);
    }
}

static int32_t r4sb_read_i32_le(int32_t h, int32_t off) {
    uint32_t b0 = (uint32_t)(r4_get8(h, off) & 0xFF);
    uint32_t b1 = (uint32_t)(r4_get8(h, off + 1) & 0xFF);
    uint32_t b2 = (uint32_t)(r4_get8(h, off + 2) & 0xFF);
    uint32_t b3 = (uint32_t)(r4_get8(h, off + 3) & 0xFF);
    uint32_t u = b0 | (b1 << 8) | (b2 << 16) | (b3 << 24);
    int32_t v = 0;
    memcpy(&v, &u, sizeof(v));
    return v;
}

typedef struct {
    char  **items;
    size_t  count;
    size_t  cap;
} R4SbStrList;

static void r4sb_strlist_free(R4SbStrList *list) {
    for (size_t i = 0; i < list->count; i++) {
        free(list->items[i]);
    }
    free(list->items);
    list->items = NULL;
    list->count = 0;
    list->cap = 0;
}

static void r4sb_strlist_push_copy(R4SbStrList *list, const char *s, size_t len) {
    if (list->count == list->cap) {
        size_t ncap = list->cap ? list->cap * 2U : 16U;
        if (ncap < list->cap || ncap > ((size_t)-1) / sizeof(char *)) r4sb_trap_fatal();
        char **ni = (char **)realloc(list->items, ncap * sizeof(char *));
        if (!ni) r4sb_trap_fatal();
        list->items = ni;
        list->cap = ncap;
    }
    char *cp = (char *)malloc(len + 1U);
    if (!cp) r4sb_trap_fatal();
    if (len > 0) memcpy(cp, s, len);
    cp[len] = '\0';
    list->items[list->count++] = cp;
}

static void r4sb_parse_nul_list(const uint8_t *raw, size_t len, R4SbStrList *out) {
    out->items = NULL;
    out->count = 0;
    out->cap = 0;
    if (len == 0) return;

    size_t eff = len;
    if (raw[eff - 1] == 0) eff--;

    size_t start = 0;
    for (size_t i = 0; i < eff; i++) {
        if (raw[i] == 0) {
            r4sb_strlist_push_copy(out, (const char *)(raw + start), i - start);
            start = i + 1;
        }
    }
    r4sb_strlist_push_copy(out, (const char *)(raw + start), eff - start);
}

static int r4sb_cmp_cstr_ptr(const void *a, const void *b) {
    const unsigned char *sa = *(const unsigned char *const *)a;
    const unsigned char *sb = *(const unsigned char *const *)b;
    while (*sa && *sb && *sa == *sb) {
        sa++;
        sb++;
    }
    if (*sa < *sb) return -1;
    if (*sa > *sb) return 1;
    return 0;
}

static int r4sb_validate_env_list(const R4SbStrList *env_list) {
    for (size_t i = 0; i < env_list->count; i++) {
        const char *entry = env_list->items[i];
        const char *eq = strchr(entry, '=');
        if (!eq || eq == entry) return -1;
    }
    return 0;
}

/* ============================================================================
 * 1. Sandboxed Child Process-Tree Runner (r4_sb_run)
 * ============================================================================
 */

#if defined(_WIN32)

static char *r4sb_win_quote_append(R4SbBuf *b, const char *arg, int add_space) {
    if (add_space) {
        uint8_t sp = ' ';
        (void)r4sb_buf_append(b, &sp, 1);
    }
    int need_quote = (arg[0] == '\0');
    for (const char *p = arg; *p && !need_quote; p++) {
        if (*p == ' ' || *p == '\t' || *p == '"') need_quote = 1;
    }
    if (!need_quote) {
        (void)r4sb_buf_append(b, (const uint8_t *)arg, strlen(arg));
        return (char *)b->data;
    }
    uint8_t q = '"';
    (void)r4sb_buf_append(b, &q, 1);
    size_t backslashes = 0;
    for (const char *p = arg; *p; p++) {
        if (*p == '\\') {
            backslashes++;
        } else if (*p == '"') {
            for (size_t k = 0; k < backslashes * 2U + 1U; k++) {
                uint8_t bs = '\\';
                (void)r4sb_buf_append(b, &bs, 1);
            }
            (void)r4sb_buf_append(b, &q, 1);
            backslashes = 0;
        } else {
            for (size_t k = 0; k < backslashes; k++) {
                uint8_t bs = '\\';
                (void)r4sb_buf_append(b, &bs, 1);
            }
            backslashes = 0;
            (void)r4sb_buf_append(b, (const uint8_t *)p, 1);
        }
    }
    for (size_t k = 0; k < backslashes * 2U; k++) {
        uint8_t bs = '\\';
        (void)r4sb_buf_append(b, &bs, 1);
    }
    (void)r4sb_buf_append(b, &q, 1);
    return (char *)b->data;
}

static int r4sb_win_cmp_env_ptr(const void *a, const void *b) {
    const unsigned char *sa = *(const unsigned char *const *)a;
    const unsigned char *sb = *(const unsigned char *const *)b;
    while (*sa && *sb) {
        unsigned char ca = (*sa >= 'a' && *sa <= 'z') ? (unsigned char)(*sa - 32) : *sa;
        unsigned char cb = (*sb >= 'a' && *sb <= 'z') ? (unsigned char)(*sb - 32) : *sb;
        if (ca != cb) return (ca < cb) ? -1 : 1;
        sa++;
        sb++;
    }
    if (*sa < *sb) return -1;
    if (*sa > *sb) return 1;
    return 0;
}

static char *r4sb_win_build_env_block(const R4SbStrList *env_list) {
    if (env_list->count == 0) {
        char *empty = (char *)calloc(2, 1);
        if (!empty) r4sb_trap_fatal();
        return empty;
    }
    const char **sorted = (const char **)malloc(env_list->count * sizeof(char *));
    if (!sorted) r4sb_trap_fatal();
    size_t total = 1U;
    for (size_t i = 0; i < env_list->count; i++) {
        sorted[i] = env_list->items[i];
        total += strlen(sorted[i]) + 1U;
    }
    qsort(sorted, env_list->count, sizeof(char *), r4sb_win_cmp_env_ptr);
    char *block = (char *)malloc(total);
    if (!block) {
        free(sorted);
        r4sb_trap_fatal();
    }
    size_t pos = 0;
    for (size_t i = 0; i < env_list->count; i++) {
        size_t slen = strlen(sorted[i]);
        memcpy(block + pos, sorted[i], slen);
        pos += slen;
        block[pos++] = '\0';
    }
    block[pos] = '\0';
    free(sorted);
    return block;
}

static void r4sb_win_drain_pipe(HANDLE h, R4SbBuf *dst, size_t cap, size_t *total_bytes, int *capped) {
    uint8_t tmp[4096];
    for (;;) {
        DWORD avail = 0;
        if (!PeekNamedPipe(h, NULL, 0, NULL, &avail, NULL)) break;
        if (avail == 0) break;
        DWORD want = avail > (DWORD)sizeof(tmp) ? (DWORD)sizeof(tmp) : avail;
        DWORD got = 0;
        if (!ReadFile(h, tmp, want, &got, NULL) || got == 0) break;
        size_t n = (size_t)got;
        if (*total_bytes + n > cap) {
            size_t take = cap - *total_bytes;
            if (take > 0 && r4sb_buf_append(dst, tmp, take) != 0) {
                *capped = 1;
                return;
            }
            *total_bytes += take;
            *capped = 1;
            return;
        }
        if (r4sb_buf_append(dst, tmp, n) != 0) {
            *capped = 1;
            return;
        }
        *total_bytes += n;
    }
}

static int32_t r4sb_run_impl(
    const char *cmd,
    const R4SbStrList *args,
    const R4SbStrList *env_list,
    const char *cwd,
    int32_t timeout_ms,
    int32_t max_mem_mb,
    size_t cap,
    R4SbBuf *out_buf,
    R4SbBuf *err_buf
) {
    HANDLE job = CreateJobObjectA(NULL, NULL);
    if (!job) return R4SB_ERR_EXEC;

    JOBOBJECT_EXTENDED_LIMIT_INFORMATION jinfo;
    memset(&jinfo, 0, sizeof(jinfo));
    jinfo.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if (max_mem_mb > 0) {
        jinfo.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_JOB_MEMORY;
        jinfo.JobMemoryLimit = (SIZE_T)max_mem_mb * 1024ULL * 1024ULL;
    }
    if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, &jinfo, (DWORD)sizeof(jinfo))) {
        CloseHandle(job);
        return R4SB_ERR_EXEC;
    }

    SECURITY_ATTRIBUTES sa;
    memset(&sa, 0, sizeof(sa));
    sa.nLength = (DWORD)sizeof(sa);
    sa.bInheritHandle = TRUE;

    HANDLE nul_read = CreateFileA("NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE,
                                  &sa, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (nul_read == INVALID_HANDLE_VALUE) {
        CloseHandle(job);
        return R4SB_ERR_EXEC;
    }

    HANDLE out_read = NULL, out_write = NULL;
    HANDLE err_read = NULL, err_write = NULL;
    if (!CreatePipe(&out_read, &out_write, &sa, 0)) {
        CloseHandle(nul_read);
        CloseHandle(job);
        return R4SB_ERR_EXEC;
    }
    if (!CreatePipe(&err_read, &err_write, &sa, 0)) {
        CloseHandle(out_read);
        CloseHandle(out_write);
        CloseHandle(nul_read);
        CloseHandle(job);
        return R4SB_ERR_EXEC;
    }
    (void)SetHandleInformation(out_read, HANDLE_FLAG_INHERIT, 0);
    (void)SetHandleInformation(err_read, HANDLE_FLAG_INHERIT, 0);

    R4SbBuf cmd_buf = { NULL, 0, 0 };
    (void)r4sb_win_quote_append(&cmd_buf, cmd, 0);
    for (size_t i = 0; i < args->count; i++) {
        (void)r4sb_win_quote_append(&cmd_buf, args->items[i], 1);
    }
    uint8_t nul = 0;
    (void)r4sb_buf_append(&cmd_buf, &nul, 1);

    char *env_block = r4sb_win_build_env_block(env_list);

    STARTUPINFOA si;
    PROCESS_INFORMATION pi;
    memset(&si, 0, sizeof(si));
    memset(&pi, 0, sizeof(pi));
    si.cb = (DWORD)sizeof(si);
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdInput = nul_read;
    si.hStdOutput = out_write;
    si.hStdError = err_write;

    BOOL ok = CreateProcessA(
        cmd,
        (char *)cmd_buf.data,
        NULL,
        NULL,
        TRUE,
        CREATE_SUSPENDED | CREATE_NO_WINDOW,
        env_block,
        cwd,
        &si,
        &pi
    );

    r4sb_buf_free(&cmd_buf);
    free(env_block);
    CloseHandle(nul_read);
    CloseHandle(out_write);
    CloseHandle(err_write);

    if (!ok) {
        CloseHandle(out_read);
        CloseHandle(err_read);
        CloseHandle(job);
        return R4SB_ERR_EXEC;
    }

    if (!AssignProcessToJobObject(job, pi.hProcess)) {
        TerminateProcess(pi.hProcess, 1);
        WaitForSingleObject(pi.hProcess, 5000);
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
        CloseHandle(out_read);
        CloseHandle(err_read);
        CloseHandle(job);
        return R4SB_ERR_EXEC;
    }

    (void)ResumeThread(pi.hThread);
    CloseHandle(pi.hThread);

    ULONGLONG start_ms = GetTickCount64();
    size_t total_bytes = 0;
    int capped = 0;
    int timed_out = 0;
    int exited = 0;

    for (;;) {
        size_t before = total_bytes;
        r4sb_win_drain_pipe(out_read, out_buf, cap, &total_bytes, &capped);
        if (!capped) {
            r4sb_win_drain_pipe(err_read, err_buf, cap, &total_bytes, &capped);
        }
        if (capped) {
            TerminateJobObject(job, 1);
            WaitForSingleObject(pi.hProcess, 5000);
            break;
        }
        if (exited) {
            break;
        }
        DWORD wr = WaitForSingleObject(pi.hProcess, 0);
        if (wr == WAIT_OBJECT_0) {
            exited = 1;
            continue;
        }
        if (timeout_ms > 0) {
            ULONGLONG elapsed = GetTickCount64() - start_ms;
            if (elapsed >= (ULONGLONG)timeout_ms) {
                timed_out = 1;
                TerminateJobObject(job, 1);
                WaitForSingleObject(pi.hProcess, 5000);
                break;
            }
        }
        if (total_bytes == before) {
            Sleep(1);
        }
    }

    int32_t rc = R4SB_ERR_EXEC;
    if (capped) {
        rc = R4SB_ERR_OUTPUT_CAP;
    } else if (timed_out) {
        rc = R4SB_ERR_TIMEOUT;
    } else {
        DWORD code = 0;
        if (GetExitCodeProcess(pi.hProcess, &code)) {
            rc = (int32_t)(code & 0x7FFFFFFFU);
        }
    }

    CloseHandle(out_read);
    CloseHandle(err_read);
    CloseHandle(pi.hProcess);
    CloseHandle(job);
    return rc;
}

#else

static uint64_t r4sb_now_ms(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0) return 0;
    return (uint64_t)ts.tv_sec * 1000ULL + (uint64_t)(ts.tv_nsec / 1000000L);
}

static void r4sb_set_cloexec(int fd) {
    int flags = fcntl(fd, F_GETFD);
    if (flags >= 0) {
        (void)fcntl(fd, F_SETFD, flags | FD_CLOEXEC);
    }
}

static void r4sb_set_nonblock(int fd) {
    int flags = fcntl(fd, F_GETFL);
    if (flags >= 0) {
        (void)fcntl(fd, F_SETFL, flags | O_NONBLOCK);
    }
}

static int r4sb_read_errno_pipe(int fd, int *out_err) {
    int err_val = 0;
    uint8_t *p = (uint8_t *)&err_val;
    size_t got = 0;
    while (got < sizeof(err_val)) {
        ssize_t n = read(fd, p + got, sizeof(err_val) - got);
        if (n < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        if (n == 0) break;
        got += (size_t)n;
    }
    if (got == sizeof(err_val)) {
        *out_err = err_val;
        return 1;
    }
    return 0;
}

static void r4sb_write_errno_pipe(int fd, int err_val) {
    const uint8_t *p = (const uint8_t *)&err_val;
    size_t sent = 0;
    while (sent < sizeof(err_val)) {
        ssize_t n = write(fd, p + sent, sizeof(err_val) - sent);
        if (n < 0) {
            if (errno == EINTR) continue;
            break;
        }
        sent += (size_t)n;
    }
}

static int32_t r4sb_status_to_rc(int status) {
    if (WIFEXITED(status)) {
        return (int32_t)WEXITSTATUS(status);
    }
    if (WIFSIGNALED(status)) {
        return 128 + (int32_t)WTERMSIG(status);
    }
    return R4SB_ERR_EXEC;
}

static void r4sb_sleep_short_ms(int ms) {
    struct timespec req;
    req.tv_sec = 0;
    req.tv_nsec = (long)ms * 1000000L;
    (void)nanosleep(&req, NULL);
}

static int32_t r4sb_run_impl(
    const char *cmd,
    const R4SbStrList *args,
    const R4SbStrList *env_list,
    const char *cwd,
    int32_t timeout_ms,
    int32_t max_mem_mb,
    size_t cap,
    R4SbBuf *out_buf,
    R4SbBuf *err_buf
) {
    int out_pipe[2] = { -1, -1 };
    int err_pipe[2] = { -1, -1 };
    int exec_pipe[2] = { -1, -1 };

    if (pipe(out_pipe) != 0) return R4SB_ERR_EXEC;
    if (pipe(err_pipe) != 0) {
        close(out_pipe[0]);
        close(out_pipe[1]);
        return R4SB_ERR_EXEC;
    }
    if (pipe(exec_pipe) != 0) {
        close(out_pipe[0]);
        close(out_pipe[1]);
        close(err_pipe[0]);
        close(err_pipe[1]);
        return R4SB_ERR_EXEC;
    }

    r4sb_set_cloexec(out_pipe[0]);
    r4sb_set_cloexec(out_pipe[1]);
    r4sb_set_cloexec(err_pipe[0]);
    r4sb_set_cloexec(err_pipe[1]);
    r4sb_set_cloexec(exec_pipe[0]);
    r4sb_set_cloexec(exec_pipe[1]);

    char **argv = (char **)malloc((args->count + 2U) * sizeof(char *));
    char **envp = (char **)malloc((env_list->count + 1U) * sizeof(char *));
    if (!argv || !envp) {
        free(argv);
        free(envp);
        close(out_pipe[0]);
        close(out_pipe[1]);
        close(err_pipe[0]);
        close(err_pipe[1]);
        close(exec_pipe[0]);
        close(exec_pipe[1]);
        r4sb_trap_fatal();
    }
    argv[0] = (char *)cmd;
    for (size_t i = 0; i < args->count; i++) {
        argv[i + 1] = args->items[i];
    }
    argv[args->count + 1] = NULL;
    for (size_t i = 0; i < env_list->count; i++) {
        envp[i] = env_list->items[i];
    }
    envp[env_list->count] = NULL;

    pid_t pid = fork();
    if (pid < 0) {
        free(argv);
        free(envp);
        close(out_pipe[0]);
        close(out_pipe[1]);
        close(err_pipe[0]);
        close(err_pipe[1]);
        close(exec_pipe[0]);
        close(exec_pipe[1]);
        return R4SB_ERR_EXEC;
    }

    if (pid == 0) {
        /* Child: isolate session/process group so kill(-pid, SIGKILL) reaps all descendants. */
        if (setsid() < 0) {
            r4sb_write_errno_pipe(exec_pipe[1], errno);
            _exit(127);
        }

        int devnull = open("/dev/null", O_RDONLY);
        if (devnull < 0) {
            r4sb_write_errno_pipe(exec_pipe[1], errno);
            _exit(127);
        }
        if (dup2(devnull, STDIN_FILENO) < 0 ||
            dup2(out_pipe[1], STDOUT_FILENO) < 0 ||
            dup2(err_pipe[1], STDERR_FILENO) < 0) {
            r4sb_write_errno_pipe(exec_pipe[1], errno);
            _exit(127);
        }
        if (devnull > STDERR_FILENO) close(devnull);
        close(out_pipe[0]);
        close(out_pipe[1]);
        close(err_pipe[0]);
        close(err_pipe[1]);
        close(exec_pipe[0]);

        if (cwd && cwd[0] != '\0' && chdir(cwd) != 0) {
            r4sb_write_errno_pipe(exec_pipe[1], errno);
            _exit(127);
        }

        struct rlimit core_lim;
        core_lim.rlim_cur = 0;
        core_lim.rlim_max = 0;
        (void)setrlimit(RLIMIT_CORE, &core_lim);

        if (max_mem_mb > 0) {
            uint64_t bytes = (uint64_t)max_mem_mb * 1024ULL * 1024ULL;
            struct rlimit mem_lim;
            mem_lim.rlim_cur = (rlim_t)bytes;
            mem_lim.rlim_max = (rlim_t)bytes;
#if defined(__linux__)
            if (setrlimit(RLIMIT_AS, &mem_lim) != 0) {
                r4sb_write_errno_pipe(exec_pipe[1], errno);
                _exit(127);
            }
#elif defined(__APPLE__)
            if (setrlimit(RLIMIT_DATA, &mem_lim) != 0) {
                r4sb_write_errno_pipe(exec_pipe[1], errno);
                _exit(127);
            }
#else
            if (setrlimit(RLIMIT_DATA, &mem_lim) != 0) {
                r4sb_write_errno_pipe(exec_pipe[1], errno);
                _exit(127);
            }
#endif
        }

#if defined(__linux__)
        if (prctl(PR_SET_NO_NEW_PRIVS, 1L, 0L, 0L, 0L) != 0) {
            r4sb_write_errno_pipe(exec_pipe[1], errno);
            _exit(127);
        }
#endif

        execve(cmd, argv, envp);
        r4sb_write_errno_pipe(exec_pipe[1], errno);
        _exit(127);
    }

    /* Parent */
    free(argv);
    free(envp);
    close(out_pipe[1]);
    close(err_pipe[1]);
    close(exec_pipe[1]);

    int child_errno = 0;
    int exec_failed = r4sb_read_errno_pipe(exec_pipe[0], &child_errno);
    close(exec_pipe[0]);
    if (exec_failed > 0) {
        int st = 0;
        (void)kill(-pid, SIGKILL);
        while (waitpid(pid, &st, 0) < 0 && errno == EINTR) {}
        close(out_pipe[0]);
        close(err_pipe[0]);
        return R4SB_ERR_EXEC;
    }

    r4sb_set_nonblock(out_pipe[0]);
    r4sb_set_nonblock(err_pipe[0]);

    struct pollfd pfds[2];
    pfds[0].fd = out_pipe[0];
    pfds[0].events = POLLIN;
    pfds[0].revents = 0;
    pfds[1].fd = err_pipe[0];
    pfds[1].events = POLLIN;
    pfds[1].revents = 0;

    uint64_t deadline = timeout_ms > 0 ? r4sb_now_ms() + (uint64_t)timeout_ms : 0;
    size_t total_bytes = 0;
    int capped = 0;
    int timed_out = 0;
    uint8_t tmp[4096];

    while (pfds[0].fd >= 0 || pfds[1].fd >= 0) {
        int wait_ms = 100;
        if (timeout_ms > 0) {
            uint64_t now = r4sb_now_ms();
            if (now >= deadline) {
                timed_out = 1;
                break;
            }
            uint64_t rem = deadline - now;
            wait_ms = rem < 100ULL ? (int)rem : 100;
        }

        int pr = poll(pfds, 2, wait_ms);
        if (pr < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (pr == 0) {
            if (timeout_ms > 0 && r4sb_now_ms() >= deadline) {
                timed_out = 1;
                break;
            }
            continue;
        }

        for (int i = 0; i < 2; i++) {
            if (pfds[i].fd < 0) continue;
            short rev = pfds[i].revents;
            if (rev & POLLNVAL) {
                close(pfds[i].fd);
                pfds[i].fd = -1;
                continue;
            }
            if (!(rev & (POLLIN | POLLHUP | POLLERR))) continue;

            R4SbBuf *dst = (i == 0) ? out_buf : err_buf;
            for (;;) {
                ssize_t n = read(pfds[i].fd, tmp, sizeof(tmp));
                if (n > 0) {
                    size_t un = (size_t)n;
                    if (total_bytes + un > cap) {
                        size_t take = cap - total_bytes;
                        if (take > 0) {
                            (void)r4sb_buf_append(dst, tmp, take);
                        }
                        total_bytes = cap;
                        capped = 1;
                        break;
                    }
                    if (r4sb_buf_append(dst, tmp, un) != 0) {
                        capped = 1;
                        break;
                    }
                    total_bytes += un;
                } else if (n == 0) {
                    close(pfds[i].fd);
                    pfds[i].fd = -1;
                    break;
                } else {
                    if (errno == EINTR) continue;
                    if (errno == EAGAIN || errno == EWOULDBLOCK) break;
                    close(pfds[i].fd);
                    pfds[i].fd = -1;
                    break;
                }
            }
            if (capped) break;
        }
        if (capped) break;
    }

    if (pfds[0].fd >= 0) {
        close(pfds[0].fd);
        pfds[0].fd = -1;
    }
    if (pfds[1].fd >= 0) {
        close(pfds[1].fd);
        pfds[1].fd = -1;
    }

    int status = 0;
    if (capped || timed_out) {
        (void)kill(-pid, SIGKILL);
        while (waitpid(pid, &status, 0) < 0 && errno == EINTR) {}
        return capped ? R4SB_ERR_OUTPUT_CAP : R4SB_ERR_TIMEOUT;
    }

    for (;;) {
        pid_t wr = waitpid(pid, &status, WNOHANG);
        if (wr == pid) {
            return r4sb_status_to_rc(status);
        }
        if (wr < 0) {
            if (errno == EINTR) continue;
            return R4SB_ERR_EXEC;
        }
        if (timeout_ms > 0 && r4sb_now_ms() >= deadline) {
            (void)kill(-pid, SIGKILL);
            while (waitpid(pid, &status, 0) < 0 && errno == EINTR) {}
            return R4SB_ERR_TIMEOUT;
        }
        r4sb_sleep_short_ms(1);
    }
}

#endif

int32_t r4_sb_run(
    int32_t cmd_h,
    int32_t argv_nul_h,
    int32_t env_nul_h,
    int32_t cwd_h,
    int32_t limits_h,
    int32_t out_h,
    int32_t err_h
) {
    /* Validate all handles (traps exit 2 on invalid/negative/freed handles). */
    (void)r4_len(cmd_h);
    (void)r4_len(argv_nul_h);
    (void)r4_len(env_nul_h);
    (void)r4_len(cwd_h);
    int32_t lim_len = r4_len(limits_h);
    (void)r4_len(out_h);
    (void)r4_len(err_h);

    if (lim_len != 12) r4sb_trap_safety();
    if (out_h == err_h ||
        out_h == cmd_h || out_h == argv_nul_h || out_h == env_nul_h || out_h == cwd_h || out_h == limits_h ||
        err_h == cmd_h || err_h == argv_nul_h || err_h == env_nul_h || err_h == cwd_h || err_h == limits_h) {
        r4sb_trap_safety();
    }

    int32_t timeout_ms = r4sb_read_i32_le(limits_h, 0);
    int32_t max_mem_mb = r4sb_read_i32_le(limits_h, 4);
    int32_t max_out_bytes = r4sb_read_i32_le(limits_h, 8);
    if (timeout_ms < 0 || max_mem_mb < 0 || max_out_bytes < 0) {
        r4sb_trap_safety();
    }

    size_t cap = (max_out_bytes > 0) ? (size_t)max_out_bytes : R4SB_DEFAULT_OUT_CAP;
    if (cap > R4SB_MAX_OUT_CAP) cap = R4SB_MAX_OUT_CAP;

    size_t cmd_len = 0;
    char *cmd = r4sb_handle_to_cstr(cmd_h, &cmd_len);
    if (!cmd || cmd_len == 0) {
        free(cmd);
        r4sb_write_handle(out_h, NULL, 0);
        r4sb_write_handle(err_h, NULL, 0);
        return R4SB_ERR_EXEC;
    }

    size_t cwd_len = 0;
    char *cwd = r4sb_handle_to_cstr(cwd_h, &cwd_len);
    if (!cwd) {
        free(cmd);
        r4sb_write_handle(out_h, NULL, 0);
        r4sb_write_handle(err_h, NULL, 0);
        return R4SB_ERR_EXEC;
    }
    const char *cwd_ptr = cwd_len > 0 ? cwd : NULL;

    size_t argv_len = 0;
    uint8_t *argv_raw = r4sb_copy_handle_bytes(argv_nul_h, &argv_len);
    size_t env_len = 0;
    uint8_t *env_raw = r4sb_copy_handle_bytes(env_nul_h, &env_len);

    R4SbStrList args;
    R4SbStrList env_list;
    r4sb_parse_nul_list(argv_raw, argv_len, &args);
    r4sb_parse_nul_list(env_raw, env_len, &env_list);
    free(argv_raw);
    free(env_raw);

    if (r4sb_validate_env_list(&env_list) != 0) {
        r4sb_strlist_free(&args);
        r4sb_strlist_free(&env_list);
        free(cwd);
        free(cmd);
        r4sb_write_handle(out_h, NULL, 0);
        r4sb_write_handle(err_h, NULL, 0);
        return R4SB_ERR_EXEC;
    }

    R4SbBuf out_buf = { NULL, 0, 0 };
    R4SbBuf err_buf = { NULL, 0, 0 };

    int32_t rc = r4sb_run_impl(cmd, &args, &env_list, cwd_ptr, timeout_ms, max_mem_mb, cap, &out_buf, &err_buf);

    r4sb_write_handle(out_h, out_buf.data, out_buf.len);
    r4sb_write_handle(err_h, err_buf.data, err_buf.len);

    r4sb_buf_free(&out_buf);
    r4sb_buf_free(&err_buf);
    r4sb_strlist_free(&args);
    r4sb_strlist_free(&env_list);
    free(cwd);
    free(cmd);
    return rc;
}

/* ============================================================================
 * 2. Cross-OS System Telemetry & Filesystem Walk (r4_sys_*)
 * ============================================================================
 */

static int32_t r4sb_clamp_u64_to_i32(uint64_t v) {
    if (v > (uint64_t)INT32_MAX) return INT32_MAX;
    return (int32_t)v;
}

#if defined(__linux__)
static uint64_t r4sb_linux_read_meminfo_kb(const char *key) {
    FILE *fp = fopen("/proc/meminfo", "r");
    if (!fp) return 0;
    char line[256];
    size_t klen = strlen(key);
    uint64_t val = 0;
    while (fgets(line, (int)sizeof(line), fp) != NULL) {
        if (strncmp(line, key, klen) == 0) {
            const char *p = line + klen;
            while (*p == ' ' || *p == '\t') p++;
            while (*p >= '0' && *p <= '9') {
                uint64_t d = (uint64_t)(*p - '0');
                if (val <= (UINT64_MAX - d) / 10ULL) {
                    val = val * 10ULL + d;
                }
                p++;
            }
            break;
        }
    }
    fclose(fp);
    return val;
}
#endif

int32_t r4_sys_cpu_count(void) {
#if defined(_WIN32)
    SYSTEM_INFO si;
    GetSystemInfo(&si);
    DWORD n = si.dwNumberOfProcessors;
    if (n < 1) return 1;
    if (n > 1024) return 1024;
    return (int32_t)n;
#else
    long n = sysconf(_SC_NPROCESSORS_ONLN);
    if (n < 1) return 1;
    if (n > 1024) return 1024;
    return (int32_t)n;
#endif
}

int32_t r4_sys_mem_total_mb(void) {
#if defined(_WIN32)
    MEMORYSTATUSEX ms;
    memset(&ms, 0, sizeof(ms));
    ms.dwLength = (DWORD)sizeof(ms);
    if (!GlobalMemoryStatusEx(&ms)) return 0;
    return r4sb_clamp_u64_to_i32((uint64_t)ms.ullTotalPhys >> 20);
#elif defined(__APPLE__)
    uint64_t mem_bytes = 0;
    size_t sz = sizeof(mem_bytes);
    if (sysctlbyname("hw.memsize", &mem_bytes, &sz, NULL, 0) != 0) return 0;
    return r4sb_clamp_u64_to_i32(mem_bytes >> 20);
#elif defined(__linux__)
    uint64_t kb = r4sb_linux_read_meminfo_kb("MemTotal:");
    if (kb > 0) return r4sb_clamp_u64_to_i32(kb >> 10);
    long pages = sysconf(_SC_PHYS_PAGES);
    long psize = sysconf(_SC_PAGESIZE);
    if (pages <= 0 || psize <= 0) return 0;
    return r4sb_clamp_u64_to_i32(((uint64_t)pages * (uint64_t)psize) >> 20);
#else
    long pages = sysconf(_SC_PHYS_PAGES);
    long psize = sysconf(_SC_PAGESIZE);
    if (pages <= 0 || psize <= 0) return 0;
    return r4sb_clamp_u64_to_i32(((uint64_t)pages * (uint64_t)psize) >> 20);
#endif
}

int32_t r4_sys_mem_avail_mb(void) {
#if defined(_WIN32)
    MEMORYSTATUSEX ms;
    memset(&ms, 0, sizeof(ms));
    ms.dwLength = (DWORD)sizeof(ms);
    if (!GlobalMemoryStatusEx(&ms)) return 0;
    return r4sb_clamp_u64_to_i32((uint64_t)ms.ullAvailPhys >> 20);
#elif defined(__APPLE__)
    vm_size_t page_size = 0;
    mach_port_t host = mach_host_self();
    if (host_page_size(host, &page_size) != KERN_SUCCESS) return 0;
    vm_statistics64_data_t vm;
    mach_msg_type_number_t count = HOST_VM_INFO64_COUNT;
    if (host_statistics64(host, HOST_VM_INFO64, (host_info64_t)&vm, &count) != KERN_SUCCESS) {
        return 0;
    }
    uint64_t avail_pages = (uint64_t)vm.free_count + (uint64_t)vm.inactive_count;
    return r4sb_clamp_u64_to_i32((avail_pages * (uint64_t)page_size) >> 20);
#elif defined(__linux__)
    uint64_t kb = r4sb_linux_read_meminfo_kb("MemAvailable:");
    if (kb == 0) kb = r4sb_linux_read_meminfo_kb("MemFree:");
    if (kb > 0) return r4sb_clamp_u64_to_i32(kb >> 10);
    long pages = sysconf(_SC_AVPHYS_PAGES);
    long psize = sysconf(_SC_PAGESIZE);
    if (pages <= 0 || psize <= 0) return 0;
    return r4sb_clamp_u64_to_i32(((uint64_t)pages * (uint64_t)psize) >> 20);
#else
    return 0;
#endif
}

int32_t r4_sys_pid(void) {
#if defined(_WIN32)
    return (int32_t)(GetCurrentProcessId() & 0x7FFFFFFFU);
#else
    return (int32_t)getpid();
#endif
}

int32_t r4_sys_os_id(void) {
#if defined(__linux__)
    return 1;
#elif defined(__APPLE__)
    return 2;
#elif defined(_WIN32)
    return 3;
#else
    return 0;
#endif
}

int32_t r4_sys_arch_id(void) {
#if defined(__x86_64__) || defined(_M_X64)
    return 1;
#elif defined(__aarch64__) || defined(_M_ARM64)
    return 2;
#else
    return 0;
#endif
}

int32_t r4_sys_list_dir(int32_t dir_h) {
    size_t dlen = 0;
    char *dir = r4sb_handle_to_cstr(dir_h, &dlen);
    if (!dir || dlen == 0) {
        free(dir);
        return -1;
    }

    R4SbStrList names;
    names.items = NULL;
    names.count = 0;
    names.cap = 0;

#if defined(_WIN32)
    size_t pat_len = dlen + 3U;
    char *pattern = (char *)malloc(pat_len);
    if (!pattern) {
        free(dir);
        r4sb_trap_fatal();
    }
    memcpy(pattern, dir, dlen);
    char last = dir[dlen - 1];
    if (last == '\\' || last == '/') {
        pattern[dlen] = '*';
        pattern[dlen + 1] = '\0';
    } else {
        pattern[dlen] = '\\';
        pattern[dlen + 1] = '*';
        pattern[dlen + 2] = '\0';
    }
    WIN32_FIND_DATAA fd;
    HANDLE fh = FindFirstFileA(pattern, &fd);
    free(pattern);
    free(dir);
    if (fh == INVALID_HANDLE_VALUE) {
        return -1;
    }
    do {
        const char *name = fd.cFileName;
        if (strcmp(name, ".") == 0 || strcmp(name, "..") == 0) continue;
        r4sb_strlist_push_copy(&names, name, strlen(name));
    } while (FindNextFileA(fh, &fd));
    FindClose(fh);
#else
    DIR *dp = opendir(dir);
    free(dir);
    if (!dp) {
        return -1;
    }
    struct dirent *ent;
    while ((ent = readdir(dp)) != NULL) {
        const char *name = ent->d_name;
        if (strcmp(name, ".") == 0 || strcmp(name, "..") == 0) continue;
        r4sb_strlist_push_copy(&names, name, strlen(name));
    }
    closedir(dp);
#endif

    if (names.count == 0) {
        r4sb_strlist_free(&names);
        return r4_alloc(0);
    }

    qsort(names.items, names.count, sizeof(char *), r4sb_cmp_cstr_ptr);

    size_t total = names.count - 1U;
    for (size_t i = 0; i < names.count; i++) {
        size_t nl = strlen(names.items[i]);
        if (nl > R4SB_MAX_OUT_CAP || total > R4SB_MAX_OUT_CAP - nl) {
            r4sb_strlist_free(&names);
            return -1;
        }
        total += nl;
    }

    int32_t out_h = r4_alloc((int32_t)total);
    size_t pos = 0;
    for (size_t i = 0; i < names.count; i++) {
        if (i > 0) {
            (void)r4_set8(out_h, (int32_t)pos, '\n');
            pos++;
        }
        const char *s = names.items[i];
        size_t nl = strlen(s);
        for (size_t j = 0; j < nl; j++) {
            (void)r4_set8(out_h, (int32_t)pos, (int32_t)(uint8_t)s[j]);
            pos++;
        }
    }
    r4sb_strlist_free(&names);
    return out_h;
}

int32_t r4_sys_stat_size(int32_t path_h) {
    size_t plen = 0;
    char *path = r4sb_handle_to_cstr(path_h, &plen);
    if (!path || plen == 0) {
        free(path);
        return -1;
    }
#if defined(_WIN32)
    struct _stat64 st;
    int ok = (_stat64(path, &st) == 0);
    free(path);
    if (!ok || st.st_size < 0) return -1;
    return r4sb_clamp_u64_to_i32((uint64_t)st.st_size);
#else
    struct stat st;
    int ok = (stat(path, &st) == 0);
    free(path);
    if (!ok || st.st_size < 0) return -1;
    return r4sb_clamp_u64_to_i32((uint64_t)st.st_size);
#endif
}

int32_t r4_sys_is_dir(int32_t path_h) {
    size_t plen = 0;
    char *path = r4sb_handle_to_cstr(path_h, &plen);
    if (!path || plen == 0) {
        free(path);
        return -1;
    }
#if defined(_WIN32)
    DWORD attr = GetFileAttributesA(path);
    free(path);
    if (attr == INVALID_FILE_ATTRIBUTES) return -1;
    return (attr & FILE_ATTRIBUTE_DIRECTORY) ? 1 : 0;
#else
    struct stat st;
    int ok = (stat(path, &st) == 0);
    free(path);
    if (!ok) return -1;
    return S_ISDIR(st.st_mode) ? 1 : 0;
#endif
}
