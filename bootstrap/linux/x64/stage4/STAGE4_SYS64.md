# Stage-4 `sys64` Runtime: Checked `i64`/`u64`, FP32/FP16/BF16, `FWHT256`, `mmap`, Positional I/O & Large Arenas

`bootstrap/linux/x64/stage4/runtime-stage4-sys64.c` is a portable, pure-C11 Stage-4 extension runtime with zero mandatory external library dependencies beyond the platform C/OS base (`libc.so.6` only on Linux with zero `libm`, `libSystem`/libc on macOS, `kernel32.lib` only on Windows). It pairs with `stdlib/stage4/sys64.runelle` (`module sys64`) and is verified across all 4 targets via `tools/ci/stage4-sys64-cross-verify.js`.

## Design & ABI Boundaries

- **Strict Public Runtime Interop:** imports ONLY `r4_len`, `r4_get8`, `r4_set8`, `r4_get32`, and `r4_set32` from `runtime-stage4(-portable).o`.
- **Generational 31-bit Handles:** `bits 0..16` = 17-bit slot (`[1..131071]`), `bits 17..30` = 14-bit generation (`[1..16383]`), `bit 31` = `0`. Slots whose generation reaches `16383` are permanently retired rather than wrapped, preventing ABA aliasing.
- **Disjoint Slot Partitions** (disjoint from `runtime-stage4-eventloop.c` `[1..36864]`, `runtime-stage4-gui.c` `[40961..41472]`, and `runtime-stage4-durable.c` `[46000..46511]`):
  - `i64` : `[48001 .. 80768]` (up to `32,768` live checked 64-bit integer handles)
  - `mmap` : `[80769 .. 81792]` (up to `1,024` live read-only mappings)
  - `fd` : `[81793 .. 82816]` (up to `1,024` live positional file descriptors)
  - `arena` : `[82817 .. 83072]` (up to `256` live virtual arenas, `<= 1024 MiB` each)
- **Deterministic Trap Codes:**
  - `exit 2` (safety trap): `0`/negative/wrong-gen/wrong-kind handle, use-after-free, double-free/double-close, OOB index/offset/length, invalid shift (`< 0` or `>= 64`), invalid `fd_open` mode, `fd_pwrite` on a read-only fd, invalid `arena_new` size (`<= 0` or `> 1024`).
  - `exit 3` (fatal trap): signed `i64` overflow (`add`/`sub`/`mul`), `div`/`rem` by zero, `INT64_MIN / -1`, `INT64_MIN % -1`, handle-table exhaustion, fatal OOM / OS size query failure.
- **Offset Conventions:**
  - `r4_f32_dot`, `r4_f32_axpy`, `r4_f32_fwht256` take **`f32` element offsets and element counts** (matching `r4_get32`/`r4_set32`; byte offset = `idx * 4`).
  - `r4_mmap_*`, `r4_fd_*`, `r4_arena_*` take **64-bit unsigned byte offsets `(off_lo, off_hi)`** and **byte lengths** (`dst_off`/`src_off`/`len`).
- **OS Open Failures:** `r4_mmap_open_ro` and `r4_fd_open` return `-1` on missing file, non-regular file/directory, empty path, embedded NUL, or OS open/map failure (matching `runtime-stage4-eventloop.c`, `runtime-stage4-gui.c`, and `runtime-stage4-cuda.c`).

## Exported Symbols (49 `r4_*` externs)

### Checked 64-Bit Integer Handles (19)
- `r4_i64_new(lo, hi)`, `r4_i64_from_i32(v)`, `r4_i64_lo(h)`, `r4_i64_hi(h)`
- `r4_i64_add(a, b)`, `r4_i64_sub(a, b)`, `r4_i64_mul(a, b)`, `r4_i64_div(a, b)`, `r4_i64_rem(a, b)`
- `r4_i64_cmp(a, b)` (`-1`/`0`/`1` signed), `r4_u64_cmp(a, b)` (`-1`/`0`/`1` unsigned)
- `r4_i64_and(a, b)`, `r4_i64_or(a, b)`, `r4_i64_xor(a, b)`
- `r4_i64_shl(a, n)`, `r4_i64_shr(a, n)` (logical), `r4_i64_sar(a, n)` (portable arithmetic)
- `r4_i64_to_hex(h, out_h)` (writes 16 lowercase hex ASCII bytes at `out_h[0..15]`, returns `16`), `r4_i64_free(h)`

