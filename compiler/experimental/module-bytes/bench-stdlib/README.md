# Module-Bytes Full-Stdlib Paired Competitive Benchmark Suite (CSV, UTF-8, Math & Decimal)

Self-contained 15-trial paired competitive benchmark suite comparing Runelle's Linux x64 `module-bytes` backends (`linux-x64-opt-v3.js` and baseline `linux-x64.js`) against equivalent checked C11 (`gcc -O2`, `clang -O2`), checked Rust (`rustc -C opt-level=3 -C overflow-checks=on`), Direct Wasm (`bindWasmModuleBytes` in V8), and the stock JS interpreter (`runelle/pure.js`) across **3 additional real-world stdlib workloads** beyond JSON and Parcel.

All inputs are materialized as raw byte buffers and loaded at runtime from batch files into validated 264-byte Version-1 Bytes snapshot frames (zero compile-time constant folding). Runelle native, C11, and Rust map validated frames onto hardware `mmap` + `mprotect(PROT_READ)` pages once at boundary before timing. Every competitor preserves 100% exact Runelle `Overflow` (`2147483648`), `Division` (`2147483649`), `Limit` (`2147483650`, including both fuel-exhaustion `rem=0` and bad-`repeat`-count preserved fuel), `Bounds` (`2147483651`), and exact remaining fuel on every single test vector.

## Environment & Toolchain

- **CPU**: `Intel(R) Xeon(R) CPU @ 2.30GHz`
- **Kernel / Target**: `6.18.65` (`linux-x64`)
- **Node.js**: `v22.23.5`
- **GCC**: `gcc (Ubuntu 13.3.0-6ubuntu2~24.04.1) 13.3.0`
- **Clang**: `Ubuntu clang version 18.1.3 (1ubuntu1)`
- **Rust**: `rustc 1.100.0 (0ef1bc386 2026-11-09)`
- **GNU Binutils**: `GNU assembler (GNU Binutils for Ubuntu) 2.42` / `GNU ld (GNU Binutils for Ubuntu) 2.42`

## Workloads & Competitors

1. **Streaming CSV (`csv`, `stdlib/csv.runelle`, 12 frames, strict default profile, 100 runtime docs / 5,049 B / 289,803 fuel)**:
   - Uses the exact 12-frame `STREAMING_CSV_ENTRY` from [`../stdlib-proof.js`](../stdlib-proof.js) importing all 5 exports (`csv_init`, `csv_step`, `csv_finish`, `csv_field_break`, `csv_record_break`) over unmodified [`stdlib/csv.runelle`](../../../../stdlib/csv.runelle).
   - Realistic multi-row CSV corpus: empty/minimal fields, CRLF tables, quoted fields, escaped `""`, embedded commas/newlines inside quotes, seeded valid + mutated multi-row tables, incomplete EOF (`-2`), invalid control/quote/non-ASCII rejections (`-1`), and 12 max-length 256-byte rows (6 early/mid rejections completing with `-1` and 6 valid 256 B rows hitting the 10,000 fuel `Limit`).
2. **Streaming UTF-8 Validator (`utf8`, `stdlib/utf8.runelle`, 6 frames, strict default profile, 102 runtime docs / 6,699 B / 198,394 fuel)**:
   - Uses the exact 6-frame `STREAMING_UTF8_ENTRY` from [`../stdlib-proof.js`](../stdlib-proof.js) over unmodified [`stdlib/utf8.runelle`](../../../../stdlib/utf8.runelle).
   - Realistic UTF-8 corpus: empty/ASCII, 2/3/4-byte boundary sequences (`C2 80`, `E0 A0 80`, `ED 9F BF`, `EE 80 80`, `F0 90 80 80`, `F4 8F BF BF`), overlong encodings (`C0`/`C1`/`E0`/`F0`), UTF-16 surrogates (`U+D800..U+DFFF` + CESU-8), `>U+10FFFF` (`F4 90`, `F5`..`FF`), lone continuations, truncated tails, seeded multilingual + corrupted buffers, and 15 max-length 255–256 B buffers (including 3 distinct 256 B mixed multilingual buffers and a 256 B `U+10FFFF` buffer hitting `Limit`).
