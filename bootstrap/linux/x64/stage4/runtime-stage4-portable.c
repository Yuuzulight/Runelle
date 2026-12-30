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
#endif

/* ============================================================================
 * Runelle Stage-4 Portable Multi-OS Safe Systems Runtime
 *
 * Pure C11 portable across:
 *   - Linux x86-64 (gcc/clang, glibc/musl, links libc.so.6 only)
 *   - Linux ARM64  (gcc/clang, AArch64)
 *   - macOS ARM64  (Apple clang, Apple Silicon Mach-O)
 *   - Windows x64  (MSVC cl.exe + Winsock2 ws2_32.lib)
 *
 * Implements the exact same `r4_*` and `runelle_*` FFI surface as
 * `runtime-stage4.c`.
 *
 * Deterministic trap codes:
 *   exit 2: bounds error, invalid/null handle, use-after-free, double-free,
 *           geis contract violation, invalid argument / recursion limit.
 *   exit 3: arithmetic overflow, div-by-zero, INT_MIN / -1, fatal I/O / OOM.
 * ============================================================================
 */

#if defined(_MSC_VER)
#define R4_NORETURN __declspec(noreturn)
#else
#define R4_NORETURN _Noreturn
#endif

static R4_NORETURN void r4_trap_safety(void) {
    _exit(2);
}

static R4_NORETURN void r4_trap_fatal(void) {
    _exit(3);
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
        if (n < 0) return -1;
        if (n == 0) return -1;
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
static int32_t *g_cells = NULL;

static void ensure_cells(void) {
    if (!g_cells) {
        g_cells = (int32_t *)calloc((size_t)R4_CELL_COUNT, sizeof(int32_t));
        if (!g_cells) r4_trap_fatal();
    }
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
    ensure_cells();
    return g_cells[index];
}

int32_t runelle_put(uint32_t index, int32_t value) {
    if (index >= R4_CELL_COUNT) r4_trap_safety();
    ensure_cells();
    g_cells[index] = value;
    return 0;
}

R4_NORETURN void runelle_abort(int32_t status) {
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
 * 2. Generation-Checked Managed Heap & Arena (>= 64 MiB, cap 128 MiB)
 *
 * Handle layout (strictly positive 31-bit signed int32_t):
 *   bits  0..16 (17 bits): slot index in [1 .. 131071]
 *   bits 17..30 (14 bits): generation in [1 .. 16383]
 *   bit  31              : 0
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

int32_t r4_print_h(int32_t h) {
    R4Slot *s = resolve_handle(h);
    if (s->len > 0 && write_all_fd(R4_STDOUT_FD, s->data, (size_t)s->len) != 0) {
        r4_trap_fatal();
    }
    return (int32_t)s->len;
}

int32_t r4_eprint_h(int32_t h) {
    R4Slot *s = resolve_handle(h);
    if (s->len > 0 && write_all_fd(R4_STDERR_FD, s->data, (size_t)s->len) != 0) {
        r4_trap_fatal();
    }
    return (int32_t)s->len;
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
    int fd = r4_fd_open_wo_trunc(path);
    free(path);
    if (fd < 0) return -1;
    int rc = 0;
    if (ds->len > 0) {
        rc = write_all_fd(fd, ds->data, (size_t)ds->len);
    }
    if (r4_fd_close(fd) != 0) rc = -1;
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
 * 4. Portable Loopback TCP Networking FFI (Winsock2 on Windows, POSIX else)
 * ============================================================================
 */

enum { R4_MAX_SOCKS = 1024 };

#if defined(_WIN32)
typedef SOCKET r4_sock_t;
typedef int    r4_socklen_t;
#define R4_INVALID_SOCK INVALID_SOCKET
#define R4_SEND_FLAGS   0

static int g_wsa_ready = 0;

static int r4_net_init(void) {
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

static int r4_net_init(void) {
    return 0;
}

static void r4_sock_close_raw(r4_sock_t fd) {
    (void)close(fd);
}
#endif

static r4_sock_t g_socks[R4_MAX_SOCKS];
static uint8_t   g_sock_used[R4_MAX_SOCKS];

static void r4_sock_configure(r4_sock_t fd) {
#if defined(SO_NOSIGPIPE) && !defined(_WIN32)
    int yes = 1;
    (void)setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, sizeof(yes));
#else
    (void)fd;
#endif
}

static int32_t sock_register(r4_sock_t os_fd) {
    r4_sock_configure(os_fd);
    for (int i = 1; i < R4_MAX_SOCKS; i++) {
        if (!g_sock_used[i]) {
            g_sock_used[i] = 1;
            g_socks[i] = os_fd;
            return (int32_t)i;
        }
    }
    r4_sock_close_raw(os_fd);
    return -1;
}

static r4_sock_t sock_resolve(int32_t s) {
    if (s <= 0 || s >= R4_MAX_SOCKS || !g_sock_used[s]) return R4_INVALID_SOCK;
    return g_socks[s];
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
    R4Slot *ds = resolve_handle(data_h);
    if (fd == R4_INVALID_SOCK) return -1;
    size_t off = 0;
    while (off < (size_t)ds->len) {
        size_t rem = (size_t)ds->len - off;
#if defined(_WIN32)
        int chunk = rem > 16777216U ? 16777216 : (int)rem;
        int n = send(fd, (const char *)(ds->data + off), chunk, R4_SEND_FLAGS);
        if (n <= 0) return -1;
        off += (size_t)n;
#else
        ssize_t n = send(fd, ds->data + off, rem, R4_SEND_FLAGS);
        if (n < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        if (n == 0) return -1;
        off += (size_t)n;
#endif
    }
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
    int32_t h = r4_alloc((int32_t)n);
    if (n > 0) {
        R4Slot *ds = resolve_handle(h);
        memcpy(ds->data, tmp, (size_t)n);
    }
    free(tmp);
    return h;
}

int32_t r4_tcp_close(int32_t s) {
    r4_sock_t fd = sock_resolve(s);
    if (fd == R4_INVALID_SOCK) return -1;
    r4_sock_close_raw(fd);
    g_sock_used[s] = 0;
    g_socks[s] = R4_INVALID_SOCK;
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
extern R4_NORETURN void runelle_start(void) __attribute__((weak));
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
