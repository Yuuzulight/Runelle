# Runelle Stage-5 Fast Runtime, Inline/SSE2 Compiler & MT Sharded Heap

Pure-Runelle Stage-5 optimizing compiler (`runellec5-opt.runelle`), flat-table fast runtime (`runtime-stage4-fast.c`), and portable 64-shard thread-safe managed heap (`runtime-stage4-mt.c`). Zero JS, zero Rust, zero LLVM, zero GNU `as` during Stage-5 self-hosting and workload compilation. `runtime-stage4.c` remains completely frozen and untouched (SHA-256 `c59cd5da3b3f3e22832dd0ca3beeca43e6f51c52d9242e54e68e8448a6f7835d`).

## Architecture

### 1. Portable Fast Runtime (`bootstrap/linux/x64/stage4/runtime-stage4-fast.c`)
- Full ABI superset of `runtime-stage4.c` / `runtime-stage4-portable.c` (portable C11 across Linux x64/ARM64, macOS ARM64, and Windows x64 MSVC `/std:c11 /W4 /WX`; links `libc.so.6` only on Linux with `GNU_STACK RW`, zero `libm`, zero warnings under `gcc`/`clang -std=c11 -O2 -Wall -Wextra -Werror`).
- Exports flat BSS mirror table for zero-call RIP-relative / ADRP+ADD inline codegen:
  - `r4_fast_slots[131072]` (16-byte stride: `{ uint8_t *data; uint32_t len; uint32_t gen_alive; }`), strictly synchronized on `r4_alloc`/`r4_realloc`/`r4_free` (`gen_alive = ((uint32_t)gen << 1) | alive`, `0` when free/unused).
- Exports IEEE-754 `double` handle tables (16-bit slot `[1..65535]`, 14-bit gen `[1..16383]` + alive bit):
  - `double r4_fast_f64[65536]`
  - `uint32_t r4_fast_f64_gen[65536]`
- Exports all 13 C fallback symbols (`r4_f64_new`, `r4_f64_from_i32`, `r4_f64_to_i32`, `r4_f64_get`, `r4_f64_set`, `r4_f64_add`, `r4_f64_sub`, `r4_f64_mul`, `r4_f64_div`, `r4_f64_sqrt`, `r4_f64_lt`, `r4_f64_eq`, `r4_f64_free`) with `exit 2` on invalid/freed/wrong-gen handles and `exit 3` on NaN/Inf/out-of-range `f64 -> i32` conversion. Uses inline `sqrtsd` on x86-64 (`_mm_sqrt_sd` on MSVC), inline `fsqrt` on ARM64, and a libm-free bit-exact IEEE-754 restoring `f64_sw_sqrt` fallback elsewhere (verified 0 mismatches across 200,018 cases).