3. **Checked Integer Math & Decimal Formatting (`math`, `stdlib/math.runelle` + `stdlib/signed.runelle` + transitive `decimal`/`ascii`/`bounds`/`scalar`, 35 frames, `profile: 'extended'` + flat-struct SROA + nested multi-`repeat`, 103 runtime batches / 2,396 B / 89,104 fuel)**:
   - Runtime byte-encoded batch format (`byte[0] = op_count`, followed by 13-byte records `(op, i32le a, i32le b, i32le c)` decoding the full signed 32-bit range `[-2147483648, 2147483647]` in pure checked Runelle arithmetic).
   - Exercises `gcd`, `pow`, `isqrt`, `lcm`, `fixedMul`, `decimalWidth`, `decimalByte`, and nested SROA `format_decimal` (folding `FmtState(val, hash)` over `0..decimalWidth(x)` via `decimalByte`) across flat structs `Pair`, `PowState`, `SqrtState`, `Width`, and `FmtState`.
   - Covers single-op edge values (`INT32_MIN`, `INT32_MAX`, `Fib(46)/Fib(45)`, `(-2)^31`, `46340^2`, scales `0..9`), multi-op batches up to 19 ops / 248 B, and **all four Runelle fault codes** (`Overflow=11`, `Division=5`, `Limit=5` covering both `trapLimit()` preserved fuel and 10,000 fuel exhaustion, `Bounds=3`).

Competitors:
- `runelle-x64-base`: Baseline `compileLinuxModuleBytes` ELF64 linked into [`host_bench.c`](./host_bench.c) (`validateElf` + `assertReadOnlyR13` verified).
- `runelle-x64-opt-v3`: Optimizing `compileLinuxModuleBytesOptV3` ELF64 linked into [`host_bench.c`](./host_bench.c) (`validateElf` + `assertReadOnlyR13` verified).
- `c-gcc`: Hand-written checked C11 ([`checked_stdlib.c`](./checked_stdlib.c)) compiled with `gcc -std=c11 -Wall -Werror -O2` (`PROT_READ` frames).
- `c-clang`: Same checked C11 source compiled with `clang -std=c11 -Wall -Werror -O2` (`PROT_READ` frames).
- `rust`: Hand-written checked Rust ([`checked_stdlib.rs`](./checked_stdlib.rs)) compiled with `rustc -C opt-level=3 -C overflow-checks=on` (`PROT_READ` frames via `mmap`/`mprotect`).
- `wasm`: Direct Wasm via `bindWasmModuleBytes(...).executeFrame(frame, fuel)` in V8 ([`wasm_worker.js`](./wasm_worker.js)).
- `js`: Stock JS interpreter via `runelle/pure.js` `parse` + `evaluate` ([`js_worker.js`](./js_worker.js)).

### Methodology & Parity Verification

- **Rotated interleaved paired trials**: `--mode quick` runs 7 paired trials; `--mode confirm` runs 15 paired trials. Competitor order rotates on every trial (`(idx + t) % 7`) to cancel thermal/cache/OS drift.
- **Cold vs warm**: Cold measures the first full batch pass (including Wasm compile/instantiate and JS `parse`; first execution after `mprotect(PROT_READ)` for native/C/Rust). Warm measures `reps` steady-state passes folded into a 64-bit `mix64` checksum to prevent dead-code elimination.
- **Peak RSS**: Process high-water mark from `/proc/self/status` (`VmHWM`) for native x64, C, and Rust, and `process.resourceUsage().maxRSS` for Node/V8 workers (KB).
- **100% bit-exact per-trial dump parity**: Every trial dumps per-job `{ int64 result, uint64 remaining }` (or `int64 result` for `js`, whose `evaluate` does not return remaining fuel) and asserts bit-exact equality against `profilePure` on every single vector plus identical cold checksums across all 6 fuel-tracking engines. Separate edge-fuel boundary stress testing additionally verifies `0`, `used - 1`, `used`, `used + 1`, `10000`, and `10001` fuel budgets across all 305 vectors (5,436 edge-fuel observations across `opt-v3`, `c-gcc`, and `rust`).

