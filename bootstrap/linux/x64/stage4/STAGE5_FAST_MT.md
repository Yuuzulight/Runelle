# Runelle Stage-5 Fast Runtime, Inline/SSE2 Compiler & MT Sharded Heap

Pure-Runelle Stage-5 optimizing compiler (`runellec5-opt.runelle`), flat-table fast runtime (`runtime-stage4-fast.c`), and portable 64-shard thread-safe managed heap (`runtime-stage4-mt.c`). Zero JS, zero Rust, zero LLVM, zero GNU `as` during Stage-5 self-hosting and workload compilation. `runtime-stage4.c` remains completely frozen and untouched (SHA-256 `c59cd5da3b3f3e22832dd0ca3beeca43e6f51c52d9242e54e68e8448a6f7835d`).

## Architecture

### 1. Fast Runtime (`bootstrap/linux/x64/stage4/runtime-stage4-fast.c`)
- Full ABI superset of `runtime-stage4.c` (links `libc.so.6` only, `GNU_STACK RW`, zero warnings under `gcc`/`clang -std=c11 -O2 -Wall -Wextra -Werror`).
- Exports flat BSS mirror table for zero-call RIP-relative inline codegen:
  - `r4_fast_slots[131072]` (16-byte stride: `{ uint8_t *data; uint32_t len; uint32_t gen_alive; }`), strictly synchronized on `r4_alloc`/`r4_realloc`/`r4_free` (`gen_alive = ((uint32_t)gen << 1) | alive`, `0` when free/unused).
- Exports IEEE-754 `double` handle tables (16-bit slot `[1..65535]`, 14-bit gen `[1..16383]` + alive bit):
  - `double r4_fast_f64[65536]`
  - `uint32_t r4_fast_f64_gen[65536]`
- Exports all 13 C fallback symbols (`r4_f64_new`, `r4_f64_from_i32`, `r4_f64_to_i32`, `r4_f64_get`, `r4_f64_set`, `r4_f64_add`, `r4_f64_sub`, `r4_f64_mul`, `r4_f64_div`, `r4_f64_sqrt`, `r4_f64_lt`, `r4_f64_eq`, `r4_f64_free`) with `exit 2` on invalid/freed/wrong-gen handles and `exit 3` on NaN/Inf/out-of-range `f64 -> i32` conversion. Uses inline `sqrtsd` on x86-64 to avoid any `libm` dependency.

### 2. Stage-5 Optimizing Compiler (`bootstrap/linux/x64/stage4/runellec5-opt.runelle`)
- Self-hosted fixed point: `rc4opt_3 -> rc5opt_1 -> rc5opt_2 === rc5opt_3` under poisoned `node`, `rustc`, and `as` shims.
- **Zero-call RIP-relative inline heap ops** (`r4_len`, `r4_get8`, `r4_set8`, `r4_get32`, `r4_set32`, plus struct field reads/writes and enum tag reads/constructors): exact `gen_alive` and unsigned bounds checks trapping with `exit 2`, with immediate-index specialization.
- **Native x86-64 SSE2 `f64` codegen** (`movsd`, `addsd`, `subsd`, `mulsd`, `divsd`, `sqrtsd`, `ucomisd`, `cvtsi2sd`, `cvttsd2si`) emitted directly against `r4_fast_f64` + `r4_fast_f64_gen` for `r4_f64_get`/`set`/`to_i32`/`add`/`sub`/`mul`/`div`/`sqrt`/`lt`/`eq`, with same-operand deduplication (`a == b` and `dst == a`) and exact `exit 2` / `exit 3` trap parity.
- **Sound loop-invariant handle caching**: for call-free handle-safe `while` loops (containing only pure ops and inlineable `r4_*` intrinsics), hoists unmutated outer byte-heap and `f64` handles (eager preheader validation before first exit-3/branch op, allowing pure exit-2 `geis` guards; secondary lazy-init cache for conditional byte-heap handles like `keys`/`vals`/`buf`). Rejects loop-local `NK_LET`/`NK_ASSIGN`/match bindings. Zero-trip loops never spuriously trap, and `exit 2` vs `exit 3` fault ordering is preserved.
- **Stack local weight sorting**: assigns spilled locals in descending loop-weight order so hot spills stay within compact `disp8` `[rbp-0x08..-0x78]` offsets.
- **Direct ELF64 relocations**: maps internal BSS `lea` reloc type `102` to `R_X86_64_PC32` targeting external symbols `r4_fast_slots`, `r4_fast_f64`, and `r4_fast_f64_gen`.

### 3. Portable 64-Shard Thread-Safe Heap (`bootstrap/linux/x64/stage4/runtime-stage4-mt.c`)
- Full exact symbol surface of `runtime-stage4-portable.c` (portable C11 across Linux x64/ARM64, macOS ARM64, and Windows x64 MSVC `/std:c11 /W4 /WX`).
- 17-bit slot = `(shard << 11) | local_slot` (64 shards × 2,048 slots = 131,072 total; slot 0 in shard 0 permanently invalid); 14-bit generation in bits `17..30`.
- Per-thread preferred shard (`tid_hash & 63`) with overflow probing across all 64 shards; global `128 MiB` heap cap enforced lock-free via atomic CAS (`exit 3`).
- Any thread may read/write/realloc/free any handle via its owning shard lock. Multi-handle `r4_copy` acquires shard locks in canonical ascending order for guaranteed deadlock freedom.
- I/O, TCP, WAV, and PPM helpers snapshot handle bytes under the shard lock before invoking blocking syscalls; socket table and cell array have dedicated locks; stdout/stderr writes serialize under `g_stdio_lock`.

