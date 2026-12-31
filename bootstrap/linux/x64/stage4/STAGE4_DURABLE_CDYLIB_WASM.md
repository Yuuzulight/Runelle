# Runelle Stage-4 Durable Runtime, BLAKE3, DST, C-ABI cdylib & Zero-Import wasm32

Wave 16 Track 2 adds durable storage / CSPRNG primitives, pure-Runelle BLAKE3 and Jepsen-style DST/HLC/Bloom modules, a pure Stage-4 C-ABI library exporter (`runelle-cdylib`), and a pure Stage-4 zero-import `wasm32` compiler (`runellec4-wasm`), keeping `runtime-stage4.c` and all frozen files strictly untouched.

## 1. Portable Durable Runtime (`runtime-stage4-durable.c` + `stdlib/stage4/durable.runelle`)

- Pure C11 portable across Linux x64/ARM64 (`getrandom`, `fsync`, `flock`, `rename`, `clock_gettime`; `NEEDED: [libc.so.6]` only), macOS ARM64 (`arc4random_buf`, `fsync`, `flock`, `rename`, `clock_gettime`), and Windows x64 MSVC `/std:c11 /W4 /WX` (`BCryptGenRandom` + `#pragma comment(lib, "bcrypt.lib")`, `FlushFileBuffers`, `LockFileEx`, `MoveFileExA`, `GetSystemTimeAsFileTime`).
- Interop with `runtime-stage4(-portable).o` strictly via `r4_len`, `r4_get8`, and `r4_set8`.
- Disjoint generational flock handle partition (matching `runtime-stage4.c` 17-bit slot + 14-bit generation layout): slots `46000..46511` (`512` max live locks), disjoint from eventloop (`1..36864`) and GUI/audio (`40961..41472`).
- Deterministic trap codes: exit `2` on invalid/null/wrong-kind/stale/double-unlocked handle or OOB/negative `off`/`len` or empty/NUL/oversized path; exit `3` on OS CSPRNG failure (fail-closed), clock failure, handle-table exhaustion, or OOM.

### Exact 8 Exported C Symbols
`r4_rand_bytes`, `r4_fsync`, `r4_dir_sync`, `r4_flock_try`, `r4_flock_unlock`, `r4_rename_atomic`, `r4_time_unix_ms_lo`, `r4_time_unix_ms_hi`.

### `stdlib/stage4/durable.runelle` (`module durable`, 11 exports)
- Constants: `DURABLE_OK` (`0`), `DURABLE_ERR` (`-1`), `DURABLE_FLOCK_BUSY` (`0`)
- Functions: `durable_rand_bytes`, `durable_fsync`, `durable_dir_sync`, `durable_flock_try`, `durable_flock_unlock`, `durable_rename_atomic`, `durable_time_unix_ms_lo`, `durable_time_unix_ms_hi`

## 2. Pure-Runelle BLAKE3 (`stdlib/stage4/blake3.runelle`)

- `module blake3` with overflow-free `u32` helpers (`b3_i_` private prefix), zero cross-module imports, zero `effect-check` violations.
- Implements full chunk-state + binary Merkle tree CV stack hashing (up to 54 stack entries), keyed MAC (`KEYED_HASH = 16`), and two-phase key derivation (`DERIVE_KEY_CONTEXT = 32`, `DERIVE_KEY_MATERIAL = 64`).
- Exports (4): `blake3_hash`, `blake3_hex`, `blake3_keyed`, `blake3_derive_key`.
- Verified bit-for-bit against official BLAKE3 test vectors for `0 B`, `1 B`, `64 B`, `1024 B`, `1025 B`, `2048 B`, `65536 B` (64-chunk Merkle tree), keyed hash, and key derivation.

## 3. Pure-Runelle DST / HLC / Bloom Filter (`stdlib/stage4/dst.runelle`)

- `module dst` with overflow-free `u32` helpers (`dst_i_` private prefix), zero cross-module imports, zero `effect-check` violations.
- Exports (21):
  - **DST Network Simulator** (10): `dst_net_new`, `dst_rng_u32`, `dst_partition`, `dst_heal`, `dst_set_drop_reorder`, `dst_send`, `dst_tick`, `dst_recv_count`, `dst_recv_pop`, `dst_net_free`.
    - `dst_recv_pop` returns an owned message frame `[src_i32_le, dst_i32_le, tag_i32_le, payload_len_i32_le, payload_bytes...]`, or `0` if empty.
  - **Hybrid Logical Clock** (7): `hlc_new`, `hlc_tick`, `hlc_merge`, `hlc_cmp`, `hlc_ms`, `hlc_log`, `hlc_free`.
  - **Bloom Filter** (4): `bloom_new`, `bloom_add`, `bloom_maybe_has`, `bloom_free`.