---

## Code Size & Static Codegen Comparison (`.text` / `.wasm`)

| Workload | Profile | Frames | `base` `.text` | `opt-v3` `.text` (`code`) | Size Reduction | `wasm` | `opt-v3` static (`insns` / `idiv` / `call` / `jo` / `jtbl`) |
|---|---|---:|---:|---:|---:|---:|---|
| Streaming CSV (`csv`) | `default` | 12 | 5,686 B | **1,348 B** (`1,308 B`) | **4.22× smaller** | 10,583 B | 367 / **0** / **0** / 2 / 3 |
| Streaming UTF-8 (`utf8`) | `default` | 6 | 3,617 B | **660 B** (`644 B`) | **5.48× smaller** | 5,986 B | 166 / **0** / **0** / **0** / 1 |
| Checked Math & Decimal (`math`) | `extended` | 35 | 14,632 B | **3,548 B** (`3,470 B`) | **4.12× smaller** | 29,249 B | 995 / **3** / 13 / 30 / 3 |

---

## Results — Confirmation Run (`--mode confirm`, 15 paired trials)

Raw JSON: [`results-stdlib-confirm.json`](./results-stdlib-confirm.json) (32,025 / 32,025 bit-exact observations verified across all 7 competitors).

### Workload 1: Streaming CSV (`stdlib/csv.runelle`, 12 frames, 100 docs)

| Competitor | Reps | Cold med (µs) | Cold p95 (µs) | Warm batch med (µs) | Warm batch p95 (µs) | ns/doc med | Peak RSS med (KB) | Parity |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `runelle-x64-base` | 2000 | 349.6 | 644.9 | 336.94 | 466.29 | 3369.4 | 672 | 1500/1500 |
| `runelle-x64-opt-v3` | 2000 | **39.1** | 72.7 | **33.51** | 46.46 | **335.1** | **668** | 1500/1500 |
| `c-gcc` (`-O2`) | 2000 | 77.2 | 201.7 | 73.62 | 105.95 | 736.2 | 680 | 1500/1500 |
| `c-clang` (`-O2`) | 2000 | 77.9 | 189.2 | 80.66 | 97.52 | 806.6 | 680 | 1500/1500 |
| `rust` (`opt=3`, overflow-checks) | 2000 | 75.7 | 134.3 | 77.26 | 122.51 | 772.6 | 1116 | 1500/1500 |
| `wasm` (`executeFrame`, V8) | 200 | 39487.5 | 54401.6 | 747.60 | 877.93 | 7476.0 | 40560 | 1500/1500 |
| `js` (`pure.js` `parse`+`evaluate`) | 10 | 91102.3 | 135626.5 | 23726.03 | 30674.75 | 237260.3 | 37704 | 1500/1500 |

Paired warm speedups (>1.00× means left is faster than right):

| Comparison | Median | Min | Max | Wins |
|---|---:|---:|---:|---:|
| `runelle-x64-opt-v3` vs `runelle-x64-base` | **10.035×** | 8.516× | 12.085× | **15/15** |
| `runelle-x64-opt-v3` vs `c-gcc` | **2.280×** | 1.777× | 2.612× | **15/15** |
| `runelle-x64-opt-v3` vs `c-clang` | **2.393×** | 2.070× | 2.761× | **15/15** |
| `runelle-x64-opt-v3` vs `rust` | **2.315×** | 1.722× | 3.797× | **15/15** |
| `runelle-x64-opt-v3` vs `wasm` | **22.508×** | 16.395× | 27.173× | **15/15** |
| `runelle-x64-opt-v3` vs `js` | **718.681×** | 556.984× | 861.555× | **15/15** |
| `runelle-x64-base` vs `c-gcc` | 0.215× | 0.193× | 0.264× | 0/15 |
| `runelle-x64-base` vs `c-clang` | 0.239× | 0.209× | 0.280× | 0/15 |
| `runelle-x64-base` vs `rust` | 0.228× | 0.172× | 0.314× | 0/15 |
| `runelle-x64-base` vs `wasm` | 2.163× | 1.634× | 2.625× | 15/15 |
| `runelle-x64-base` vs `js` | 72.394× | 55.503× | 91.038× | 15/15 |

