/*
 * Runelle Stage-4 Dynamic CUDA Driver API Companion Runtime (Pure C11)
 *
 * Dynamically loads NVIDIA CUDA Driver API at runtime with ZERO -lcuda link
 * dependency:
 *   - Linux   : dlopen("libcuda.so.1", RTLD_LAZY)  (NEEDED: [libc.so.6] only)
 *   - Windows : LoadLibraryA("nvcuda.dll")         (MSVC /std:c11 /W4 /WX clean)
 *   - macOS   : unavailable fallback (returns 0 / -1 cleanly; invalid handles exit 2)
 *
 * Compatible with CUDA 12 / 13.0+ via cuDevicePrimaryCtxRetain /
 * cuDevicePrimaryCtxRelease (no deprecated cuCtxCreate_v2 dependency).
 *
 * Interop with runtime-stage4(-portable).o strictly via public helpers:
 *   r4_len, r4_get8, r4_set8, r4_get32, r4_set32
 *
 * Generational handle layout (matching runtime-stage4.c, positive 31-bit i32):
 *   bits  0..16 (17 bits): slot in [1 .. 131071]
 *   bits 17..30 (14 bits): generation in [1 .. 16383]
 *   bit  31              : 0
 *
 * Disjoint slot partitions enforce wrong-kind trapping:
 *   - device buffers  : slots [    1 ..  4096] (max 4096 live device allocations)
 *   - PTX modules     : slots [ 4097 ..  8192] (max 4096 live loaded modules)
 *   - CUDA streams    : slots [ 8193 ..  9216] (max 1024 live streams)
 *   - pinned host RAM : slots [ 9217 .. 10240] (max 1024 live pinned allocations)
 *   - CUDA graphs     : slots [10241 .. 11264] (max 1024 live executable graphs)
 *
 * Exported symbols (31):
 *   r4_cuda_available, r4_cuda_device_name, r4_cuda_compute_cap,
 *   r4_cuda_init, r4_cuda_shutdown, r4_cuda_alloc, r4_cuda_free,
 *   r4_cuda_htod, r4_cuda_dtoh, r4_cuda_load_ptx, r4_cuda_unload_mod,
 *   r4_cuda_launch_q8_matvec, r4_cuda_launch_rmsnorm,
 *   r4_cuda_launch_softmax, r4_cuda_sync,
 *   r4_cuda_stream_create, r4_cuda_stream_sync, r4_cuda_stream_destroy,
 *   r4_cuda_host_alloc_pinned, r4_cuda_host_free_pinned,
 *   r4_cuda_htod_async, r4_cuda_dtoh_async,
 *   r4_cuda_graph_begin_capture, r4_cuda_graph_end_launch, r4_cuda_graph_free,
 *   r4_cuda_ipc_export, r4_cuda_ipc_import, r4_cuda_ipc_close,
 *   r4_cuda_d2d_async, r4_cuda_dev_ptr_lo, r4_cuda_dev_ptr_hi
 *
 * Deterministic trap codes:
 *   exit 2: invalid/0/negative/wrong-gen/wrong-kind handle, UAF, double-free,
 *           double-unload, negative size/offset/dims, OOB htod/dtoh/launch.
 *   exit 3: host OOM or handle table exhaustion.
 */

#if defined(_WIN32)
#ifndef _CRT_SECURE_NO_WARNINGS
#define _CRT_SECURE_NO_WARNINGS
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#else
#if defined(__APPLE__)
#define _DARWIN_C_SOURCE
#else
#define _POSIX_C_SOURCE 200809L
#endif
#include <dlfcn.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#endif

extern int32_t r4_len(int32_t h);
extern int32_t r4_get8(int32_t h, int32_t idx);
extern int32_t r4_set8(int32_t h, int32_t idx, int32_t v);
extern int32_t r4_get32(int32_t h, int32_t idx);
extern int32_t r4_set32(int32_t h, int32_t idx, int32_t v);

#if defined(_MSC_VER)
#define R4CU_NORETURN __declspec(noreturn)
#define R4CU_EXIT(code) _exit(code)
#else
#define R4CU_NORETURN _Noreturn
#define R4CU_EXIT(code) _exit(code)
#endif

static R4CU_NORETURN void r4cu_trap_safety(void) {
    R4CU_EXIT(2);
}

static R4CU_NORETURN void r4cu_trap_fatal(void) {
    R4CU_EXIT(3);
}

/* ============================================================================
 * Minimal CUDA Driver API ABI definitions (matches cuda.h on 64-bit platforms)
 * ============================================================================
 */

typedef int32_t  R4CUresult;
typedef int32_t  R4CUdevice;
typedef uint64_t R4CUdeviceptr;
typedef void    *R4CUcontext;
typedef void    *R4CUmodule;
typedef void    *R4CUfunction;
typedef void    *R4CUstream;
typedef void    *R4CUgraph;
typedef void    *R4CUgraphExec;
typedef void    *R4CUgraphNode;

typedef struct {
    char reserved[64];
} R4CUipcMemHandle;

#if defined(_WIN32)
#define R4CU_API __stdcall
#else
#define R4CU_API
#endif

enum {
    R4CU_SUCCESS = 0,
    R4CU_ATTR_CC_MAJOR = 75,
    R4CU_ATTR_CC_MINOR = 76,
    R4CU_IPC_MEM_LAZY_ENABLE_PEER_ACCESS = 0x1U
};

typedef R4CUresult (R4CU_API *PFN_cuInit)(uint32_t flags);
typedef R4CUresult (R4CU_API *PFN_cuDeviceGetCount)(int32_t *count);
typedef R4CUresult (R4CU_API *PFN_cuDeviceGet)(R4CUdevice *dev, int32_t ordinal);
typedef R4CUresult (R4CU_API *PFN_cuDeviceGetName)(char *name, int32_t len, R4CUdevice dev);
typedef R4CUresult (R4CU_API *PFN_cuDeviceGetAttribute)(int32_t *pi, int32_t attrib, R4CUdevice dev);
typedef R4CUresult (R4CU_API *PFN_cuDevicePrimaryCtxRetain)(R4CUcontext *pctx, R4CUdevice dev);
typedef R4CUresult (R4CU_API *PFN_cuDevicePrimaryCtxRelease)(R4CUdevice dev);
typedef R4CUresult (R4CU_API *PFN_cuCtxSetCurrent)(R4CUcontext ctx);
typedef R4CUresult (R4CU_API *PFN_cuCtxSynchronize)(void);
typedef R4CUresult (R4CU_API *PFN_cuMemAlloc)(R4CUdeviceptr *dptr, size_t bytesize);
typedef R4CUresult (R4CU_API *PFN_cuMemFree)(R4CUdeviceptr dptr);
typedef R4CUresult (R4CU_API *PFN_cuMemcpyHtoD)(R4CUdeviceptr dst, const void *src, size_t byte_count);
typedef R4CUresult (R4CU_API *PFN_cuMemcpyDtoH)(void *dst, R4CUdeviceptr src, size_t byte_count);
typedef R4CUresult (R4CU_API *PFN_cuModuleLoadData)(R4CUmodule *mod, const void *image);
typedef R4CUresult (R4CU_API *PFN_cuModuleUnload)(R4CUmodule mod);
typedef R4CUresult (R4CU_API *PFN_cuModuleGetFunction)(R4CUfunction *hfunc, R4CUmodule mod, const char *name);
typedef R4CUresult (R4CU_API *PFN_cuLaunchKernel)(
    R4CUfunction f,
    uint32_t grid_dim_x, uint32_t grid_dim_y, uint32_t grid_dim_z,
    uint32_t block_dim_x, uint32_t block_dim_y, uint32_t block_dim_z,
    uint32_t shared_mem_bytes,
    R4CUstream hstream,
    void **kernel_params,
    void **extra
);
typedef R4CUresult (R4CU_API *PFN_cuStreamCreate)(R4CUstream *ph_stream, uint32_t flags);
typedef R4CUresult (R4CU_API *PFN_cuStreamSynchronize)(R4CUstream hstream);
typedef R4CUresult (R4CU_API *PFN_cuStreamDestroy)(R4CUstream hstream);
typedef R4CUresult (R4CU_API *PFN_cuMemHostAlloc)(void **pp, size_t bytesize, uint32_t flags);
typedef R4CUresult (R4CU_API *PFN_cuMemFreeHost)(void *p);
typedef R4CUresult (R4CU_API *PFN_cuMemcpyHtoDAsync)(R4CUdeviceptr dst, const void *src, size_t byte_count, R4CUstream hstream);
typedef R4CUresult (R4CU_API *PFN_cuMemcpyDtoHAsync)(void *dst, R4CUdeviceptr src, size_t byte_count, R4CUstream hstream);
typedef R4CUresult (R4CU_API *PFN_cuMemcpyDtoDAsync)(R4CUdeviceptr dst, R4CUdeviceptr src, size_t byte_count, R4CUstream hstream);
typedef R4CUresult (R4CU_API *PFN_cuIpcGetMemHandle)(R4CUipcMemHandle *p_handle, R4CUdeviceptr dptr);
typedef R4CUresult (R4CU_API *PFN_cuIpcOpenMemHandle)(R4CUdeviceptr *pdptr, R4CUipcMemHandle handle, uint32_t flags);
typedef R4CUresult (R4CU_API *PFN_cuIpcCloseMemHandle)(R4CUdeviceptr dptr);
typedef R4CUresult (R4CU_API *PFN_cuStreamBeginCapture)(R4CUstream hstream, uint32_t mode);
typedef R4CUresult (R4CU_API *PFN_cuStreamEndCapture)(R4CUstream hstream, R4CUgraph *ph_graph);
typedef R4CUresult (R4CU_API *PFN_cuGraphInstantiateWithFlags)(R4CUgraphExec *ph_graph_exec, R4CUgraph h_graph, uint64_t flags);
typedef R4CUresult (R4CU_API *PFN_cuGraphInstantiateV2)(
    R4CUgraphExec *ph_graph_exec,
    R4CUgraph h_graph,
    R4CUgraphNode *ph_error_node,
    char *log_buffer,
    size_t buffer_size
);
typedef R4CUresult (R4CU_API *PFN_cuGraphLaunch)(R4CUgraphExec h_graph_exec, R4CUstream hstream);
typedef R4CUresult (R4CU_API *PFN_cuGraphExecDestroy)(R4CUgraphExec h_graph_exec);
typedef R4CUresult (R4CU_API *PFN_cuGraphDestroy)(R4CUgraph h_graph);

