# Runelle Stage-4 Portable Native OS Concurrency (`sync` + `thread`)

Runelle Stage-4 provides a portable, C11-based native OS concurrency runtime and two pure-Runelle standard library modules (`sync` and `thread`) with **zero weak symbols**, **zero inline assembly**, and **zero extra link libraries** on Linux x64 glibc 2.34+, macOS libSystem, and Windows Win32 (`kernel32`).

## Pure-Add Deliverables

| File | Role |
| --- | --- |
| `bootstrap/linux/x64/stage4/runtime-stage4-concurrency.c` | Portable C11 concurrency runtime (POSIX `pthread` + `<stdatomic.h>` on Linux/macOS; Win32 `_beginthreadex` / `SRWLOCK` / `CONDITION_VARIABLE` / `Interlocked*` on Windows MSVC `/std:c11 /W4 /WX`) |
| `stdlib/stage4/sync.runelle` | `module sync` (`//@needs thread`) wrapping atomics, checked mutexes, and bounded MPMC ring-buffer channels |
| `stdlib/stage4/thread.runelle` | `module thread` (`//@needs thread`) wrapping OS threads, TLS worker context queries, and worker pool |
| `tools/ci/stage4-concurrency-cross-verify.js` | Cross-OS verification runner (`--target`, `--compile-only`, `--emit-bundle`, `--verify-bundle`) |
| `tests/stage4-concurrency.test.js` | End-to-end stress, Spell-syntax, trap, compiler-hygiene, ELF hygiene, and cross-OS bundle round-trip suite |

## Thread Entry Architecture

Every Stage-4 compiler backend (`rc4_3`, `rc4opt_3`, `rc4_dwarf`, `rc4_win64`, `rc4_arm64`) exports:

```c
extern int32_t runelle_stage4_entry(void);
```

When `r4_thread_spawn(task_id, arg)` or a worker pool thread executes a task:
1. It sets thread-local context (`_Thread_local` on GCC/Clang, `__declspec(thread)` on MSVC):
   - `tls_is_worker = 1`
   - `tls_task_id = task_id`
   - `tls_task_arg = arg`
2. It calls `runelle_stage4_entry()`, which automatically saves callee-saved registers, initializes the compiler's call-depth register (`4096`), and runs `main()`.
3. On the main thread, `thread_is_worker()`, `thread_task_id()`, and `thread_task_arg()` all return `0`.

## Worker Safety Rules

**CRITICAL:** Worker threads MUST ONLY use:
- Scalar `Int` / `Bool` arithmetic, local variables, control flow (`if`, `while`, `match`), scalar functions, and `geis`.
- Externs/functions from `sync` and `thread`.

Worker threads MUST **NOT** call single-threaded helpers from `runtime-stage4.c` or `runtime-stage4-portable.c`, including:
- `r4_alloc` / `r4_realloc` / `r4_free` / `r4_get8` / `r4_set8` / `r4_get32` / `r4_set32` / `r4_copy`
- String literals (which lower to `r4_str_lit` heap allocations)
- Struct/enum heap allocations
- Global cells (`get` / `put`)
- `mem`, `vec`, `str`, `hashmap`, `io`, `net`, or `media` stdlib functions

To pass multiple shared handles (such as a mutex handle, atomic counter handle, and iteration count) into a worker without touching single-threaded global cells, allocate **one dedicated** `chan_new(N)` config channel per worker on the main thread, push the configuration integers into it **before** calling `thread_spawn(task_id, cfg)`, and pop them inside the worker via `chan_recv(cfg)` (sharing one multi-field config channel across workers can interleave consecutive `chan_recv` calls unless guarded by a mutex).

## Trap Semantics

| Exit Code | Conditions |
| --- | --- |
| `2` | Invalid/null/wrong-kind handle, use-after-free, double-free, unlocking an unlocked or foreign-owned mutex, re-locking a non-recursive mutex from the same thread, freeing a locked or busy mutex, channel capacity outside `1..65536`, worker pool size outside `1..32`, invalid `job_idx`, self-join or self-wait/self-free inside a pool worker |
| `3` | Signed `Int32` overflow in `r4_atomic_add` (value left unchanged), OS thread spawn failure, handle-table exhaustion, job-table exhaustion, or OOM |

*Note on worker traps:* On Linux x64 (`rc4_3`, `rc4opt_3`, `rc4_dwarf`), compiled `geis`/overflow traps execute `SYS_exit_group` and terminate the whole process immediately with `2` or `3`. On `rc4_win64` and `rc4_arm64`, `runelle_stage4_entry()` unwinds locally and returns `2` or `3` as the worker result (so legitimate worker computations returning `2` or `3` are never misclassified as traps). All traps inside `runtime-stage4-concurrency.c` call `_exit(2)` / `_exit(3)` across all 4 OSes.