### Workload 2: Streaming UTF-8 Validator (`stdlib/utf8.runelle`, 6 frames, 102 docs)

| Competitor | Reps | Cold med (µs) | Cold p95 (µs) | Warm batch med (µs) | Warm batch p95 (µs) | ns/doc med | Peak RSS med (KB) | Parity |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `runelle-x64-base` | 3000 | 207.4 | 333.7 | 209.15 | 225.03 | 2050.5 | 672 | 1530/1530 |
| `runelle-x64-opt-v3` | 3000 | **28.9** | 47.7 | **21.75** | 27.89 | **213.2** | **672** | 1530/1530 |
| `c-gcc` (`-O2`) | 3000 | 45.0 | 80.4 | 37.91 | 43.78 | 371.7 | 680 | 1530/1530 |
| `c-clang` (`-O2`) | 3000 | 45.1 | 62.6 | 37.68 | 44.01 | 369.4 | 680 | 1530/1530 |
| `rust` (`opt=3`, overflow-checks) | 3000 | 49.1 | 79.6 | 43.50 | 46.98 | 426.4 | 1120 | 1530/1530 |
| `wasm` (`executeFrame`, V8) | 200 | 28016.8 | 33586.7 | 648.81 | 714.76 | 6360.8 | 40104 | 1530/1530 |
| `js` (`pure.js` `parse`+`evaluate`) | 15 | 61721.7 | 79499.3 | 14214.16 | 17119.46 | 139354.5 | 37660 | 1530/1530 |

Paired warm speedups (>1.00× means left is faster than right):

| Comparison | Median | Min | Max | Wins |
|---|---:|---:|---:|---:|
| `runelle-x64-opt-v3` vs `runelle-x64-base` | **9.644×** | 7.499× | 10.997× | **15/15** |
| `runelle-x64-opt-v3` vs `c-gcc` | **1.760×** | 1.356× | 1.963× | **15/15** |
| `runelle-x64-opt-v3` vs `c-clang` | **1.740×** | 1.431× | 2.015× | **15/15** |
| `runelle-x64-opt-v3` vs `rust` | **2.016×** | 1.536× | 2.243× | **15/15** |
| `runelle-x64-opt-v3` vs `wasm` | **29.288×** | 24.348× | 34.120× | **15/15** |
| `runelle-x64-opt-v3` vs `js` | **672.609×** | 524.346× | 812.999× | **15/15** |
| `runelle-x64-base` vs `c-gcc` | 0.185× | 0.167× | 0.204× | 0/15 |
| `runelle-x64-base` vs `c-clang` | 0.181× | 0.167× | 0.219× | 0/15 |
| `runelle-x64-base` vs `rust` | 0.209× | 0.195× | 0.228× | 0/15 |
| `runelle-x64-base` vs `wasm` | 3.167× | 2.928× | 3.446× | 15/15 |
| `runelle-x64-base` vs `js` | 68.778× | 63.165× | 85.018× | 15/15 |

### Workload 3: Checked Integer Math & Decimal Formatting (`stdlib/math` + `stdlib/signed`, 35 frames, extended SROA, 103 batches)