### 2. Stage-5 v2 Optimizing Compilers (`runellec5-opt.runelle`, `runellec5-arm64-opt.runelle`, `runellec5-win64-opt.runelle`)
- Linux x64 self-hosted fixed point: `rc4opt_3 -> rc5opt_1 -> rc5opt_2 === rc5opt_3` under poisoned `node`, `rustc`, and `as` shims.
- **Interval range analysis & checked-arithmetic elision**: tracks exact signed `[lo, hi]` intervals across `let`, `assign`, `geis`, `if`/`else`, `while` (fixed-point widening + `continue` guard), and `NK_BLOCK` tails (`r4_get8` in `[0, 255]`, `r4_len >= 0`). Elides provably unreachable `jo` traps, replaces non-negative power-of-2 `/` and `%` with `shr`/`and`, emits branchless `lea`+`cmp`+`cmovge` for `% d` (`hi < 3d`), zero-shift 64-bit `imul r64` magic multiply for `/ d` & `% d` (and 1-uop signed 64-bit `imul rdx, rax, magic` + `lea` when `addx == 0`), and `lea`/shift+add strength reduction.
- **Preheader bounds-check versioning**: for counted `while i < limit` loops, emits non-trapping preheader guards (jumping to the exact checked loop on any failure) covering direct byte/word buffers (including 2-stmt inlined `mem.runelle` wrappers), 2-level `Vec`s (4-stmt inlined `vec_get`/`vec_set` blocks), and masked-index probe loops (`while steps < cap`, `idx = (idx + 1) & mask`, optional `first_tomb`/`dst`). Hoists base pointers, invariant `limit`, and `mask` into `r8..r11`.
- **Unboxed XMM `f64` loop caching & BB value cache**: conservative provenance scan identifies fresh unaliased non-escaping `r4_f64_new`/`r4_f64_from_i32` handles, hoists up to 6 into `xmm6..xmm11` across preheader-verified loops with exit writeback, keeps non-fresh `f64` handles in `xmm12..xmm15` within basic blocks, and fuses `r4_f64_set(h, v); r4_f64_<op>(h, h, hoisted_c)` into a single validation and store.
- **Pure-int call-free loop register pool, BB handle CSE & sibling tail calls**: promotes up to 6 spilled locals in pure-int loops (including nested inner loops avoiding outer `vbuf` regs) into `edi, esi, r8d..r11d`; caches up to 2 validated handles per basic block; raises `INL_LEAF_ANY_NODES` to `40`; enables `try_emit_rhs_to_ecx` for shift+mask, non-neg pow2 div, and `emit_cmp_flags`; enables sibling `<=6`-arg user tail-call `jmp` preserving exact `ebx` depth checks.
- **Cross-target Stage-5 parity**: `runellec5-arm64-opt.runelle` (ELF64 AArch64 + Mach-O arm64, `ADR_PREL_PG_HI21`/`ADD_ABS_LO12_NC` & `PAGE21`/`PAGEOFF12`, native FP64 `fadd`/`fsub`/`fmul`/`fdiv`/`fsqrt`/`fcmp`/`scvtf`/`fcvtzs`) and `runellec5-win64-opt.runelle` (PE/COFF, MS x64 `IMAGE_REL_AMD64_REL32`, native SSE2 `f64`, preserving `r14`/`r15`) both compile via `rc4_3` and `rc4opt_3` with bit-identical emitted objects.

### 3. Portable 64-Shard Thread-Safe Heap (`bootstrap/linux/x64/stage4/runtime-stage4-mt.c`)
- Full exact symbol surface of `runtime-stage4-portable.c` (portable C11 across Linux x64/ARM64, macOS ARM64, and Windows x64 MSVC `/std:c11 /W4 /WX`).
- 17-bit slot = `(shard << 11) | local_slot` (64 shards × 2,048 slots = 131,072 total; slot 0 in shard 0 permanently invalid); 14-bit generation in bits `17..30`.
- Per-thread preferred shard (`tid_hash & 63`) with overflow probing across all 64 shards; global `128 MiB` heap cap enforced lock-free via atomic CAS (`exit 3`).
- Any thread may read/write/realloc/free any handle via its owning shard lock. Multi-handle `r4_copy` acquires shard locks in canonical ascending order for guaranteed deadlock freedom.
- I/O, TCP, WAV, and PPM helpers snapshot handle bytes under the shard lock before invoking blocking syscalls; socket table and cell array have dedicated locks; stdout/stderr writes serialize under `g_stdio_lock`.

## Self-Host Fixed-Point Digests (Linux x86-64)

- `runellec5-opt.runelle`: `278,092` B (`sha256: 4c3f6e26eb6d2c035067020a69658161a80e76c4f6a76bf805ea5f3ed1d77e2f`)
- `rc4opt_3.o`: `128,200` B (`.text`: `98,093` B, `sha256: ed7bbbcad6c35d78de67e46078a410ff684421d2043d34047cd06ecd4a0beffc`)
- `rc5opt_3.o`: `223,344` B (`.text`: `173,266` B, `sha256: 4ee865cf2b988524647c0dbe4f7cbda802a739961226c9214a03f2eb4143af95`)
- `rc5opt_3` exe: `205,032` B (`sha256: fb0eddb263b750e4b32bcb1ded468e60f4f58bc0c7fe6fd84289331b4138f30d`)

## 15-Trial Paired Confirmation Benchmark (`results-stage5-bench.json`)

Environment: Linux x64, `Intel(R) Xeon(R) CPU @ 2.30GHz` (4 vCPU), `gcc 13.3.0`, `clang 18.1.3`, `rustc 1.100.0`, `node v22.23.5`. Cyclic rotated interleaved paired trials (2 cold + 2 warmup + 7 quick + 15 confirm per engine; 135/135 bit-exact parity per workload, 540/540 total). All inputs loaded at runtime via CLI args under `setpriv --no-new-privs prlimit --cpu=10`.