typedef struct {
    void *lib;
    int32_t probed;
    int32_t loaded;
    int32_t initialized;
    R4CUdevice active_dev;
    R4CUcontext active_ctx;

    PFN_cuInit                      p_cuInit;
    PFN_cuDeviceGetCount            p_cuDeviceGetCount;
    PFN_cuDeviceGet                 p_cuDeviceGet;
    PFN_cuDeviceGetName             p_cuDeviceGetName;
    PFN_cuDeviceGetAttribute        p_cuDeviceGetAttribute;
    PFN_cuDevicePrimaryCtxRetain    p_cuDevicePrimaryCtxRetain;
    PFN_cuDevicePrimaryCtxRelease   p_cuDevicePrimaryCtxRelease;
    PFN_cuCtxSetCurrent             p_cuCtxSetCurrent;
    PFN_cuCtxSynchronize            p_cuCtxSynchronize;
    PFN_cuMemAlloc                  p_cuMemAlloc;
    PFN_cuMemFree                   p_cuMemFree;
    PFN_cuMemcpyHtoD                p_cuMemcpyHtoD;
    PFN_cuMemcpyDtoH                p_cuMemcpyDtoH;
    PFN_cuModuleLoadData            p_cuModuleLoadData;
    PFN_cuModuleUnload              p_cuModuleUnload;
    PFN_cuModuleGetFunction         p_cuModuleGetFunction;
    PFN_cuLaunchKernel              p_cuLaunchKernel;

    /* Optional CUDA 12/13.0+ async streams, pinned RAM, IPC, and Graphs */
    PFN_cuStreamCreate              p_cuStreamCreate;
    PFN_cuStreamSynchronize         p_cuStreamSynchronize;
    PFN_cuStreamDestroy             p_cuStreamDestroy;
    PFN_cuMemHostAlloc              p_cuMemHostAlloc;
    PFN_cuMemFreeHost               p_cuMemFreeHost;
    PFN_cuMemcpyHtoDAsync           p_cuMemcpyHtoDAsync;
    PFN_cuMemcpyDtoHAsync           p_cuMemcpyDtoHAsync;
    PFN_cuMemcpyDtoDAsync           p_cuMemcpyDtoDAsync;
    PFN_cuIpcGetMemHandle           p_cuIpcGetMemHandle;
    PFN_cuIpcOpenMemHandle          p_cuIpcOpenMemHandle;
    PFN_cuIpcCloseMemHandle         p_cuIpcCloseMemHandle;
    PFN_cuStreamBeginCapture        p_cuStreamBeginCapture;
    PFN_cuStreamEndCapture          p_cuStreamEndCapture;
    PFN_cuGraphInstantiateWithFlags p_cuGraphInstantiateWithFlags;
    PFN_cuGraphInstantiateV2        p_cuGraphInstantiateV2;
    PFN_cuGraphLaunch               p_cuGraphLaunch;
    PFN_cuGraphExecDestroy          p_cuGraphExecDestroy;
    PFN_cuGraphDestroy              p_cuGraphDestroy;
} R4CudaState;

static R4CudaState g_cu;

/* ============================================================================
 * Generational Handle Tables (disjoint partitions)
 * ============================================================================
 */

enum {
    R4CU_SLOT_BITS = 17,
    R4CU_SLOT_MASK = (1U << R4CU_SLOT_BITS) - 1U,
    R4CU_GEN_MAX   = 16383U,

    R4CU_BUF_BASE    = 1U,
    R4CU_BUF_COUNT   = 4096U,

    R4CU_MOD_BASE    = 4097U,
    R4CU_MOD_COUNT   = 4096U,

    R4CU_STR_BASE    = 8193U,
    R4CU_STR_COUNT   = 1024U,

    R4CU_PIN_BASE    = 9217U,
    R4CU_PIN_COUNT   = 1024U,

    R4CU_GRP_BASE    = 10241U,
    R4CU_GRP_COUNT   = 1024U,

    R4CU_MAX_ALLOC_BYTES = 536870912U, /* 512 MiB cap */
    R4CU_MAX_PTX_BYTES   = 16777216U,  /* 16 MiB PTX source cap */
    R4CU_THREADS_PER_BLK = 64U
};

typedef struct {
    R4CUdeviceptr dptr;
    uint32_t size;
    uint16_t gen;
    uint8_t  alive;
    uint8_t  is_ipc;
} R4CuBufSlot;

typedef struct {
    R4CUmodule   mod;
    R4CUfunction fn_q8_matvec;
    R4CUfunction fn_rmsnorm;
    R4CUfunction fn_softmax;
    uint8_t      tried_q8;
    uint8_t      tried_rms;
    uint8_t      tried_sm;
    uint16_t     gen;
    uint8_t      alive;
} R4CuModSlot;

typedef struct {
    R4CUstream stream;
    uint16_t   gen;
    uint8_t    alive;
    uint8_t    capturing;
} R4CuStreamSlot;

typedef struct {
    void    *host_ptr;
    uint32_t size;
    uint16_t gen;
    uint8_t  alive;
} R4CuPinSlot;

typedef struct {
    R4CUgraph     graph;
    R4CUgraphExec exec;
    uint16_t      gen;
    uint8_t       alive;
} R4CuGraphSlot;

static R4CuBufSlot g_bufs[R4CU_BUF_COUNT];
static uint32_t    g_buf_free_q[R4CU_BUF_COUNT];
static uint32_t    g_buf_free_head = 0;
static uint32_t    g_buf_free_tail = 0;
static uint32_t    g_buf_free_cnt = 0;
static uint32_t    g_buf_next = 0;

static R4CuModSlot g_mods[R4CU_MOD_COUNT];
static uint32_t    g_mod_free_q[R4CU_MOD_COUNT];
static uint32_t    g_mod_free_head = 0;
static uint32_t    g_mod_free_tail = 0;
static uint32_t    g_mod_free_cnt = 0;
static uint32_t    g_mod_next = 0;

static R4CuStreamSlot g_streams[R4CU_STR_COUNT];
static uint32_t       g_str_free_q[R4CU_STR_COUNT];
static uint32_t       g_str_free_head = 0;
static uint32_t       g_str_free_tail = 0;
static uint32_t       g_str_free_cnt = 0;
static uint32_t       g_str_next = 0;