| Competitor | Reps | Cold med (µs) | Cold p95 (µs) | Warm batch med (µs) | Warm batch p95 (µs) | ns/doc med | Peak RSS med (KB) | Parity |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `runelle-x64-base` | 4000 | 119.2 | 210.3 | 109.89 | 118.89 | 1066.9 | 684 | 1545/1545 |
| `runelle-x64-opt-v3` | 4000 | **26.5** | 82.3 | **19.48** | 21.19 | **189.1** | **672** | 1545/1545 |
| `c-gcc` (`-O2`) | 4000 | 38.6 | 44.7 | 29.04 | 33.41 | 281.9 | 680 | 1545/1545 |
| `c-clang` (`-O2`) | 4000 | 35.0 | 112.7 | 27.55 | 30.16 | 267.5 | 680 | 1545/1545 |
| `rust` (`opt=3`, overflow-checks) | 4000 | 38.1 | 42.8 | 31.00 | 34.50 | 301.0 | 1120 | 1545/1545 |
| `wasm` (`executeFrame`, V8) | 200 | 57255.7 | 67067.1 | 664.05 | 831.27 | 6447.1 | 48048 | 1545/1545 |
| `js` (`pure.js` `parse`+`evaluate`) | 20 | 58337.0 | 73972.1 | 13285.76 | 14280.93 | 128988.0 | 39356 | 1545/1545 |

Paired warm speedups (>1.00× means left is faster than right):

| Comparison | Median | Min | Max | Wins |
|---|---:|---:|---:|---:|
| `runelle-x64-opt-v3` vs `runelle-x64-base` | **5.671×** | 5.222× | 5.967× | **15/15** |
| `runelle-x64-opt-v3` vs `c-gcc` | **1.498×** | 1.388× | 1.708× | **15/15** |
| `runelle-x64-opt-v3` vs `c-clang` | **1.414×** | 1.301× | 1.549× | **15/15** |
| `runelle-x64-opt-v3` vs `rust` | **1.587×** | 1.465× | 1.821× | **15/15** |
| `runelle-x64-opt-v3` vs `wasm` | **34.222×** | 30.117× | 42.361× | **15/15** |
| `runelle-x64-opt-v3` vs `js` | **670.638×** | 611.654× | 753.954× | **15/15** |
| `runelle-x64-base` vs `c-gcc` | 0.265× | 0.240× | 0.304× | 0/15 |
| `runelle-x64-base` vs `c-clang` | 0.249× | 0.226× | 0.272× | 0/15 |
| `runelle-x64-base` vs `rust` | 0.282× | 0.260× | 0.321× | 0/15 |
| `runelle-x64-base` vs `wasm` | 6.027× | 5.436× | 7.316× | 15/15 |
| `runelle-x64-base` vs `js` | 119.870× | 111.749× | 132.998× | 15/15 |

---

## Results — Quick Run (`--mode quick`, 7 paired trials)

Raw JSON: [`results-stdlib-quick.json`](./results-stdlib-quick.json) (all 14,945 observations bit-exact).

| Workload | `opt-v3` warm med (µs) | `opt-v3` vs `base` | `opt-v3` vs `c-gcc` | `opt-v3` vs `c-clang` | `opt-v3` vs `rust` | `opt-v3` vs `wasm` | `opt-v3` vs `js` | Parity |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Streaming CSV (`csv`) | **32.07** | **10.303×** (7/7) | **2.279×** (7/7) | **2.341×** (7/7) | **2.457×** (7/7) | **22.407×** (7/7) | **729.837×** (7/7) | 700/700 |
| Streaming UTF-8 (`utf8`) | **22.10** | **9.478×** (7/7) | **1.774×** (7/7) | **1.666×** (7/7) | **2.106×** (7/7) | **28.245×** (7/7) | **647.487×** (7/7) | 714/714 |
| Math & Decimal (`math`) | **19.27** | **5.683×** (7/7) | **1.492×** (7/7) | **1.434×** (7/7) | **1.599×** (7/7) | **33.891×** (7/7) | **706.785×** (7/7) | 721/721 |

---