All arithmetic uses portable UB-free C11 checks (no `__int128` dependency).

### IEEE-754 `f32`/`f16`/`bf16` & Orthogonal `FWHT256` (11)
- `r4_f32_add_bits(a, b)`, `r4_f32_sub_bits(a, b)`, `r4_f32_mul_bits(a, b)`, `r4_f32_div_bits(a, b)`, `r4_f32_sqrt_bits(a)`
  - `sqrtss` / `_mm_sqrt_ss` on x86-64, `fsqrt %s0, %s1` on AArch64, and a libm-free exact IEEE-754 binary32 restoring `sqrt` fallback elsewhere (verified bit-exact across 500,015 test inputs including 50,000 subnormals and specials).
- `r4_f16_to_f32_bits(u16)` (subnormal normalization + `±Inf` + quiet `NaN`)
- `r4_bf16_to_f32_bits(u16)`, `r4_f32_to_bf16_bits(f32_bits)` (round-to-nearest-even; NaNs preserved as quiet `bf16` NaN)
- `r4_f32_dot(a_h, a_off, b_h, b_off, count)` (accumulated in `f64`, returned as `f32` bits)
- `r4_f32_axpy(alpha_bits, x_h, x_off, y_h, y_off, count)` (`y[i] = alpha * x[i] + y[i]`)
- `r4_f32_fwht256(buf_h, off)` (in-place 256-point normalized orthogonal Fast Walsh-Hadamard Transform using `f64` butterfly intermediates and exact scale `1/16 = 0.0625`, satisfying `H * H = I` and preserving L2 norm)

### Zero-Copy Read-Only `mmap` (7)
- `r4_mmap_open_ro(path_h)` (POSIX `mmap(PROT_READ, MAP_PRIVATE)`; Windows `CreateFileW`/`CreateFileMappingW`/`MapViewOfFile`; empty files supported cleanly)
- `r4_mmap_size_lo(m)`, `r4_mmap_size_hi(m)`
- `r4_mmap_read(m, off_lo, off_hi, dst_h, dst_off, len)` (strict 64-bit bounds check + aligned 32-bit bulk copy)
- `r4_mmap_get8(m, off_lo, off_hi)`, `r4_mmap_get32(m, off_lo, off_hi)` (unaligned little-endian byte offset)
- `r4_mmap_close(m)`

### Positional File I/O (6)
- `r4_fd_open(path_h, mode)` (`0 = ro`, `1 = rw_create`, no truncate)
- `r4_fd_size_lo(fd)`, `r4_fd_size_hi(fd)`
- `r4_fd_pread(fd, off_lo, off_hi, dst_h, dst_off, len)` (POSIX `pread` / Windows `OVERLAPPED` `ReadFile`, chunked, short EOF allowed)
- `r4_fd_pwrite(fd, off_lo, off_hi, src_h, src_off, len)` (POSIX `pwrite` / Windows `OVERLAPPED` `WriteFile`, chunked, traps `exit 2` on read-only fd)
- `r4_fd_close(fd)`

### Opt-In Large Virtual Arena (6)
- `r4_arena_new(size_mb)` (`1 .. 1024 MiB`; POSIX `mmap(PROT_READ|PROT_WRITE, MAP_PRIVATE|MAP_ANONYMOUS)` / Windows `VirtualAlloc(MEM_RESERVE|MEM_COMMIT, PAGE_READWRITE)` for instant demand-paged allocation beyond the default `128 MiB` `r4_alloc` cap)
- `r4_arena_size_lo(a)`, `r4_arena_size_hi(a)`
- `r4_arena_read(a, off_lo, off_hi, dst_h, dst_off, len)`
- `r4_arena_write(a, off_lo, off_hi, src_h, src_off, len)`
- `r4_arena_free(a)`

## Verification

```sh
# Native Linux x64 strict gcc/clang, libc-only ELF check, functional + 160 MiB arena + exit-2/exit-3 traps
node tools/ci/stage4-sys64-cross-verify.js --target linux-x64

# Cross-OS object bundle emit & verify
node tools/ci/stage4-sys64-cross-verify.js --emit-bundle stage4-sys64-bundle
node tools/ci/stage4-sys64-cross-verify.js --verify-bundle stage4-sys64-bundle --target linux-x64

# Test suite
node --test tests/stage5-sys64-mmap.test.js
```