## Self-Host Fixed-Point Digests (Linux x86-64)

- `runellec5-opt.runelle`: `185,575` B (`sha256: d851fb352cfe8029dd2432b608dfa9045344df3f267a744d367975516634902e`)
- `rc4opt_3.o`: `128,200` B (`.text`: `98,093` B, `sha256: ed7bbbcad6c35d78de67e46078a410ff684421d2043d34047cd06ecd4a0beffc`)
- `rc5opt_3.o`: `151,816` B (`.text`: `117,867` B, `sha256: 4631e4c79dc1651bd75a2f1557131b0e634ffdcb234e68782162aa60ee55e91c`)
- `rc5opt_3` exe: `151,784` B (`sha256: 20976c126f7944baa883756d08ca8ea6ef022308eba41fcfcf57f11f2876b862`)

## 15-Trial Paired Confirmation Benchmark (`results-stage5-bench.json`)

Environment: Linux x64, `Intel(R) Xeon(R) CPU @ 2.30GHz` (4 vCPU), `gcc 13.3.0`, `clang 18.1.3`, `rustc 1.100.0`, `node v22.23.5`. Cyclic rotated interleaved paired trials (2 cold + 2 warmup + 7 quick + 15 confirm per engine; 135/135 bit-exact parity per workload, 540/540 total). All inputs loaded at runtime via CLI args under `setpriv --no-new-privs prlimit --cpu=10`.

| Workload | Runtime Args | Checksum Output | `rc4opt_3` (ms) | `rc5opt_3` (ms) | Paired Speedup vs `rc4opt_3` | `gcc -O2` (ms) | `clang -O2` (ms) | `rustc -O3` (ms) | `rc5opt_3` / `gcc` | `rc5opt_3` / `rustc` | Peak RSS (`rc5opt_3` / `rustc`) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `sieve_arith` | `16000 80 1337` | `CHECKSUM=94607387 PRIMES=1862` | 57.333 | 54.256 | **1.034x** (med 1.057x) | 42.535 | 40.123 | 35.266 | 1.276x | 1.538x | 644 / 1076 KiB |
| `hashmap_ops` | `3000 20 7919` | `CHECKSUM=117386460 OPS=200000` | 38.565 | 25.197 | **1.515x** (med 1.531x) | 13.338 | 13.690 | 14.878 | 1.889x | 1.694x | 768 / 1204 KiB |
| `packet_framer` | `8000 64 4242` | `CHECKSUM=197780751 PACKETS=8000` | 25.797 | 21.780 | **1.171x** (med 1.184x) | 17.234 | 12.846 | 13.914 | 1.264x | 1.565x | 644 / 1076 KiB |
| `f64_dot_norm` | `512 400 2026` | `CHECKSUM=219282055 LEN=512` | 38.487 | 17.508 | **2.189x** (med 2.198x) | 8.023 | 8.827 | 8.586 | 2.182x | 2.039x | 644 / 1076 KiB |

Note: For `f64_dot_norm`, `rc4opt_3` links `runtime-stage4-fast.o` and calls the C fallback `r4_f64_*` functions; `rc5opt_3` emits native SSE2 inline instructions against `r4_fast_f64`.

## Verification

- `node --test tests/stage5-fast-mt.test.js`: frozen `runtime-stage4.c` guard, ABI superset checks, `gcc`/`clang -Wall -Wextra -Werror`, `NEEDED: [libc.so.6]` hygiene, dual clean poison-shimmed fixed point, zero-call inline reloc check + SSE2 disassembly check, 36 exit-2/exit-3/hoist-soundness trap cases (inline vs C fallback), 15 `f64` trap + IEEE-754 edge/aliasing parity cases, Standard/Spell parity, 8-thread MT heap stress test, and benchmark JSON integrity.
- `node tools/ci/stage4-mt-cross-verify.js`:
  - `--target linux-x64`: 5/5 native pass (`mt_heap_8thread_handoff`, `mt_heap_cross_copy_stress`, `mt_heap_cross_thread_uaf_trap`, `mt_heap_double_free_trap`, `mt_heap_cap_128m_trap`).
  - `--target win64-coff --compile-only`: 5/5 pass (`offline-coff-objdump`).
  - `--target arm64-macho --compile-only`: 5/5 pass (`offline-structural`).
  - `--target arm64-elf --compile-only`: 5/5 pass (`offline-structural`).
  - Note: macOS (`clang`/Apple Silicon) and Windows (`cl.exe /W4 /WX`) `#if` branches of `runtime-stage4-mt.c` are ready for native CI execution via `--emit-bundle`/`--verify-bundle` (not natively executed on this Linux x64 host).