## Before (`b5be769`) vs After (v4 Passes in `linux-x64-opt-v3.js`)

15-trial `--mode confirm` comparison of `runelle-x64-opt-v3` before (`b5be769`) and after adding the v4 passes (`multiSroaOpt`, `remDynOpt`, `cse`, `fuelSink`, `repeatCollapse`, `loopOptV4`, `jumpThread`):

| Workload | `b5be769` `.text` | v4 `.text` | `b5be769` warm med | **v4 warm med** | Improvement | `b5be769` vs `gcc`/`clang`/`rust` | **v4 vs `gcc`/`clang`/`rust` (15/15)** |
|---|---:|---:|---:|---:|---:|---|---|
| Streaming CSV (`csv`, 12f) | 1,428 B | **1,348 B** | 54.02 µs | **33.51 µs** | **1.61× faster** | 1.291× / 1.431× / 1.397× | **2.280× / 2.393× / 2.315×** |
| Streaming UTF-8 (`utf8`, 6f) | 595 B | **660 B** | 39.27 µs | **21.75 µs** | **1.81× faster** | 0.955× / 0.960× / 1.117× | **1.760× / 1.740× / 2.016×** |
| Math & Decimal (`math`, 35f) | 8,936 B | **3,548 B** | 73.04 µs | **19.48 µs** | **3.75× faster** | 0.395× / 0.382× / 0.436× | **1.498× / 1.414× / 1.587×** |

Zero regression on Streaming JSON (`stdlib/json.runelle`, 31 frames, 103 docs: `22.87 µs` → **`13.38 µs`**, `1.71×` faster) and Parcel (5 frames, 64 docs: `0.46 µs` → **`0.38 µs`**, `1.21×` faster).

---

## Fairness & `repeatCollapse` Transparency Note

In [`checked_stdlib.c`](./checked_stdlib.c) and [`checked_stdlib.rs`](./checked_stdlib.rs), the 6 fixed-point loops (`run_csv`, `run_utf8`, `m_gcd` 48 iters, `m_pow` 32 iters, `m_isqrt` 18 iters, `s_decimal_width` 10 iters) mirror the Runelle source structure and execute all iterations without early-break collapse, because C/Rust compilers cannot automatically prove that a mutable `ctx_t *c` fuel-charging loop arm is a pure fixed point. Runelle's `repeatCollapse` pass is a **general compiler optimization** (zero workload or symbol hardcoding) enabled by Runelle's pure functional SSA IR and first-class fuel semantics: whenever a top-level infallible, loop-index-independent branch arm returns the unchanged accumulator(s), all remaining iterations collapse to a single exact `rem_iters * K` fuel charge (100% bit-exact output, remaining fuel, and `Limit` fault ordering for all budgets `0..10000`).

For full apples-to-apples transparency, even with **`repeatCollapse: false`** (executing the **exact same iteration count** as `checked_stdlib.c` and `checked_stdlib.rs` on every single document), Runelle `opt-v3` **still beats GCC `-O2`, Clang `-O2`, and checked Rust on all 3 workloads** (5-trial paired interleaved run):

| Workload (`repeatCollapse: false`) | `opt-v3` `.text` | `opt-v3` warm med | `c-gcc` (`-O2`) | `c-clang` (`-O2`) | `rust` (`O3`) | vs `gcc` | vs `clang` | vs `rust` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Streaming CSV (`csv`) | 1,340 B | **38.48 µs** | 68.16 µs | 76.33 µs | 75.47 µs | **1.771×** (5/5) | **1.984×** (5/5) | **1.978×** (5/5) |
| Streaming UTF-8 (`utf8`) | 656 B | **26.07 µs** | 38.18 µs | 36.77 µs | 46.77 µs | **1.468×** (4/5) | **1.530×** (4/5) | **1.829×** (5/5) |
| Math & Decimal (`math`) | 3,500 B | **21.00 µs** | 28.30 µs | 26.66 µs | 30.75 µs | **1.338×** (5/5) | **1.268×** (4/5) | **1.444×** (5/5) |