| Workload | Runtime Args | Checksum Output | `rc4opt_3` (ms) | `rc5opt_3` (ms) | Paired Speedup vs `rc4opt_3` | `gcc -O2` (ms) | `clang -O2` (ms) | `rustc -O3` (ms) | `rc5opt_3` / `gcc` | `rc5opt_3` / `clang` | `rc5opt_3` / `rustc` | Peak RSS (`rc5opt_3` / `rustc`) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `sieve_arith` | `16000 80 1337` | `CHECKSUM=94607387 PRIMES=1862` | 42.420 | **29.028** | **1.487x** (med 1.461x) | 31.977 | 30.394 | 26.273 | **0.908x** (beats gcc) | **0.955x** (beats clang) | 1.105x | 644 / 1076 KiB |
| `hashmap_ops` | `3000 20 7919` | `CHECKSUM=117386460 OPS=200000` | 36.993 | **19.867** | **1.876x** (med 1.862x) | 12.426 | 12.528 | 13.985 | 1.599x | 1.586x | 1.421x | 768 / 1204 KiB |
| `packet_framer` | `8000 64 4242` | `CHECKSUM=197780751 PACKETS=8000` | 24.781 | **14.685** | **1.684x** (med 1.688x) | 16.016 | 12.085 | 12.681 | **0.917x** (beats gcc) | 1.215x | 1.158x | 644 / 1076 KiB |
| `f64_dot_norm` | `512 400 2026` | `CHECKSUM=219282055 LEN=512` | 37.345 | **10.312** | **3.642x** (med 3.622x) | 7.795 | 8.099 | 8.358 | 1.323x | 1.273x | 1.234x | 644 / 988 KiB |

Note: For `f64_dot_norm`, `rc4opt_3` links `runtime-stage4-fast.o` and calls the C fallback `r4_f64_*` functions; `rc5opt_3` emits unboxed SSE2 XMM register code directly against `r4_fast_f64`. `sieve_arith` beats both `gcc -O2` and `clang -O2`; `packet_framer` beats `gcc -O2`.

## Verification

- `node --test tests/stage5-fast-mt.test.js`: frozen `runtime-stage4.c` guard, ABI superset checks, `gcc`/`clang -Wall -Wextra -Werror`, `NEEDED: [libc.so.6]` hygiene, dual clean poison-shimmed fixed point, zero-call inline reloc check + SSE2 disassembly check, 36 exit-2/exit-3/hoist-soundness trap cases (inline vs C fallback), 15 `f64` trap + IEEE-754 edge/aliasing parity cases, Standard/Spell parity, 8-thread MT heap stress test, and benchmark JSON integrity.
- `node --test tests/stage5-v2-beat-cr.test.js`: Wave-15 poison-shimmed fixed point, portable `runtime-stage4-fast.c` (`gcc`/`clang -Wall -Wextra -Werror`), range-analysis overflow soundness (including `continue`-skipped clamp, `neg(INT_MIN)`, `INT_MIN/-1`, `INT_MIN%-1`, `div0`), preheader versioning fallbacks (negative offset, 0-trip bad handle, `exit 3` before `exit 2` fault order), `f64` aliasing/freed-before-loop/`dst==b` checks, machine-code verification (`0x1999999a`, `0x24924925`, `cmovge`, `xmm6..xmm15`), cross-target Stage-5 parity via `tools/ci/stage5-cross-fast-verify.js` (`arm64-elf`, `arm64-macho`, `win64-coff`), and 15-trial benchmark assertions.
- `node tools/ci/stage4-mt-cross-verify.js`:
  - `--target linux-x64`: 5/5 native pass (`mt_heap_8thread_handoff`, `mt_heap_cross_copy_stress`, `mt_heap_cross_thread_uaf_trap`, `mt_heap_double_free_trap`, `mt_heap_cap_128m_trap`).
  - `--target win64-coff --compile-only`: 5/5 pass (`offline-coff-objdump`).
  - `--target arm64-macho --compile-only`: 5/5 pass (`offline-structural`).
  - `--target arm64-elf --compile-only`: 5/5 pass (`offline-structural`).
  - Note: macOS (`clang`/Apple Silicon) and Windows (`cl.exe /W4 /WX`) `#if` branches of `runtime-stage4-fast.c` and `runtime-stage4-mt.c` are ready for native CI execution (not natively executed on this Linux x64 host).