static R4CuPinSlot g_pins[R4CU_PIN_COUNT];
static uint32_t    g_pin_free_q[R4CU_PIN_COUNT];
static uint32_t    g_pin_free_head = 0;
static uint32_t    g_pin_free_tail = 0;
static uint32_t    g_pin_free_cnt = 0;
static uint32_t    g_pin_next = 0;

static R4CuGraphSlot g_graphs[R4CU_GRP_COUNT];
static uint32_t      g_grp_free_q[R4CU_GRP_COUNT];
static uint32_t      g_grp_free_head = 0;
static uint32_t      g_grp_free_tail = 0;
static uint32_t      g_grp_free_cnt = 0;
static uint32_t      g_grp_next = 0;

static int32_t r4cu_make_handle(uint32_t slot, uint16_t gen) {
    return (int32_t)(((uint32_t)gen << R4CU_SLOT_BITS) | slot);
}

static uint16_t r4cu_next_gen(uint16_t gen) {
    return (gen == 0 || gen >= R4CU_GEN_MAX) ? 1U : (uint16_t)(gen + 1U);
}

static R4CuBufSlot *r4cu_resolve_buf(int32_t h) {
    if (h <= 0) r4cu_trap_safety();
    uint32_t uh = (uint32_t)h;
    uint32_t slot = uh & R4CU_SLOT_MASK;
    uint32_t gen = uh >> R4CU_SLOT_BITS;
    if (slot < R4CU_BUF_BASE || slot >= R4CU_BUF_BASE + R4CU_BUF_COUNT) {
        r4cu_trap_safety();
    }
    if (gen == 0 || gen > R4CU_GEN_MAX) r4cu_trap_safety();
    uint32_t idx = slot - R4CU_BUF_BASE;
    if (idx >= g_buf_next) r4cu_trap_safety();
    R4CuBufSlot *s = &g_bufs[idx];
    if (!s->alive || (uint32_t)s->gen != gen) r4cu_trap_safety();
    return s;
}

static R4CuModSlot *r4cu_resolve_mod(int32_t h) {
    if (h <= 0) r4cu_trap_safety();
    uint32_t uh = (uint32_t)h;
    uint32_t slot = uh & R4CU_SLOT_MASK;
    uint32_t gen = uh >> R4CU_SLOT_BITS;
    if (slot < R4CU_MOD_BASE || slot >= R4CU_MOD_BASE + R4CU_MOD_COUNT) {
        r4cu_trap_safety();
    }
    if (gen == 0 || gen > R4CU_GEN_MAX) r4cu_trap_safety();
    uint32_t idx = slot - R4CU_MOD_BASE;
    if (idx >= g_mod_next) r4cu_trap_safety();
    R4CuModSlot *s = &g_mods[idx];
    if (!s->alive || (uint32_t)s->gen != gen) r4cu_trap_safety();
    return s;
}

static int32_t r4cu_alloc_buf_slot(R4CUdeviceptr dptr, uint32_t size) {
    uint32_t idx = 0;
    if (g_buf_free_cnt > 0) {
        idx = g_buf_free_q[g_buf_free_head];
        g_buf_free_head = (g_buf_free_head + 1U) % R4CU_BUF_COUNT;
        g_buf_free_cnt--;
    } else {
        if (g_buf_next >= R4CU_BUF_COUNT) r4cu_trap_fatal();
        idx = g_buf_next++;
        g_bufs[idx].gen = 1U;
    }
    R4CuBufSlot *s = &g_bufs[idx];
    if (s->gen == 0) s->gen = 1U;
    s->dptr = dptr;
    s->size = size;
    s->alive = 1U;
    s->is_ipc = 0U;
    return r4cu_make_handle(R4CU_BUF_BASE + idx, s->gen);
}

static void r4cu_release_buf_slot(uint32_t idx) {
    R4CuBufSlot *s = &g_bufs[idx];
    s->dptr = 0;
    s->size = 0;
    s->alive = 0;
    s->is_ipc = 0U;
    s->gen = r4cu_next_gen(s->gen);
    g_buf_free_q[g_buf_free_tail] = idx;
    g_buf_free_tail = (g_buf_free_tail + 1U) % R4CU_BUF_COUNT;
    g_buf_free_cnt++;
}

static int32_t r4cu_alloc_mod_slot(R4CUmodule mod) {
    uint32_t idx = 0;
    if (g_mod_free_cnt > 0) {
        idx = g_mod_free_q[g_mod_free_head];
        g_mod_free_head = (g_mod_free_head + 1U) % R4CU_MOD_COUNT;
        g_mod_free_cnt--;
    } else {
        if (g_mod_next >= R4CU_MOD_COUNT) r4cu_trap_fatal();
        idx = g_mod_next++;
        g_mods[idx].gen = 1U;
    }
    R4CuModSlot *s = &g_mods[idx];
    if (s->gen == 0) s->gen = 1U;
    s->mod = mod;
    s->fn_q8_matvec = NULL;
    s->fn_rmsnorm = NULL;
    s->fn_softmax = NULL;
    s->tried_q8 = 0;
    s->tried_rms = 0;
    s->tried_sm = 0;
    s->alive = 1U;
    return r4cu_make_handle(R4CU_MOD_BASE + idx, s->gen);
}

static void r4cu_release_mod_slot(uint32_t idx) {
    R4CuModSlot *s = &g_mods[idx];
    s->mod = NULL;
    s->fn_q8_matvec = NULL;
    s->fn_rmsnorm = NULL;
    s->fn_softmax = NULL;
    s->tried_q8 = 0;
    s->tried_rms = 0;
    s->tried_sm = 0;
    s->alive = 0;
    s->gen = r4cu_next_gen(s->gen);
    g_mod_free_q[g_mod_free_tail] = idx;
    g_mod_free_tail = (g_mod_free_tail + 1U) % R4CU_MOD_COUNT;
    g_mod_free_cnt++;
}

static R4CuStreamSlot *r4cu_resolve_stream(int32_t h) {
    if (h <= 0) r4cu_trap_safety();
    uint32_t uh = (uint32_t)h;
    uint32_t slot = uh & R4CU_SLOT_MASK;
    uint32_t gen = uh >> R4CU_SLOT_BITS;
    if (slot < R4CU_STR_BASE || slot >= R4CU_STR_BASE + R4CU_STR_COUNT) {
        r4cu_trap_safety();
    }
    if (gen == 0 || gen > R4CU_GEN_MAX) r4cu_trap_safety();
    uint32_t idx = slot - R4CU_STR_BASE;
    if (idx >= g_str_next) r4cu_trap_safety();
    R4CuStreamSlot *s = &g_streams[idx];
    if (!s->alive || (uint32_t)s->gen != gen) r4cu_trap_safety();
    return s;
}

static int32_t r4cu_alloc_stream_slot(R4CUstream stream) {
    uint32_t idx = 0;
    if (g_str_free_cnt > 0) {
        idx = g_str_free_q[g_str_free_head];
        g_str_free_head = (g_str_free_head + 1U) % R4CU_STR_COUNT;
        g_str_free_cnt--;
    } else {
        if (g_str_next >= R4CU_STR_COUNT) r4cu_trap_fatal();
        idx = g_str_next++;
        g_streams[idx].gen = 1U;
    }
    R4CuStreamSlot *s = &g_streams[idx];
    if (s->gen == 0) s->gen = 1U;
    s->stream = stream;
    s->capturing = 0;
    s->alive = 1U;
    return r4cu_make_handle(R4CU_STR_BASE + idx, s->gen);
}

static void r4cu_release_stream_slot(uint32_t idx) {
    R4CuStreamSlot *s = &g_streams[idx];
    s->stream = NULL;
    s->capturing = 0;
    s->alive = 0;
    s->gen = r4cu_next_gen(s->gen);
    g_str_free_q[g_str_free_tail] = idx;
    g_str_free_tail = (g_str_free_tail + 1U) % R4CU_STR_COUNT;
    g_str_free_cnt++;
}