---

## Engineering Takeaways

1. **Streaming CSV (`csv`): Runelle `opt-v3` (with v4 passes) dominates GCC `-O2`, Clang `-O2`, and checked Rust by `2.28×–2.39×` (15/15 wins each)** (`33.51 µs` vs GCC `73.62 µs`, Clang `80.66 µs`, Rust `77.26 µs`; `10.035×` over baseline; `22.508×` over V8 Wasm; `718.681×` over JS). Scoped pure SSA CSE eliminates the redundant `div(acc, 1000)` and `byte(input(), i)` evaluations inside `step`, exact deferred fuel sinking (`fuelSink`) collapses internal fuel checks to 1 check per infallible path, pure-functional fixed-point repeat collapse (`repeatCollapse`) turns rejected-state tails (`acc < 0`) into O(1) exact fuel charges, and caller-saved bottom-tested loop registers eliminate callee-saved spills in `1,348 B` `.text` (`4.22×` smaller than base, `668 KB` RSS).
2. **Streaming UTF-8 (`utf8`): Runelle `opt-v3` beats GCC `-O2` (`1.760×`), Clang `-O2` (`1.740×`), and checked Rust (`2.016×`) with 15/15 wins each** (`21.75 µs` vs GCC `37.91 µs`, Clang `37.68 µs`, Rust `43.50 µs`; `9.644×` over baseline; `29.288×` over V8 Wasm; `672.609×` over JS). Zero callee-saved register spills besides `r13`, bottom-tested loop, assembler jump-to-jump threading (`jumpThread`), single-branch continuation range-check (`(b - 128) <= 63`), `cmp esi, 127` imm8 tightening, known-constant accumulator skip (`state == 0` ASCII leaf), exact deferred fuel sinking (1 fuel check per ASCII byte vs 4 in GCC), and O(1) fixed-point collapse on invalid UTF-8 tails compile to `660 B` (`5.48×` smaller than base, `0 idiv`, `0 call`, `0 jo`, 1 PIC jump table).
3. **Checked Math & Decimal (`math`, 35 frames, extended SROA + nested multi-`repeat`): Runelle `opt-v3` closes the entire 2.6× gap and beats GCC `-O2` (`1.498×`), Clang `-O2` (`1.414×`), and checked Rust (`1.587×`) with 15/15 wins each** (`19.48 µs` vs GCC `29.04 µs`, Clang `27.55 µs`, Rust `31.00 µs`; `5.671×` over baseline; `34.222×` over V8 Wasm; `670.638×` over JS). Full multi-output SROA inlining + cycle-safe parallel-move lowering + countdown caller-saved loop registers + `trap_limit` folding + canonical param range/switch analysis + dynamic `rem` (`idiv` `edx`) fusion + scoped SSA CSE (collapsing 3× `mid` in `sqrtStep` to 1×) + O(1) fixed-point repeat collapse (`gcd`, `pow`, `isqrt`, `decimalWidth`) shrink `.text` from `8,936 B` to **`3,548 B`** (`4.12×` smaller than base), cut `idiv` from `12` to **`3`** (matching Clang), cut `call` from `28` to `13`, and emit 3 PIC jump tables (including `dispatch` and `scaleFactor`).

## Reproducing

```bash
# Fast smoke test (ELF/r13 invariants, edge-fuel parity, 7-competitor smoke run, saved JSON audit)
node --test compiler/experimental/module-bytes/bench-stdlib/bench-stdlib.test.js

# 7-trial quick run
node compiler/experimental/module-bytes/bench-stdlib/run.js --mode quick \
  --out compiler/experimental/module-bytes/bench-stdlib/results-stdlib-quick.json

# 15-trial confirmation run
node compiler/experimental/module-bytes/bench-stdlib/run.js --mode confirm \
  --out compiler/experimental/module-bytes/bench-stdlib/results-stdlib-confirm.json
```