## 4. Pure Stage-4 C-ABI Exporter (`bootstrap/linux/x64/stage4/runelle-cdylib.runelle`)

- Compiles natively via both `rc4_3` and `rc4opt_3` (linked with `runtime-stage4.o`).
- Parses Standard or Spell Stage-4 Runelle (`export fn` / `grant art`, helper fns, `const`/`rune`, `struct`/`form`, `enum`/`aspect`, `match`, loops, `geis`, `abort`, checked `Int32` ops, and `r4_*` managed heap calls).
- Emits:
  - A portable C11 boundary shim (`.c`) using thread-local `setjmp`/`longjmp` frames (`r4cdy_frame_t`) so safety traps (`abort(2)`, `geis`, bounds/UAF/double-free, depth > 4096) return `2` (`RUNELLE_STATUS_SAFETY`) and arithmetic/fatal traps (`abort(3)`, overflow, div0, `INT_MIN / -1`, `INT_MIN % -1`, OOM) return `3` (`RUNELLE_STATUS_ARITH_FATAL`) without terminating the host process.
  - An `extern "C"`-guarded C header (`.h`) with zero symbol mangling, documented status codes (`0`, `2`, `3`), and optional `int32_t *out` parameter.
- Compiles cleanly under `gcc`/`clang -std=c11 -O2 -Wall -Wextra -Werror -fPIC -shared` (`libc.so.6` + glibc TLS loader only on Linux, zero external libraries) and is ready for `.so` / `.dylib` / `.dll` / `.a` targets.

```sh
runelle-cdylib --name mylib --prefix rlib_ -o out/mylib mylib.runelle
gcc -std=c11 -O2 -Wall -Wextra -Werror -fPIC -shared out/mylib.c -o out/libmylib.so
```

## 5. Pure Stage-4 Zero-Import `wasm32` Compiler (`bootstrap/linux/x64/stage4/runellec4-wasm.runelle`)

- Compiles natively via both `rc4_3` and `rc4opt_3`; both builds produce bit-identical `.wasm` binaries (`rc4_3 === rc4opt_3`), and Standard/Spell inputs produce bit-identical `.wasm` output.
- Emits valid `wasm32` MVP binary modules with magic `\0asm\x01\0\0\0`, **zero imports** (no Import section), exported linear `memory` (16..256 pages), and exported `export fn` / `grant art` / `main` functions.
- Supports `let`/`let mut`/`bind`/`set`, `if`/`else`, `while`/`break`/`continue`, `return`, `match`, `geis`, `abort`, `const`/`rune`, `struct`/`form`, `enum`/`aspect`, recursion (depth guard 4096), string literals in linear memory, and generational handle-checked `r4_alloc`/`r4_realloc`/`r4_free`/`r4_len`/`r4_get8`/`r4_set8`/`r4_get32`/`r4_set32`/`r4_copy`.
- Checked signed `Int32` overflow, division/modulo by zero, `INT_MIN / -1`, `INT_MIN % -1`, `geis`, `abort`, non-exhaustive `match`, and bounds/UAF/double-free traps lower cleanly to Wasm `unreachable`.
- *Note*: Per Wasm semantics, callers should re-instantiate a module after an `unreachable` trap during deep recursion to reset the global depth counter.

```sh
runellec4-wasm < app.runelle > app.wasm
runellec4-wasm app.runelle -o app.wasm
```

## 6. Verification

```sh
node --test --test-concurrency=1 tests/stage5-durable-cdylib-wasm.test.js
node tools/ci/stage4-durable-cross-verify.js --target linux-x64
node tools/ci/stage4-durable-cross-verify.js --target win64-coff --compile-only
node tools/ci/stage4-durable-cross-verify.js --target arm64-macho --compile-only
node tools/ci/stage4-durable-cross-verify.js --target arm64-elf --compile-only
```