static R4CuPinSlot *r4cu_resolve_pin(int32_t h) {
    if (h <= 0) r4cu_trap_safety();
    uint32_t uh = (uint32_t)h;
    uint32_t slot = uh & R4CU_SLOT_MASK;
    uint32_t gen = uh >> R4CU_SLOT_BITS;
    if (slot < R4CU_PIN_BASE || slot >= R4CU_PIN_BASE + R4CU_PIN_COUNT) {
        r4cu_trap_safety();
    }
    if (gen == 0 || gen > R4CU_GEN_MAX) r4cu_trap_safety();
    uint32_t idx = slot - R4CU_PIN_BASE;
    if (idx >= g_pin_next) r4cu_trap_safety();
    R4CuPinSlot *s = &g_pins[idx];
    if (!s->alive || (uint32_t)s->gen != gen) r4cu_trap_safety();
    return s;
}

static int32_t r4cu_alloc_pin_slot(void *host_ptr, uint32_t size) {
    uint32_t idx = 0;
    if (g_pin_free_cnt > 0) {
        idx = g_pin_free_q[g_pin_free_head];
        g_pin_free_head = (g_pin_free_head + 1U) % R4CU_PIN_COUNT;
        g_pin_free_cnt--;
    } else {
        if (g_pin_next >= R4CU_PIN_COUNT) r4cu_trap_fatal();
        idx = g_pin_next++;
        g_pins[idx].gen = 1U;
    }
    R4CuPinSlot *s = &g_pins[idx];
    if (s->gen == 0) s->gen = 1U;
    s->host_ptr = host_ptr;
    s->size = size;
    s->alive = 1U;
    return r4cu_make_handle(R4CU_PIN_BASE + idx, s->gen);
}

static void r4cu_release_pin_slot(uint32_t idx) {
    R4CuPinSlot *s = &g_pins[idx];
    s->host_ptr = NULL;
    s->size = 0;
    s->alive = 0;
    s->gen = r4cu_next_gen(s->gen);
    g_pin_free_q[g_pin_free_tail] = idx;
    g_pin_free_tail = (g_pin_free_tail + 1U) % R4CU_PIN_COUNT;
    g_pin_free_cnt++;
}

static R4CuGraphSlot *r4cu_resolve_graph(int32_t h) {
    if (h <= 0) r4cu_trap_safety();
    uint32_t uh = (uint32_t)h;
    uint32_t slot = uh & R4CU_SLOT_MASK;
    uint32_t gen = uh >> R4CU_SLOT_BITS;
    if (slot < R4CU_GRP_BASE || slot >= R4CU_GRP_BASE + R4CU_GRP_COUNT) {
        r4cu_trap_safety();
    }
    if (gen == 0 || gen > R4CU_GEN_MAX) r4cu_trap_safety();
    uint32_t idx = slot - R4CU_GRP_BASE;
    if (idx >= g_grp_next) r4cu_trap_safety();
    R4CuGraphSlot *s = &g_graphs[idx];
    if (!s->alive || (uint32_t)s->gen != gen) r4cu_trap_safety();
    return s;
}

static int32_t r4cu_alloc_graph_slot(R4CUgraph graph, R4CUgraphExec exec) {
    uint32_t idx = 0;
    if (g_grp_free_cnt > 0) {
        idx = g_grp_free_q[g_grp_free_head];
        g_grp_free_head = (g_grp_free_head + 1U) % R4CU_GRP_COUNT;
        g_grp_free_cnt--;
    } else {
        if (g_grp_next >= R4CU_GRP_COUNT) r4cu_trap_fatal();
        idx = g_grp_next++;
        g_graphs[idx].gen = 1U;
    }
    R4CuGraphSlot *s = &g_graphs[idx];
    if (s->gen == 0) s->gen = 1U;
    s->graph = graph;
    s->exec = exec;
    s->alive = 1U;
    return r4cu_make_handle(R4CU_GRP_BASE + idx, s->gen);
}

static void r4cu_release_graph_slot(uint32_t idx) {
    R4CuGraphSlot *s = &g_graphs[idx];
    s->graph = NULL;
    s->exec = NULL;
    s->alive = 0;
    s->gen = r4cu_next_gen(s->gen);
    g_grp_free_q[g_grp_free_tail] = idx;
    g_grp_free_tail = (g_grp_free_tail + 1U) % R4CU_GRP_COUNT;
    g_grp_free_cnt++;
}

/* ============================================================================
 * Dynamic Library Loader (zero -lcuda link dependency)
 * ============================================================================
 */

static void *r4cu_load_sym(const char *name) {
#if defined(_WIN32)
    FARPROC proc = GetProcAddress((HMODULE)g_cu.lib, name);
    void *ptr = NULL;
    memcpy(&ptr, &proc, sizeof(ptr));
    return ptr;
#elif defined(__APPLE__)
    (void)name;
    return NULL;
#else
    return dlsym(g_cu.lib, name);
#endif
}

static void *r4cu_load_sym_fallback(const char *primary, const char *fallback) {
    void *ptr = r4cu_load_sym(primary);
    if (!ptr && fallback) ptr = r4cu_load_sym(fallback);
    return ptr;
}

static void r4cu_close_lib(void) {
#if defined(_WIN32)
    if (g_cu.lib) (void)FreeLibrary((HMODULE)g_cu.lib);
#elif !defined(__APPLE__)
    if (g_cu.lib) (void)dlclose(g_cu.lib);
#endif
    g_cu.lib = NULL;
}

#define R4CU_BIND(field, sym, alt)                                            \
    do {                                                                      \
        void *r4cu_tmp_sym_ = r4cu_load_sym_fallback((sym), (alt));           \
        if (!r4cu_tmp_sym_) {                                                 \
            r4cu_close_lib();                                                 \
            return 0;                                                         \
        }                                                                     \
        memcpy(&(g_cu.field), &r4cu_tmp_sym_, sizeof(g_cu.field));            \
    } while (0)

static int32_t r4cu_ensure_loaded(void) {
    if (g_cu.probed) return g_cu.loaded;
    g_cu.probed = 1;
    g_cu.loaded = 0;

#if defined(_WIN32)
    g_cu.lib = (void *)LoadLibraryA("nvcuda.dll");
#elif defined(__APPLE__)
    g_cu.lib = NULL;
#else
    g_cu.lib = dlopen("libcuda.so.1", RTLD_LAZY);
#endif
    if (!g_cu.lib) return 0;

    R4CU_BIND(p_cuInit,                    "cuInit",                    NULL);
    R4CU_BIND(p_cuDeviceGetCount,          "cuDeviceGetCount",          NULL);
    R4CU_BIND(p_cuDeviceGet,               "cuDeviceGet",               NULL);
    R4CU_BIND(p_cuDeviceGetName,           "cuDeviceGetName",           NULL);
    R4CU_BIND(p_cuDeviceGetAttribute,      "cuDeviceGetAttribute",      NULL);
    R4CU_BIND(p_cuDevicePrimaryCtxRetain,  "cuDevicePrimaryCtxRetain",  NULL);
    R4CU_BIND(p_cuDevicePrimaryCtxRelease, "cuDevicePrimaryCtxRelease", NULL);
    R4CU_BIND(p_cuCtxSetCurrent,           "cuCtxSetCurrent",           NULL);
    R4CU_BIND(p_cuCtxSynchronize,          "cuCtxSynchronize",          NULL);
    R4CU_BIND(p_cuMemAlloc,                "cuMemAlloc_v2",             "cuMemAlloc");
    R4CU_BIND(p_cuMemFree,                 "cuMemFree_v2",              "cuMemFree");
    R4CU_BIND(p_cuMemcpyHtoD,              "cuMemcpyHtoD_v2",           "cuMemcpyHtoD");
    R4CU_BIND(p_cuMemcpyDtoH,              "cuMemcpyDtoH_v2",           "cuMemcpyDtoH");
    R4CU_BIND(p_cuModuleLoadData,          "cuModuleLoadData",          NULL);
    R4CU_BIND(p_cuModuleUnload,            "cuModuleUnload",            NULL);
    R4CU_BIND(p_cuModuleGetFunction,       "cuModuleGetFunction",       NULL);
    R4CU_BIND(p_cuLaunchKernel,            "cuLaunchKernel",            NULL);

#define R4CU_BIND_OPT(field, sym, alt)                                        \
    do {                                                                      \
        void *r4cu_tmp_opt_ = r4cu_load_sym_fallback((sym), (alt));           \
        if (r4cu_tmp_opt_) {                                                  \
            memcpy(&(g_cu.field), &r4cu_tmp_opt_, sizeof(g_cu.field));        \
        }                                                                     \
    } while (0)

    /* Optional CUDA 12/13.0+ async streams, pinned RAM, and CUDA Graphs */
    R4CU_BIND_OPT(p_cuStreamCreate,              "cuStreamCreate",              NULL);
    R4CU_BIND_OPT(p_cuStreamSynchronize,         "cuStreamSynchronize",         NULL);
    R4CU_BIND_OPT(p_cuStreamDestroy,             "cuStreamDestroy_v2",          "cuStreamDestroy");
    R4CU_BIND_OPT(p_cuMemHostAlloc,              "cuMemHostAlloc",              NULL);
    R4CU_BIND_OPT(p_cuMemFreeHost,               "cuMemFreeHost",               NULL);
    R4CU_BIND_OPT(p_cuMemcpyHtoDAsync,           "cuMemcpyHtoDAsync_v2",        "cuMemcpyHtoDAsync");
    R4CU_BIND_OPT(p_cuMemcpyDtoHAsync,           "cuMemcpyDtoHAsync_v2",        "cuMemcpyDtoHAsync");
    R4CU_BIND_OPT(p_cuMemcpyDtoDAsync,           "cuMemcpyDtoDAsync_v2",        "cuMemcpyDtoDAsync");
    R4CU_BIND_OPT(p_cuIpcGetMemHandle,           "cuIpcGetMemHandle",           NULL);
    R4CU_BIND_OPT(p_cuIpcOpenMemHandle,          "cuIpcOpenMemHandle_v2",       "cuIpcOpenMemHandle");
    R4CU_BIND_OPT(p_cuIpcCloseMemHandle,         "cuIpcCloseMemHandle",         NULL);
    R4CU_BIND_OPT(p_cuStreamBeginCapture,        "cuStreamBeginCapture_v2",     "cuStreamBeginCapture");
    R4CU_BIND_OPT(p_cuStreamEndCapture,          "cuStreamEndCapture",          NULL);
    R4CU_BIND_OPT(p_cuGraphInstantiateWithFlags, "cuGraphInstantiateWithFlags", NULL);
    R4CU_BIND_OPT(p_cuGraphInstantiateV2,        "cuGraphInstantiate_v2",       "cuGraphInstantiate");
    R4CU_BIND_OPT(p_cuGraphLaunch,               "cuGraphLaunch",               NULL);
    R4CU_BIND_OPT(p_cuGraphExecDestroy,          "cuGraphExecDestroy",          NULL);
    R4CU_BIND_OPT(p_cuGraphDestroy,              "cuGraphDestroy",              NULL);

#undef R4CU_BIND_OPT

    if (g_cu.p_cuInit(0U) != R4CU_SUCCESS) {
        r4cu_close_lib();
        return 0;
    }
    g_cu.loaded = 1;
    return 1;
}

