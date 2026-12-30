# `runellec-simd.runelle` — Self-Hosted Runelle AVX2 SIMD ELF64 Compiler

`bootstrap/linux/x64/runellec-simd.runelle` is a **100% self-hosted x86-64 AVX2 SIMD ELF64 compiler written in pure `#219`-compatible Runelle** (`19,447` bytes, strictly under `#219`'s `65,536`-byte limit).

It compiles cleanly via both `stage3` (`#219`, pinned `3b5925c8...`) and `runellec` (`bootstrap/linux/x64/runellec.runelle`) under `PATH=/usr/bin:/bin` — using **zero Node.js, zero Rust, zero LLVM, zero GCC, and zero GNU `as`** in Runelle-to-`.o` compilation — into a standalone native Linux x86-64 compiler (`rc_simd`, `libc.so.6`-only, `GNU_STACK RW`). Running `rc_simd` reads a Runelle SIMD manifest or kernel selection from stdin and structurally emits a complete **zero-relocation, non-executable-stack Linux x86-64 ELF64 `.o`** containing the verified checked AVX2 kernels, **byte-for-byte identical** to `p5-simd-x64/compiler/experimental/simd-x64` (`2,114` bytes for all 4 kernels, `.text` = `1,474` bytes).

## Artifact Pins & Code Sizes

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| `bootstrap/linux/x64/runellec-simd.runelle` | `19,447` | `200da90c0b4444eaaa633386a51f6d5df4c4e3a882be49310a7d5b1fd66ddcfd` |
| `rc_simd.raw` (`stage3` `#219` output) | `42,089` | `630e7d1ae1384d5558a9d7a8e6d9ea728db85be7f2463c6bbd0a57d3761f52ef` |
| `rc_simd.o` (`runellec` direct ELF64, zero GNU `as`) | `43,009` | `48622a696210fb74fd06cec6046f64ba68f8be2dedc5cf091a350d310e851b53` |
| `runelle-simd.o` (4-kernel AVX2 ELF64 `.o`, zero relocs) | `2,114` | `3900b11e40054fa5af3ab7189c95fcf62f73b81025e3bfddb41a6840bf4136e8` |

Per-symbol `.text` layout in emitted `runelle-simd.o` (16-byte aligned, zero `.rodata`, zero relocations):

| Symbol | Offset | Size (bytes) |
| --- | ---: | ---: |
| `checked_add_i32_avx2` | `0` | `232` |
| `checked_sum_i32_avx2` | `240` | `378` |
| `checked_dot_i32_avx2` | `624` | `530` |
| `bytes_scan_json_avx2` | `1168` | `306` |
| **Total `.text`** | — | **`1,474`** |
| **Total ELF64 `.o`** (5 sections, `.note.GNU-stack` flags `0`) | — | **`2,114`** |

## Architecture

`runellec-simd.runelle` is strictly `#219`-compatible (`<= 5`-letter lowercase identifiers, `<= 4` parameters per `art`, single trailing `return`, no `//` comments) and structured into four clean layers (zero hardcoded machine-code blobs):

1. **Structural x86-64 + VEX2/VEX3 AVX2 Assembler**:
   - General REX (`rex`), ModRM (`mrm`), SIB (`sib`), memory addressing (`mem`), and 2-byte (`0xC5`) / 3-byte (`0xC4`) VEX prefix (`vexem`, `vex`, `vexm`) encoders.
   - Structural scalar and AVX2 instruction emitters (`vld`/`vmovdqu`, `vst`, `vpadd`/`vpaddd`, `vpadq`/`vpaddq`, `vpmul`/`vpmuldq`, `vpabs`/`vpabsd`, `vpmax`/`vpmaxud`, `vpsxd`/`vpmovsxdq`, `vpceq`/`vpcmpeqb`, `vpcgt`/`vpcmpgtb`, `vpmsk`/`vpmovmskb`, `vpbrb`/`vpbroadcastb`, `vexti`/`vextracti128`, `vsrlq`/`vpsrlq`, `vsrdq`/`vpsrldq`, `vzero`/`vzeroupper`, `bsfd`, etc.).
   - Per-kernel label table + forward/backward `rel32` branch fixup resolver (`lbl`, `rel`, `rslv`).
2. **Checked AVX2 Kernel Emitters** (SysV AMD64 `{ rax: value|fault, rdx: remaining_fuel }`, `vzeroupper` on every AVX2 exit path — 6 sites total):
   - `checked_add_i32_avx2`: 8-wide `vpaddd` + signed overflow predicate `((a ^ sum) & (b ^ sum)) < 0` via `vpxor`/`vpand`/`vpmovmskb`/`test 0x88888888` + exact sequential scalar tail/trap locator.
   - `checked_sum_i32_avx2`: 8-wide widened `vpmovsxdq`/`vpaddq` + exact unsigned `vpabsd`/`vpmaxud` prefix-overflow guard (`maxAbs * n <= INT32_MAX`) + exact sequential fallback catching canceling overflows like `[INT_MAX, 1, -1]`.
   - `checked_dot_i32_avx2`: 8-wide widened `vpmuldq`/`vpaddq` (even + shifted odd lanes) + exact unsigned `vpabsd`/`vpmaxud` guard (`maxAbsA * maxAbsB * n <= INT32_MAX`) + exact sequential checked multiply-add fallback.
   - `bytes_scan_json_avx2`: 32 B/iter `vpcmpeqb` (`"`, `\`) + signed `vpcmpgtb` (`0x20 > b <=> b < 0x20 || b >= 0x80`) + `vpor`/`vpmovmskb`/`bsf` with exact per-byte fuel accounting.
3. **Runelle SIMD Manifest Parser (`parse`)**:
   - Empty stdin or `all` emits all 4 kernels.
   - Accepts Runelle spell-like or standard manifests (with `//` line comments), e.g.:
     ```runelle
     domain simd avx2 {
       export art checked_add_i32_avx2
       export art checked_sum_i32_avx2
       export art checked_dot_i32_avx2
       export art bytes_scan_json_avx2
     }
     ```
   - Supports single-kernel (`add`, `sum`, `dot`, `json`) or subset (`system simd { art sum; art dot; }`) selection; rejects unknown identifiers, malformed characters, or empty kernel selections cleanly with exit code `2`.
4. **Dynamic Multi-Symbol ELF64 `.o` Packer (`mkstr`, `sect`, `elf`)**:
   - Builds `.strtab`, 5 section headers (`SHT_NULL`, `.text`, `.symtab`, `.strtab`, `.note.GNU-stack`), dynamic `STB_GLOBAL | STT_FUNC` symbol entries, 16-byte padding, and `.text` directly to stdout with zero relocations.

## Verification Summary (`runellec-simd.test.js`)

All compiler invocations run under `PATH=/usr/bin:/bin` with `timeout: 15000` and `setpriv --no-new-privs prlimit --cpu=5`:

- `9/9` test cases/subtests passing (`0` failures, `0` skipped).
- Both `stage3`-compiled (`rc_simd_s3`) and `runellec`-compiled (`rc_simd`, zero GNU `as`) binaries emit byte-for-byte identical `runelle-simd.o` (`2,114` B, SHA-256 `3900b11e...`).
- Exact byte-for-byte match against `p5-simd-x64` for all 4 kernels (`2,114` B) and every single-kernel object (`add`: `728` B, `sum`: `874` B, `dot`: `1,026` B, `json`: `802` B), plus subset (`sum dot`) link-and-run and negative manifest exit-`2` rejection.
- `readelf -r` confirms zero relocations; `readelf -S`/`-l` confirm non-executable `GNU_STACK RW`; `objdump -d -M intel` confirms all 14 AVX2 mnemonics + 6 `vzeroupper` sites.
- Linked C parity harness: **`29,383` assertions passed** (null/bounds traps, sizes `0..4096`, `mprotect(PROT_READ)` + `PROT_NONE` guard pages, unaligned `+1/+3/+7` offsets, `INT_MIN`/`INT_MAX`/canceling traps, exact fuel boundaries, in-place aliasing, exhaustive 256-byte JSON scan across lanes `0..35`, and 250 seeded fuzz trials).
- `runtime/tensor` parity: `40/40` exact matches (`add`, `sum`, `dot` across sizes `1..4096` and overflow traps).

## 15-Trial Paired Interleaved Benchmark (`results-selfhost-simd.json`)

Measured by `node bootstrap/linux/x64/bench-selfhost-simd.js` on `Intel(R) Xeon(R) CPU @ 2.30GHz` (`linux-x64`, kernel `6.18.65`, `gcc 13.3.0`, `clang 18.1.3`, `rustc 1.100.0`, `Node v22.23.5`).

Methodology:
- All 6 implementations share the exact same C host harness compiled with `gcc -O2`, 64-byte aligned buffers (`posix_memalign`), fixed `xorshift32` seed (`0x123456789abcdef1`), warmup iterations, `CLOCK_MONOTONIC` timing, and volatile sinks.
- 15 rotated interleaved paired trials across 8 workloads (`720/720` per-trial `(value, fuel, out_hash)` parity checks passed, `0` mismatches).
- All 6 binaries report identical median peak RSS (`3,532 KB`) across all 8 workloads.
- Competitors execute the exact checked sequential Runelle semantics (`__builtin_add_overflow`, `__builtin_mul_overflow`, Rust `checked_add`/`checked_mul` with `-C overflow-checks=on`, byte-by-byte JSON scan with per-step fuel).
- Speedup columns report `competitor_median_ms / selfhost_runelle_avx2_median_ms` (`> 1.0x` means self-hosted Runelle AVX2 is faster).

| Workload | Self-Hosted Runelle AVX2 | gcc -O2 | gcc -O3 -march=native | clang -O2 | clang -O3 -march=native | rustc -O3 checked |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `add_4096` | 46.69 GB/s (12.63 ms) | 13.10 GB/s (3.56x) | 9.89 GB/s (4.72x) | 13.10 GB/s (3.56x) | 12.86 GB/s (3.63x) | 14.13 GB/s (3.30x) |
| `add_16384` | 48.10 GB/s (12.26 ms) | 12.96 GB/s (3.71x) | 9.79 GB/s (4.91x) | 12.89 GB/s (3.73x) | 12.93 GB/s (3.72x) | 14.48 GB/s (3.32x) |
| `sum_4096` | 25.61 GB/s (10.24 ms) | 4.88 GB/s (5.25x) | 4.81 GB/s (5.32x) | 4.13 GB/s (6.20x) | 4.13 GB/s (6.20x) | 4.86 GB/s (5.27x) |
| `sum_16384` | 23.48 GB/s (11.17 ms) | 4.79 GB/s (4.90x) | 4.74 GB/s (4.95x) | 4.33 GB/s (5.42x) | 4.35 GB/s (5.39x) | 4.86 GB/s (4.83x) |
| `dot_4096` | 37.15 GB/s (10.58 ms) | 6.65 GB/s (5.59x) | 6.58 GB/s (5.65x) | 6.02 GB/s (6.17x) | 6.16 GB/s (6.03x) | 6.81 GB/s (5.45x) |
| `dot_16384` | 34.23 GB/s (11.49 ms) | 6.21 GB/s (5.51x) | 6.64 GB/s (5.15x) | 6.19 GB/s (5.53x) | 6.23 GB/s (5.50x) | 6.88 GB/s (4.98x) |
| `json_4096` | 12.68 GB/s (6.46 ms) | 0.49 GB/s (26.08x) | 0.48 GB/s (26.32x) | 0.30 GB/s (41.87x) | 0.31 GB/s (41.15x) | 0.49 GB/s (26.02x) |
| `json_16384` | 13.28 GB/s (6.17 ms) | 0.49 GB/s (27.13x) | 0.48 GB/s (27.88x) | 0.31 GB/s (43.40x) | 0.30 GB/s (43.88x) | 0.49 GB/s (27.29x) |

## Reproducing

```bash
# Run full self-hosted AVX2 SIMD compiler verification suite:
node --test bootstrap/linux/x64/runellec-simd.test.js

# Run 15-trial paired interleaved benchmark (writes results-selfhost-simd.json):
node bootstrap/linux/x64/bench-selfhost-simd.js

# Verify macOS bridge SHA256 pins remain untouched:
sha256sum --quiet -c tools/macos/SHA256SUMS
```