## Exported Stdlib Symbols

### `stdlib/stage4/sync.runelle` (`module sync`, `//@needs thread`, 19 exports)

- `atomic_new(init: Int) -> Int`
- `atomic_load(h: Int) -> Int`
- `atomic_store(h: Int, v: Int) -> Int`
- `atomic_add(h: Int, delta: Int) -> Int` (returns the **new** value; traps exit `3` on signed `Int32` overflow)
- `atomic_cas(h: Int, expected: Int, desired: Int) -> Int` (`1` swapped, `0` failed)
- `atomic_free(h: Int) -> Int`
- `mutex_new() -> Int`
- `mutex_lock(h: Int) -> Int`
- `mutex_unlock(h: Int) -> Int`
- `mutex_free(h: Int) -> Int`
- `chan_new(cap: Int) -> Int` (`1..65536`)
- `chan_send(h: Int, val: Int) -> Int` (`0` ok, `-1` closed)
- `chan_try_send(h: Int, val: Int) -> Int` (`0` ok, `1` full, `-1` closed)
- `chan_recv_into(h: Int, atomic_out_h: Int) -> Int` (`1` received into `atomic_out_h`, `0` closed-and-empty; unambiguous for negative payloads including `-1`)
- `chan_try_recv_into(h: Int, atomic_out_h: Int) -> Int` (`1` received, `2` empty, `0` closed-and-empty)
- `chan_recv(h: Int) -> Int` (convenience receive for non-negative payloads; `-1` if closed-and-empty)
- `chan_close(h: Int) -> Int` (idempotent; wakes all waiters)
- `chan_len(h: Int) -> Int`
- `chan_free(h: Int) -> Int` (closes channel and wakes waiters before deferred reclaim)

### `stdlib/stage4/thread.runelle` (`module thread`, `//@needs thread`, 12 exports)

- `thread_is_worker() -> Int` (`1` on worker/pool thread, `0` on main thread)
- `thread_task_id() -> Int`
- `thread_task_arg() -> Int`
- `thread_spawn(task_id: Int, arg: Int) -> Int`
- `thread_join(h: Int) -> Int` (invalidates `h` and returns worker exit `Int32`)
- `thread_cpu_count() -> Int` (clamped `1..1024`)
- `thread_yield() -> Int`
- `pool_new(n_workers: Int) -> Int` (`1..32`)
- `pool_submit(pool_h: Int, task_id: Int, arg: Int) -> Int` (returns 0-based `job_idx`)
- `pool_wait_all(pool_h: Int) -> Int`
- `pool_result(pool_h: Int, job_idx: Int) -> Int` (waits for `job_idx` if pending)
- `pool_free(pool_h: Int) -> Int` (drains queued jobs, joins all workers, invalidates handle)

## Handle Table & Lock Ordering

- Handles are strictly positive 31-bit signed `int32_t`: 17-bit slot index (`1..131071`) + 14-bit generation (`1..16383`) with a type tag (`atomic`, `mutex`, `chan`, `thread`, `pool`).
- Reference counting lets blocking calls (`chan_send`, `chan_recv*`, `mutex_lock`, `pool_wait_all`, `pool_result`) drop `g_table_lock` before acquiring any object lock, waiting on a condvar, or joining a thread.
- Object locks never acquire `g_table_lock`, guaranteeing deadlock freedom in lock ordering.

## Linking & Verification

On Linux x64 glibc 2.34+ (Ubuntu 24.04), pthreads live in `libc.so.6` — link without `-lpthread`:

```sh
gcc -std=c11 -O2 -Wall -Wextra -Werror -c bootstrap/linux/x64/stage4/runtime-stage4-portable.c -o rt_port.o
gcc -std=c11 -O2 -Wall -Wextra -Werror -c bootstrap/linux/x64/stage4/runtime-stage4-concurrency.c -o rt_conc.o
gcc rt_port.o rt_conc.o prog.o -Wl,-z,noexecstack -o prog
readelf -d prog | grep NEEDED  # [libc.so.6] only
```

Run tests and cross-OS verification:

```sh
node --test --test-concurrency=1 tests/stage4-concurrency.test.js
node tools/ci/stage4-concurrency-cross-verify.js --target linux-x64
node tools/ci/stage4-concurrency-cross-verify.js --emit-bundle ./stage4-conc-objects
node tools/ci/stage4-concurrency-cross-verify.js --verify-bundle ./stage4-conc-objects --target <linux-x64|win64-coff|arm64-macho|arm64-elf>
```