#undef R4CU_BIND

static void r4cu_copy_from_handle(uint8_t *dst, int32_t src_h, int32_t len) {
    int32_t words = len / 4;
    for (int32_t i = 0; i < words; i++) {
        uint32_t w = (uint32_t)r4_get32(src_h, i);
        memcpy(dst + (size_t)i * 4U, &w, 4U);
    }
    for (int32_t i = words * 4; i < len; i++) {
        dst[i] = (uint8_t)(r4_get8(src_h, i) & 0xff);
    }
}

static void r4cu_copy_to_handle(int32_t dst_h, const uint8_t *src, int32_t len) {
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

static int r4cu_check_mul_le(uint64_t a, uint64_t b, uint64_t elem_size, uint64_t limit) {
    if (a == 0 || b == 0) return 1;
    if (a > UINT64_MAX / b) return 0;
    uint64_t prod = a * b;
    if (prod > UINT64_MAX / elem_size) return 0;
    return (prod * elem_size) <= limit;
}

static R4CUfunction r4cu_get_fn(R4CuModSlot *ms, int kind) {
    const char *name = NULL;
    R4CUfunction *slot_fn = NULL;
    uint8_t *tried = NULL;
    if (kind == 0) {
        name = "runelle_q8_matvec_f32";
        slot_fn = &ms->fn_q8_matvec;
        tried = &ms->tried_q8;
    } else if (kind == 1) {
        name = "runelle_rmsnorm_f32";
        slot_fn = &ms->fn_rmsnorm;
        tried = &ms->tried_rms;
    } else {
        name = "runelle_softmax_f32";
        slot_fn = &ms->fn_softmax;
        tried = &ms->tried_sm;
    }
    if (!*tried) {
        *tried = 1U;
        R4CUfunction fn = NULL;
        if (g_cu.p_cuModuleGetFunction(&fn, ms->mod, name) == R4CU_SUCCESS) {
            *slot_fn = fn;
        }
    }
    return *slot_fn;
}

/* ============================================================================
 * 25 Exported r4_cuda_* Symbols
 * ============================================================================
 */

int32_t r4_cuda_available(void) {
    if (!r4cu_ensure_loaded()) return 0;
    int32_t count = 0;
    if (g_cu.p_cuDeviceGetCount(&count) != R4CU_SUCCESS || count <= 0) {
        return 0;
    }
    return 1;
}

int32_t r4_cuda_device_name(int32_t out_h) {
    int32_t cap = r4_len(out_h);
    if (!r4cu_ensure_loaded()) return -1;
    int32_t count = 0;
    if (g_cu.p_cuDeviceGetCount(&count) != R4CU_SUCCESS || count <= 0) {
        return -1;
    }
    R4CUdevice dev = 0;
    if (g_cu.initialized) {
        dev = g_cu.active_dev;
    } else if (g_cu.p_cuDeviceGet(&dev, 0) != R4CU_SUCCESS) {
        return -1;
    }
    char name[256];
    memset(name, 0, sizeof(name));
    if (g_cu.p_cuDeviceGetName(name, (int32_t)sizeof(name) - 1, dev) != R4CU_SUCCESS) {
        return -1;
    }
    size_t n = strlen(name);
    if (n > (size_t)cap) n = (size_t)cap;
    for (size_t i = 0; i < n; i++) {
        (void)r4_set8(out_h, (int32_t)i, (int32_t)(uint8_t)name[i]);
    }
    return (int32_t)n;
}

int32_t r4_cuda_compute_cap(int32_t device_idx) {
    if (device_idx < 0) r4cu_trap_safety();
    if (!r4cu_ensure_loaded()) return -1;
    int32_t count = 0;
    if (g_cu.p_cuDeviceGetCount(&count) != R4CU_SUCCESS || device_idx >= count) {
        return -1;
    }
    R4CUdevice dev = 0;
    if (g_cu.p_cuDeviceGet(&dev, device_idx) != R4CU_SUCCESS) return -1;
    int32_t major = 0;
    int32_t minor = 0;
    if (g_cu.p_cuDeviceGetAttribute(&major, R4CU_ATTR_CC_MAJOR, dev) != R4CU_SUCCESS) {
        return -1;
    }
    if (g_cu.p_cuDeviceGetAttribute(&minor, R4CU_ATTR_CC_MINOR, dev) != R4CU_SUCCESS) {
        return -1;
    }
    if (major < 0 || minor < 0 || major > 999 || minor > 9) return -1;
    return major * 10 + minor;
}

int32_t r4_cuda_shutdown(void);

int32_t r4_cuda_init(int32_t device_idx) {
    if (device_idx < 0) r4cu_trap_safety();
    if (!r4cu_ensure_loaded()) return -1;
    int32_t count = 0;
    if (g_cu.p_cuDeviceGetCount(&count) != R4CU_SUCCESS || device_idx >= count) {
        return -1;
    }
    R4CUdevice dev = 0;
    if (g_cu.p_cuDeviceGet(&dev, device_idx) != R4CU_SUCCESS) return -1;
    if (g_cu.initialized) {
        if (g_cu.active_dev == dev) {
            (void)g_cu.p_cuCtxSetCurrent(g_cu.active_ctx);
            return 0;
        }
        (void)r4_cuda_shutdown();
    }
    R4CUcontext ctx = NULL;
    if (g_cu.p_cuDevicePrimaryCtxRetain(&ctx, dev) != R4CU_SUCCESS || !ctx) {
        return -1;
    }
    if (g_cu.p_cuCtxSetCurrent(ctx) != R4CU_SUCCESS) {
        (void)g_cu.p_cuDevicePrimaryCtxRelease(dev);
        return -1;
    }
    g_cu.active_dev = dev;
    g_cu.active_ctx = ctx;
    g_cu.initialized = 1;
    return 0;
}

int32_t r4_cuda_shutdown(void) {
    if (g_cu.loaded) {
        for (uint32_t i = 0; i < g_grp_next; i++) {
            if (g_graphs[i].alive) {
                if (g_graphs[i].exec && g_cu.p_cuGraphExecDestroy) {
                    (void)g_cu.p_cuGraphExecDestroy(g_graphs[i].exec);
                }
                if (g_graphs[i].graph && g_cu.p_cuGraphDestroy) {
                    (void)g_cu.p_cuGraphDestroy(g_graphs[i].graph);
                }
                r4cu_release_graph_slot(i);
            }
        }
        for (uint32_t i = 0; i < g_str_next; i++) {
            if (g_streams[i].alive) {
                if (g_streams[i].stream && g_cu.p_cuStreamDestroy) {
                    (void)g_cu.p_cuStreamDestroy(g_streams[i].stream);
                }
                r4cu_release_stream_slot(i);
            }
        }
        for (uint32_t i = 0; i < g_pin_next; i++) {
            if (g_pins[i].alive) {
                if (g_pins[i].host_ptr && g_cu.p_cuMemFreeHost) {
                    (void)g_cu.p_cuMemFreeHost(g_pins[i].host_ptr);
                }
                r4cu_release_pin_slot(i);
            }
        }
        for (uint32_t i = 0; i < g_mod_next; i++) {
            if (g_mods[i].alive) {
                if (g_mods[i].mod) (void)g_cu.p_cuModuleUnload(g_mods[i].mod);
                r4cu_release_mod_slot(i);
            }
        }
        for (uint32_t i = 0; i < g_buf_next; i++) {
            if (g_bufs[i].alive) {
                if (g_bufs[i].dptr) {
                    if (g_bufs[i].is_ipc && g_cu.p_cuIpcCloseMemHandle) {
                        (void)g_cu.p_cuIpcCloseMemHandle(g_bufs[i].dptr);
                    } else if (!g_bufs[i].is_ipc) {
                        (void)g_cu.p_cuMemFree(g_bufs[i].dptr);
                    }
                }
                r4cu_release_buf_slot(i);
            }
        }
        if (g_cu.initialized) {
            (void)g_cu.p_cuCtxSetCurrent(NULL);
            (void)g_cu.p_cuDevicePrimaryCtxRelease(g_cu.active_dev);
        }
    }
    g_cu.active_dev = 0;
    g_cu.active_ctx = NULL;
    g_cu.initialized = 0;
    return 0;
}

int32_t r4_cuda_alloc(int32_t bytes) {
    if (bytes < 0 || (uint32_t)bytes > R4CU_MAX_ALLOC_BYTES) r4cu_trap_safety();
    if (!g_cu.initialized) return -1;
    size_t alloc_bytes = (bytes == 0) ? 1U : (size_t)bytes;
    R4CUdeviceptr dptr = 0;
    if (g_cu.p_cuMemAlloc(&dptr, alloc_bytes) != R4CU_SUCCESS || dptr == 0) {
        return -1;
    }
    return r4cu_alloc_buf_slot(dptr, (uint32_t)bytes);
}

int32_t r4_cuda_free(int32_t buf_h) {
    R4CuBufSlot *s = r4cu_resolve_buf(buf_h);
    uint32_t idx = ((uint32_t)buf_h & R4CU_SLOT_MASK) - R4CU_BUF_BASE;
    if (g_cu.loaded && s->dptr) {
        if (s->is_ipc && g_cu.p_cuIpcCloseMemHandle) {
            (void)g_cu.p_cuIpcCloseMemHandle(s->dptr);
        } else if (!s->is_ipc) {
            (void)g_cu.p_cuMemFree(s->dptr);
        }
    }
    r4cu_release_buf_slot(idx);
    return 0;
}

int32_t r4_cuda_htod(int32_t buf_h, int32_t src_h, int32_t dst_off, int32_t len) {
    R4CuBufSlot *s = r4cu_resolve_buf(buf_h);
    int32_t src_len = r4_len(src_h);
    if (dst_off < 0 || len < 0) r4cu_trap_safety();
    if ((uint64_t)(uint32_t)dst_off + (uint64_t)(uint32_t)len > (uint64_t)s->size) {
        r4cu_trap_safety();
    }
    if ((uint32_t)len > (uint32_t)src_len) r4cu_trap_safety();
    if (len == 0) return 0;
    if (!g_cu.initialized) return -1;
    uint8_t *tmp = (uint8_t *)malloc((size_t)len);
    if (!tmp) r4cu_trap_fatal();
    r4cu_copy_from_handle(tmp, src_h, len);
    R4CUresult rc = g_cu.p_cuMemcpyHtoD(s->dptr + (uint64_t)(uint32_t)dst_off, tmp, (size_t)len);
    free(tmp);
    return (rc == R4CU_SUCCESS) ? 0 : -1;
}

int32_t r4_cuda_dtoh(int32_t buf_h, int32_t dst_h, int32_t src_off, int32_t len) {
    R4CuBufSlot *s = r4cu_resolve_buf(buf_h);
    int32_t dst_len = r4_len(dst_h);
    if (src_off < 0 || len < 0) r4cu_trap_safety();
    if ((uint64_t)(uint32_t)src_off + (uint64_t)(uint32_t)len > (uint64_t)s->size) {
        r4cu_trap_safety();
    }
    if ((uint32_t)len > (uint32_t)dst_len) r4cu_trap_safety();
    if (len == 0) return 0;
    if (!g_cu.initialized) return -1;
    uint8_t *tmp = (uint8_t *)malloc((size_t)len);
    if (!tmp) r4cu_trap_fatal();
    R4CUresult rc = g_cu.p_cuMemcpyDtoH(tmp, s->dptr + (uint64_t)(uint32_t)src_off, (size_t)len);
    if (rc == R4CU_SUCCESS) {
        r4cu_copy_to_handle(dst_h, tmp, len);
    }
    free(tmp);
    return (rc == R4CU_SUCCESS) ? 0 : -1;
}

int32_t r4_cuda_load_ptx(int32_t ptx_src_h) {
    int32_t len = r4_len(ptx_src_h);
    if (len < 0 || (uint32_t)len > R4CU_MAX_PTX_BYTES) r4cu_trap_safety();
    if (!g_cu.initialized || len == 0) return -1;
    char *src = (char *)malloc((size_t)len + 1U);
    if (!src) r4cu_trap_fatal();
    r4cu_copy_from_handle((uint8_t *)src, ptx_src_h, len);
    src[len] = '\0';
    for (int32_t i = 0; i < len; i++) {
        if (src[i] == '\0') {
            free(src);
            return -1;
        }
    }
    R4CUmodule mod = NULL;
    R4CUresult rc = g_cu.p_cuModuleLoadData(&mod, src);
    free(src);
    if (rc != R4CU_SUCCESS || !mod) return -1;
    return r4cu_alloc_mod_slot(mod);
}

int32_t r4_cuda_unload_mod(int32_t mod_h) {
    R4CuModSlot *s = r4cu_resolve_mod(mod_h);
    uint32_t idx = ((uint32_t)mod_h & R4CU_SLOT_MASK) - R4CU_MOD_BASE;
    if (g_cu.loaded && s->mod) {
        (void)g_cu.p_cuModuleUnload(s->mod);
    }
    r4cu_release_mod_slot(idx);
    return 0;
}

int32_t r4_cuda_launch_q8_matvec(
    int32_t mod_h,
    int32_t rows,
    int32_t cols,
    int32_t w_buf,
    int32_t scales_buf,
    int32_t x_buf,
    int32_t out_buf
) {
    R4CuModSlot *ms = r4cu_resolve_mod(mod_h);
    R4CuBufSlot *bw = r4cu_resolve_buf(w_buf);
    R4CuBufSlot *bs = r4cu_resolve_buf(scales_buf);
    R4CuBufSlot *bx = r4cu_resolve_buf(x_buf);
    R4CuBufSlot *bo = r4cu_resolve_buf(out_buf);
    if (rows < 0 || cols < 0) r4cu_trap_safety();
    uint32_t u_rows = (uint32_t)rows;
    uint32_t u_cols = (uint32_t)cols;
    if (!r4cu_check_mul_le(u_rows, u_cols, 1ULL, bw->size)) r4cu_trap_safety();
    if (!r4cu_check_mul_le(u_rows, 1ULL, 4ULL, bs->size)) r4cu_trap_safety();
    if (!r4cu_check_mul_le(u_cols, 1ULL, 4ULL, bx->size)) r4cu_trap_safety();
    if (!r4cu_check_mul_le(u_rows, 1ULL, 16ULL, bo->size)) r4cu_trap_safety();
    if (u_rows == 0) return 0;
    if (!g_cu.initialized) return -1;
    R4CUfunction fn = r4cu_get_fn(ms, 0);
    if (!fn) return -1;
    R4CUdeviceptr dw = bw->dptr;
    R4CUdeviceptr ds = bs->dptr;
    R4CUdeviceptr dx = bx->dptr;
    R4CUdeviceptr dout = bo->dptr;
    void *args[6];
    args[0] = &u_rows;
    args[1] = &u_cols;
    args[2] = &dw;
    args[3] = &ds;
    args[4] = &dx;
    args[5] = &dout;
    uint32_t blocks = (u_rows + R4CU_THREADS_PER_BLK - 1U) / R4CU_THREADS_PER_BLK;
    R4CUresult rc = g_cu.p_cuLaunchKernel(
        fn, blocks, 1U, 1U, R4CU_THREADS_PER_BLK, 1U, 1U, 0U, NULL, args, NULL
    );
    return (rc == R4CU_SUCCESS) ? 0 : -1;
}

int32_t r4_cuda_launch_rmsnorm(
    int32_t mod_h,
    int32_t rows,
    int32_t cols,
    int32_t x_buf,
    int32_t w_buf,
    int32_t eps_bits,
    int32_t out_buf
) {
    R4CuModSlot *ms = r4cu_resolve_mod(mod_h);
    R4CuBufSlot *bx = r4cu_resolve_buf(x_buf);
    R4CuBufSlot *bw = r4cu_resolve_buf(w_buf);
    R4CuBufSlot *bo = r4cu_resolve_buf(out_buf);
    if (rows < 0 || cols < 0) r4cu_trap_safety();
    uint32_t u_rows = (uint32_t)rows;
    uint32_t u_cols = (uint32_t)cols;
    if (!r4cu_check_mul_le(u_rows, u_cols, 4ULL, bx->size)) r4cu_trap_safety();
    if (!r4cu_check_mul_le(u_cols, 1ULL, 4ULL, bw->size)) r4cu_trap_safety();
    if (!r4cu_check_mul_le(u_rows, u_cols, 16ULL, bo->size)) r4cu_trap_safety();
    if (u_rows == 0 || u_cols == 0) return 0;
    if (!g_cu.initialized) return -1;
    R4CUfunction fn = r4cu_get_fn(ms, 1);
    if (!fn) return -1;
    uint32_t u_eps = (uint32_t)eps_bits;
    R4CUdeviceptr dx = bx->dptr;
    R4CUdeviceptr dw = bw->dptr;
    R4CUdeviceptr dout = bo->dptr;
    void *args[6];
    args[0] = &u_rows;
    args[1] = &u_cols;
    args[2] = &dx;
    args[3] = &dw;
    args[4] = &u_eps;
    args[5] = &dout;
    uint32_t blocks = (u_rows + R4CU_THREADS_PER_BLK - 1U) / R4CU_THREADS_PER_BLK;
    R4CUresult rc = g_cu.p_cuLaunchKernel(
        fn, blocks, 1U, 1U, R4CU_THREADS_PER_BLK, 1U, 1U, 0U, NULL, args, NULL
    );
    return (rc == R4CU_SUCCESS) ? 0 : -1;
}

int32_t r4_cuda_launch_softmax(
    int32_t mod_h,
    int32_t rows,
    int32_t cols,
    int32_t x_buf,
    int32_t out_buf
) {
    R4CuModSlot *ms = r4cu_resolve_mod(mod_h);
    R4CuBufSlot *bx = r4cu_resolve_buf(x_buf);
    R4CuBufSlot *bo = r4cu_resolve_buf(out_buf);
    if (rows < 0 || cols < 0) r4cu_trap_safety();
    uint32_t u_rows = (uint32_t)rows;
    uint32_t u_cols = (uint32_t)cols;
    if (!r4cu_check_mul_le(u_rows, u_cols, 4ULL, bx->size)) r4cu_trap_safety();
    if (!r4cu_check_mul_le(u_rows, u_cols, 16ULL, bo->size)) r4cu_trap_safety();
    if (u_rows == 0 || u_cols == 0) return 0;
    if (!g_cu.initialized) return -1;
    R4CUfunction fn = r4cu_get_fn(ms, 2);
    if (!fn) return -1;
    R4CUdeviceptr dx = bx->dptr;
    R4CUdeviceptr dout = bo->dptr;
    void *args[4];
    args[0] = &u_rows;
    args[1] = &u_cols;
    args[2] = &dx;
    args[3] = &dout;
    uint32_t blocks = (u_rows + R4CU_THREADS_PER_BLK - 1U) / R4CU_THREADS_PER_BLK;
    R4CUresult rc = g_cu.p_cuLaunchKernel(
        fn, blocks, 1U, 1U, R4CU_THREADS_PER_BLK, 1U, 1U, 0U, NULL, args, NULL
    );
    return (rc == R4CU_SUCCESS) ? 0 : -1;
}

int32_t r4_cuda_sync(void) {
    if (!g_cu.initialized) return -1;
    return (g_cu.p_cuCtxSynchronize() == R4CU_SUCCESS) ? 0 : -1;
}

int32_t r4_cuda_stream_create(void) {
    if (!g_cu.initialized || !g_cu.p_cuStreamCreate) return -1;
    R4CUstream stream = NULL;
    if (g_cu.p_cuStreamCreate(&stream, 0U) != R4CU_SUCCESS || !stream) {
        return -1;
    }
    return r4cu_alloc_stream_slot(stream);
}

int32_t r4_cuda_stream_sync(int32_t stream_h) {
    R4CuStreamSlot *s = r4cu_resolve_stream(stream_h);
    if (!g_cu.initialized || !g_cu.p_cuStreamSynchronize) return -1;
    return (g_cu.p_cuStreamSynchronize(s->stream) == R4CU_SUCCESS) ? 0 : -1;
}

int32_t r4_cuda_stream_destroy(int32_t stream_h) {
    R4CuStreamSlot *s = r4cu_resolve_stream(stream_h);
    uint32_t idx = ((uint32_t)stream_h & R4CU_SLOT_MASK) - R4CU_STR_BASE;
    if (g_cu.loaded && s->stream && g_cu.p_cuStreamDestroy) {
        (void)g_cu.p_cuStreamDestroy(s->stream);
    }
    r4cu_release_stream_slot(idx);
    return 0;
}

int32_t r4_cuda_host_alloc_pinned(int32_t bytes) {
    if (bytes < 0 || (uint32_t)bytes > R4CU_MAX_ALLOC_BYTES) r4cu_trap_safety();
    if (!g_cu.initialized || !g_cu.p_cuMemHostAlloc) return -1;
    size_t alloc_bytes = (bytes == 0) ? 1U : (size_t)bytes;
    void *ptr = NULL;
    if (g_cu.p_cuMemHostAlloc(&ptr, alloc_bytes, 0U) != R4CU_SUCCESS || !ptr) {
        return -1;
    }
    return r4cu_alloc_pin_slot(ptr, (uint32_t)bytes);
}

int32_t r4_cuda_host_free_pinned(int32_t pin_h) {
    R4CuPinSlot *s = r4cu_resolve_pin(pin_h);
    uint32_t idx = ((uint32_t)pin_h & R4CU_SLOT_MASK) - R4CU_PIN_BASE;
    if (g_cu.loaded && s->host_ptr && g_cu.p_cuMemFreeHost) {
        (void)g_cu.p_cuMemFreeHost(s->host_ptr);
    }
    r4cu_release_pin_slot(idx);
    return 0;
}

int32_t r4_cuda_htod_async(int32_t buf_h, int32_t pin_h, int32_t dst_off, int32_t len, int32_t stream_h) {
    R4CuBufSlot *b = r4cu_resolve_buf(buf_h);
    R4CuPinSlot *p = r4cu_resolve_pin(pin_h);
    R4CuStreamSlot *st = r4cu_resolve_stream(stream_h);
    if (dst_off < 0 || len < 0) r4cu_trap_safety();
    if ((uint64_t)(uint32_t)dst_off + (uint64_t)(uint32_t)len > (uint64_t)b->size) {
        r4cu_trap_safety();
    }
    if ((uint32_t)len > p->size) r4cu_trap_safety();
    if (len == 0) return 0;
    if (!g_cu.initialized || !g_cu.p_cuMemcpyHtoDAsync) return -1;
    R4CUresult rc = g_cu.p_cuMemcpyHtoDAsync(
        b->dptr + (uint64_t)(uint32_t)dst_off, p->host_ptr, (size_t)len, st->stream
    );
    return (rc == R4CU_SUCCESS) ? 0 : -1;
}

int32_t r4_cuda_dtoh_async(int32_t buf_h, int32_t pin_h, int32_t src_off, int32_t len, int32_t stream_h) {
    R4CuBufSlot *b = r4cu_resolve_buf(buf_h);
    R4CuPinSlot *p = r4cu_resolve_pin(pin_h);
    R4CuStreamSlot *st = r4cu_resolve_stream(stream_h);
    if (src_off < 0 || len < 0) r4cu_trap_safety();
    if ((uint64_t)(uint32_t)src_off + (uint64_t)(uint32_t)len > (uint64_t)b->size) {
        r4cu_trap_safety();
    }
    if ((uint32_t)len > p->size) r4cu_trap_safety();
    if (len == 0) return 0;
    if (!g_cu.initialized || !g_cu.p_cuMemcpyDtoHAsync) return -1;
    R4CUresult rc = g_cu.p_cuMemcpyDtoHAsync(
        p->host_ptr, b->dptr + (uint64_t)(uint32_t)src_off, (size_t)len, st->stream
    );
    return (rc == R4CU_SUCCESS) ? 0 : -1;
}

int32_t r4_cuda_graph_begin_capture(int32_t stream_h) {
    R4CuStreamSlot *st = r4cu_resolve_stream(stream_h);
    if (!g_cu.initialized || !g_cu.p_cuStreamBeginCapture) return -1;
    if (st->capturing) return -1;
    /* CU_STREAM_CAPTURE_MODE_GLOBAL = 0 */
    if (g_cu.p_cuStreamBeginCapture(st->stream, 0U) != R4CU_SUCCESS) {
        return -1;
    }
    st->capturing = 1U;
    return 0;
}

int32_t r4_cuda_graph_end_launch(int32_t stream_h) {
    R4CuStreamSlot *st = r4cu_resolve_stream(stream_h);
    if (!g_cu.initialized || !g_cu.p_cuStreamEndCapture || !g_cu.p_cuGraphLaunch) {
        return -1;
    }
    if (!g_cu.p_cuGraphInstantiateWithFlags && !g_cu.p_cuGraphInstantiateV2) {
        return -1;
    }
    if (!st->capturing) return -1;
    st->capturing = 0;

    R4CUgraph graph = NULL;
    if (g_cu.p_cuStreamEndCapture(st->stream, &graph) != R4CU_SUCCESS || !graph) {
        return -1;
    }
    R4CUgraphExec exec = NULL;
    R4CUresult irc;
    if (g_cu.p_cuGraphInstantiateWithFlags) {
        irc = g_cu.p_cuGraphInstantiateWithFlags(&exec, graph, 0ULL);
    } else {
        irc = g_cu.p_cuGraphInstantiateV2(&exec, graph, NULL, NULL, 0U);
    }
    if (irc != R4CU_SUCCESS || !exec) {
        if (g_cu.p_cuGraphDestroy) (void)g_cu.p_cuGraphDestroy(graph);
        return -1;
    }
    if (g_cu.p_cuGraphLaunch(exec, st->stream) != R4CU_SUCCESS) {
        if (g_cu.p_cuGraphExecDestroy) (void)g_cu.p_cuGraphExecDestroy(exec);
        if (g_cu.p_cuGraphDestroy) (void)g_cu.p_cuGraphDestroy(graph);
        return -1;
    }
    return r4cu_alloc_graph_slot(graph, exec);
}

int32_t r4_cuda_graph_free(int32_t graph_h) {
    R4CuGraphSlot *s = r4cu_resolve_graph(graph_h);
    uint32_t idx = ((uint32_t)graph_h & R4CU_SLOT_MASK) - R4CU_GRP_BASE;
    if (g_cu.loaded) {
        if (s->exec && g_cu.p_cuGraphExecDestroy) {
            (void)g_cu.p_cuGraphExecDestroy(s->exec);
        }
        if (s->graph && g_cu.p_cuGraphDestroy) {
            (void)g_cu.p_cuGraphDestroy(s->graph);
        }
    }
    r4cu_release_graph_slot(idx);
    return 0;
}

int32_t r4_cuda_ipc_export(int32_t buf_h, int32_t out64_h) {
    if (!g_cu.initialized || !g_cu.p_cuIpcGetMemHandle) return -1;
    R4CuBufSlot *s = r4cu_resolve_buf(buf_h);
    if (r4_len(out64_h) < 64) return -1;
    R4CUipcMemHandle handle;
    memset(&handle, 0, sizeof(handle));
    if (g_cu.p_cuIpcGetMemHandle(&handle, s->dptr) != R4CU_SUCCESS) {
        return -1;
    }
    r4cu_copy_to_handle(out64_h, (const uint8_t *)handle.reserved, 64);
    return 0;
}

int32_t r4_cuda_ipc_import(int32_t in64_h, int32_t bytes) {
    if (bytes < 0 || (uint32_t)bytes > R4CU_MAX_ALLOC_BYTES) r4cu_trap_safety();
    if (!g_cu.initialized || !g_cu.p_cuIpcOpenMemHandle) return -1;
    if (r4_len(in64_h) < 64) return -1;
    R4CUipcMemHandle handle;
    memset(&handle, 0, sizeof(handle));
    r4cu_copy_from_handle((uint8_t *)handle.reserved, in64_h, 64);
    R4CUdeviceptr dptr = 0;
    if (g_cu.p_cuIpcOpenMemHandle(&dptr, handle, R4CU_IPC_MEM_LAZY_ENABLE_PEER_ACCESS) != R4CU_SUCCESS || dptr == 0) {
        return -1;
    }
    int32_t h = r4cu_alloc_buf_slot(dptr, (uint32_t)bytes);
    R4CuBufSlot *s = r4cu_resolve_buf(h);
    s->is_ipc = 1U;
    return h;
}

int32_t r4_cuda_ipc_close(int32_t buf_h) {
    if (!g_cu.initialized || !g_cu.p_cuIpcCloseMemHandle) return -1;
    R4CuBufSlot *s = r4cu_resolve_buf(buf_h);
    if (!s->is_ipc) return -1;
    uint32_t idx = ((uint32_t)buf_h & R4CU_SLOT_MASK) - R4CU_BUF_BASE;
    R4CUresult rc = g_cu.p_cuIpcCloseMemHandle(s->dptr);
    r4cu_release_buf_slot(idx);
    return (rc == R4CU_SUCCESS) ? 0 : -1;
}

int32_t r4_cuda_d2d_async(int32_t dst_buf_h, int32_t src_buf_h, int32_t bytes, int32_t stream_h) {
    if (bytes < 0) r4cu_trap_safety();
    if (!g_cu.initialized || !g_cu.p_cuMemcpyDtoDAsync) return -1;
    R4CuBufSlot *dst = r4cu_resolve_buf(dst_buf_h);
    R4CuBufSlot *src = r4cu_resolve_buf(src_buf_h);
    R4CuStreamSlot *st = r4cu_resolve_stream(stream_h);
    if ((uint32_t)bytes > dst->size || (uint32_t)bytes > src->size) {
        r4cu_trap_safety();
    }
    if (bytes == 0) return 0;
    R4CUresult rc = g_cu.p_cuMemcpyDtoDAsync(dst->dptr, src->dptr, (size_t)bytes, st->stream);
    return (rc == R4CU_SUCCESS) ? 0 : -1;
}

int32_t r4_cuda_dev_ptr_lo(int32_t buf_h) {
    if (!g_cu.initialized) return -1;
    R4CuBufSlot *s = r4cu_resolve_buf(buf_h);
    return (int32_t)(uint32_t)(s->dptr & 0xFFFFFFFFULL);
}

int32_t r4_cuda_dev_ptr_hi(int32_t buf_h) {
    if (!g_cu.initialized) return -1;
    R4CuBufSlot *s = r4cu_resolve_buf(buf_h);
    return (int32_t)(uint32_t)((s->dptr >> 32) & 0xFFFFFFFFULL);
}
