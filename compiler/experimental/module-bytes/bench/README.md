# Module-Bytes Paired Benchmark Suite & Verified Optimization Study (P5)

Self-contained paired benchmark suite comparing Runelle's Linux x64 `module-bytes` backend (baseline and opt-in optimized) against Direct Wasm (V8), the stock JS interpreter (`runelle/pure.js`), equivalent checked C11 (`gcc -O2` and `clang -O2`), and equivalent checked Rust (`rustc -C opt-level=3 -C overflow-checks=on`).

All inputs are loaded at runtime as owned 264-byte Version-1 Bytes snapshot frames (zero compile-time constant folding). Native x64, C, and Rust map validated frames onto hardware `PROT_READ` pages once at boundary before timing.

## Environment & Toolchain

- **CPU**: `Intel(R) Xeon(R) CPU @ 2.30GHz`
- **Kernel / Target**: `6.18.65` (`linux-x64`)
- **Node.js**: `v22.23.5`
- **GCC**: `gcc (Ubuntu 13.3.0-6ubuntu2~24.04.1) 13.3.0`
- **Clang**: `Ubuntu clang version 18.1.3 (1ubuntu1)`
- **Rust**: `rustc 1.100.0 (0ef1bc386 2026-11-09)`
- **GNU Binutils**: `GNU assembler (GNU Binutils for Ubuntu) 2.42` / `GNU ld (GNU Binutils for Ubuntu) 2.42`

## Workloads & Competitors

1. **Streaming JSON (`stdlib/json.runelle`, 31 reachable frames, 103 runtime docs)**:
   - Full `JSON_CORPUS`: empty/whitespace, primitives, integers/decimals/exponents, escaped strings (`\b\f\n\r\t`, `\uXXXX`), valid and invalid UTF-8 (2/3/4-byte boundaries, overlongs, surrogates, `>U+10FFFF`), nested objects/arrays up to depth 16 (accepted) and 17 (rejected), exact 256-byte completing payloads, and `Limit`-hitting 256-byte payloads (10,000 fuel cap).
2. **Parcel/Bytes (`parcel`, 5-frame graph, 1,025 runtime vectors)**:
   - Lengths `0..256` filled with `255` (`257` vectors) plus byte substitutions `0..255` at indices `0..2` of `[13, 34, 7]` (`768` vectors) = `1,025` vectors at 10,000 fuel.

Competitors:
- `runelle-x64-base`: Baseline `encodeLinuxX64` ELF64 linked into [`host_bench.c`](./host_bench.c) (byte-identical to the independent GNU `as` oracle in [`../linux-assembly.js`](../linux-assembly.js)).
- `runelle-x64-opt`: Opt-in [`../linux-x64-opt.js`](../linux-x64-opt.js) ELF64 linked into [`host_bench.c`](./host_bench.c).
- `c-gcc`: Hand-written checked C11 ([`checked_json_parcel.c`](./checked_json_parcel.c)) compiled with `gcc -std=c11 -Wall -Werror -O2`.
- `c-clang`: Same checked C11 source compiled with `clang -std=c11 -Wall -Werror -O2`.
- `rust`: Hand-written checked Rust ([`checked_json_parcel.rs`](./checked_json_parcel.rs)) compiled with `rustc -C opt-level=3 -C overflow-checks=on`.
- `wasm`: Direct Wasm via `bindWasmModuleBytes(...).executeFrame(frame, fuel)` in V8 ([`wasm_worker.js`](./wasm_worker.js)).
- `js`: Stock JS interpreter via `runelle/pure.js` `parse` + `evaluate` ([`js_worker.js`](./js_worker.js)).

### Methodology & Fairness Notes

- **Interleaved paired trials**: `--mode quick` runs 7 paired trials; `--mode confirm` runs 15 paired trials. Competitor execution order rotates on every trial (`(idx + t) % N`) to cancel thermal/cache/OS drift.
- **Cold vs warm**: Cold measures the first full batch pass (including module compile/instantiate for Wasm and `parse` for JS; first execution after `PROT_READ` mapping for native/C/Rust). Warm measures `reps` steady-state passes with a 64-bit mixing checksum to prevent dead-code elimination.
- **Peak RSS**: True process high-water mark read from `/proc/self/status` (`VmHWM`) for native x64, C, and Rust, and `process.resourceUsage().maxRSS` for Node/V8 workers (all in KB).
- **Exact parity**: Every trial dumps per-job `{ int64 result, uint64 remaining }` (or `int64 result` for `js`, since `runelle/pure.js` `evaluate` does not return remaining fuel on success; exact fuel for Runelle reference is separately verified via `tools/profiler.js` `profilePure`). Every single job of every trial is asserted bit-exact against `profilePure`.
- **JS API note**: `runelle/pure.js` exports `parse`, `evaluate`, `run`, `runResult`, and `runEnumResult` (no `runModules` export); the JS worker uses `parse` + `evaluate` directly to avoid re-parsing on every warm iteration and avoid profiler trace overhead.
- **Wasm boundary note**: `wasm` measures the shipped safe wrapper `executeFrame(frame, fuel)`, which validates and copies each 264-byte frame into linear memory on every call (explaining the high per-call cost on tiny `parcel` vectors), whereas native/C/Rust validate frames once at boundary onto `PROT_READ` memory before the hot loop.
- **Checked Rust vs C on `parcel`**: Rust compiles with `-C opt-level=3` and returns `Result<i32, i64>` in registers, allowing LLVM to inline `run_parcel` into the hot loop and replace `/ 10` with a multiply-shift. C compiles with `-O2` (as specified) and passes `ctx_t *` through checked helpers. Both enforce exact Runelle `Overflow` (`2147483648`), `Division` (`2147483649`), `Limit` (`2147483650`), `Bounds` (`2147483651`), and exact remaining fuel.

---

## Verified Compiler Optimization Study (`linux-x64-opt.js`)

### Transformations Implemented (Intra-Frame Only)

1. **Consecutive infallible fuel charge coalescing**: Merges `sub edi, k; jb limit` across straight-line runs of infallible ops (`charge`, `const`, `input`, `length`, `param`, `copy`, `not`, `eq`, `lt`) up to and including the next fallible/branching/call op's own `cost`. Because `Limit` always sets remaining fuel `edi = 0` and none of the coalesced ops can produce `Overflow`/`Division`/`Bounds`, observe `edi`, branch, or call, exact fault fuel and ordering are mathematically preserved for every input and every fuel budget `0..10001`.
2. **Pure operand forwarding & immediate encodings**: Forwards `const`, `param`, `input`, and `copy` aliases directly into `add`/`sub`/`imul`/`cmp`/`push` using `imm8`/`imm32` and `[rbp+disp]` operands (including operand swap for `lt(imm, x)` → `cmp x, imm; setg/jle`).
3. **Compare/not-to-branch fusion**: Fuses single-use `eq`/`lt`/`not` consumed by an immediately following `if` into direct `cmp ...; jne/jge/jle alt` or `test ...; jne alt`, eliminating `setcc; movzx; store; load; test`.
4. **Constant-divisor `idiv` guard elimination**: When the divisor is a compile-time constant `c !== 0 && c !== -1`, skips the provably unreachable `div0` and `INT_MIN / -1` checks while retaining exact signed `cdq; idiv ecx` for all `int32_t` values (including negatives).
5. **Single-use `eax` forwarding & dead stack-slot elimination**: Tracks `eaxSlot` across straight-line code and compacts stack frames to only spilled slots (`fsize = 0` with omitted `sub rsp` for leaf frames with zero spills).
6. **Strict `r13` read-only invariant preserved**: Uses the exact existing instruction forms for `length` and `byte`, passing `assertReadOnlyR13` and `validateElf` unchanged.

### Code Size Reduction

| Program | Frames | Baseline `.text` | Optimized `.text` | Reduction |
|---|---:|---:|---:|---:|
| Streaming JSON (`stdlib/json.runelle`) | 31 | 26,693 B | 9,200 B | **2.90× smaller** |
| Parcel/Bytes (`parcel`) | 5 | 1,034 B | 515 B | **2.01× smaller** |

### Verification Gate

- **1,723 / 1,723** exact 3-way observations (`json`: 614, `faults`: 66, `parcel`: 1,043) match Direct Wasm and `profilePure` on result value, fault code, and exact remaining fuel.
- **Additional edge-case tests** in [`../linux-x64-opt.test.js`](../linux-x64-opt.test.js): `div(INT_MIN, -1)`, `div(INT_MIN, 2)`, `div(x, 0)`, `lt(imm, x)` swap, `not`-fused `if`, non-commutative `sub(spilled, eax)`, computed `repeat` count, multi-arg `call` with `eax` last arg, and high slot count (`disp32`, >32 slots).
- **15 / 15** paired warm wins on Streaming JSON (**2.474× median**) and **15 / 15** paired warm wins on Parcel/Bytes (**1.630× median**), zero regressions.

### Decision: **KEPT (opt-in)**

Under the strict rejection rule, the optimization is **KEPT** because it delivers strong, consistent speedups on both workloads with 15/15 paired wins, zero regressions, ~2–3× smaller machine code, and 1,723/1,723 exact semantic/fuel/fault parity. It is exported as opt-in `compileLinuxModuleBytesOpt` / `encodeLinuxX64Opt` from [`../index.js`](../index.js), leaving baseline `encodeLinuxX64` / `compileLinuxModuleBytes` untouched so the existing byte-for-byte GNU `as` oracle verification in [`../proof.js`](../proof.js) and [`../module-bytes.test.js`](../module-bytes.test.js) remains completely unweakened.

---

## Results — Confirmation Run (`--mode confirm`, 15 paired trials)

Raw JSON: [`results-confirm.json`](./results-confirm.json)

### Streaming JSON (31 frames, 103 docs)

| Competitor | Reps | Cold med (µs) | Cold p95 (µs) | Warm batch med (µs) | Warm batch p95 (µs) | ns/doc med | Peak RSS med (KB) | Parity |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `runelle-x64-base` | 2000 | 134.3 | 314.0 | 122.85 | 151.32 | 1192.8 | 696 | 1545/1545 |
| `runelle-x64-opt` | 2000 | 60.6 | 94.5 | 49.01 | 56.99 | 475.8 | 676 | 1545/1545 |
| `c-gcc` (`-O2`) | 2000 | 34.9 | 111.3 | 24.95 | 40.04 | 242.3 | 680 | 1545/1545 |
| `c-clang` (`-O2`) | 2000 | 34.4 | 42.8 | 25.30 | 34.38 | 245.6 | 684 | 1545/1545 |
| `rust` (`opt=3`, overflow-checks) | 2000 | 39.2 | 69.8 | 30.51 | 37.66 | 296.2 | 1120 | 1545/1545 |
| `wasm` (`executeFrame`, V8) | 200 | 82361.2 | 139442.4 | 641.05 | 743.78 | 6223.8 | 48204 | 1545/1545 |
| `js` (`pure.js` `parse`+`evaluate`) | 10 | 56676.1 | 72466.9 | 10581.26 | 14929.09 | 102730.6 | 37592 | 1545/1545 |

Paired warm speedups (>1.00× means left is faster than right):

| Comparison | Median | Min | Max | Wins |
|---|---:|---:|---:|---:|
| `runelle-x64-opt` vs `runelle-x64-base` | **2.474×** | 2.156× | 3.124× | 15/15 |
| `runelle-x64-opt` vs `c-gcc` | 0.511× | 0.462× | 0.826× | 0/15 |
| `runelle-x64-opt` vs `c-clang` | 0.511× | 0.445× | 0.691× | 0/15 |
| `runelle-x64-opt` vs `rust` | 0.623× | 0.534× | 0.756× | 0/15 |
| `runelle-x64-opt` vs `wasm` | **12.967×** | 11.249× | 15.353× | 15/15 |
| `runelle-x64-opt` vs `js` | **202.526×** | 167.777× | 309.187× | 15/15 |
| `runelle-x64-base` vs `c-gcc` | 0.205× | 0.162× | 0.285× | 0/15 |
| `runelle-x64-base` vs `c-clang` | 0.206× | 0.163× | 0.282× | 0/15 |
| `runelle-x64-base` vs `rust` | 0.250× | 0.200× | 0.309× | 0/15 |
| `runelle-x64-base` vs `wasm` | 5.218× | 4.090× | 5.775× | 15/15 |
| `runelle-x64-base` vs `js` | 84.313× | 77.825× | 120.609× | 15/15 |

### Parcel/Bytes (5 frames, 1,025 vectors)

| Competitor | Reps | Cold med (µs) | Cold p95 (µs) | Warm batch med (µs) | Warm batch p95 (µs) | ns/doc med | Peak RSS med (KB) | Parity |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `runelle-x64-base` | 1000 | 71.7 | 80.2 | 61.96 | 83.04 | 60.5 | 928 | 15375/15375 |
| `runelle-x64-opt` | 1000 | 49.1 | 84.8 | 38.66 | 49.89 | 37.7 | 928 | 15375/15375 |
| `c-gcc` (`-O2`) | 1000 | 30.0 | 46.6 | 17.07 | 20.45 | 16.7 | 944 | 15375/15375 |
| `c-clang` (`-O2`) | 1000 | 30.0 | 33.7 | 16.56 | 26.62 | 16.2 | 944 | 15375/15375 |
| `rust` (`opt=3`, overflow-checks) | 1000 | 18.9 | 34.2 | 6.07 | 7.10 | 5.9 | 1380 | 15375/15375 |
| `wasm` (`executeFrame`, V8) | 20 | 31839.5 | 49873.8 | 5279.51 | 5626.26 | 5150.7 | 40288 | 15375/15375 |
| `js` (`pure.js` `parse`+`evaluate`) | 20 | 34396.1 | 42628.0 | 5694.07 | 6737.24 | 5555.2 | 38168 | 15375/15375 |

Paired warm speedups (>1.00× means left is faster than right):

| Comparison | Median | Min | Max | Wins |
|---|---:|---:|---:|---:|
| `runelle-x64-opt` vs `runelle-x64-base` | **1.630×** | 1.201× | 2.009× | 15/15 |
| `runelle-x64-opt` vs `c-gcc` | 0.436× | 0.325× | 0.522× | 0/15 |
| `runelle-x64-opt` vs `c-clang` | 0.434× | 0.319× | 0.644× | 0/15 |
| `runelle-x64-opt` vs `rust` | 0.159× | 0.122× | 0.176× | 0/15 |
| `runelle-x64-opt` vs `wasm` | **131.722×** | 105.662× | 149.689× | 15/15 |
| `runelle-x64-opt` vs `js` | **145.820×** | 115.910× | 179.165× | 15/15 |
| `runelle-x64-base` vs `c-gcc` | 0.270× | 0.201× | 0.319× | 0/15 |
| `runelle-x64-base` vs `c-clang` | 0.266× | 0.191× | 0.324× | 0/15 |
| `runelle-x64-base` vs `rust` | 0.099× | 0.073× | 0.115× | 0/15 |
| `runelle-x64-base` vs `wasm` | 85.724× | 59.160× | 91.918× | 15/15 |
| `runelle-x64-base` vs `js` | 91.218× | 68.422× | 110.692× | 15/15 |

---

## Results — Quick Run (`--mode quick`, 7 paired trials)

Raw JSON: [`results-quick.json`](./results-quick.json)

### Streaming JSON (31 frames, 103 docs)

| Competitor | Reps | Cold med (µs) | Cold p95 (µs) | Warm batch med (µs) | Warm batch p95 (µs) | ns/doc med | Peak RSS med (KB) | Parity |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `runelle-x64-base` | 2000 | 133.0 | 194.0 | 122.14 | 150.19 | 1185.8 | 696 | 721/721 |
| `runelle-x64-opt` | 2000 | 60.5 | 68.3 | 49.92 | 55.84 | 484.7 | 676 | 721/721 |
| `c-gcc` | 2000 | 35.3 | 72.8 | 25.15 | 27.00 | 244.2 | 680 | 721/721 |
| `c-clang` | 2000 | 34.1 | 42.6 | 25.06 | 28.69 | 243.3 | 684 | 721/721 |
| `rust` | 2000 | 38.9 | 68.8 | 31.44 | 38.67 | 305.2 | 1120 | 721/721 |
| `wasm` | 200 | 92998.1 | 105354.8 | 668.75 | 899.89 | 6492.7 | 48408 | 721/721 |
| `js` | 10 | 52238.6 | 68889.1 | 9885.90 | 10473.41 | 95979.6 | 37496 | 721/721 |

`runelle-x64-opt` vs `runelle-x64-base`: median **2.485×** (min 2.188×, max 2.859×, wins **7/7**).

### Parcel/Bytes (5 frames, 1,025 vectors)

| Competitor | Reps | Cold med (µs) | Cold p95 (µs) | Warm batch med (µs) | Warm batch p95 (µs) | ns/doc med | Peak RSS med (KB) | Parity |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `runelle-x64-base` | 1000 | 73.5 | 115.4 | 64.54 | 99.74 | 63.0 | 928 | 7175/7175 |
| `runelle-x64-opt` | 1000 | 48.7 | 116.6 | 38.39 | 42.51 | 37.5 | 932 | 7175/7175 |
| `c-gcc` | 1000 | 30.3 | 87.6 | 16.80 | 18.23 | 16.4 | 940 | 7175/7175 |
| `c-clang` | 1000 | 27.0 | 66.7 | 16.60 | 21.00 | 16.2 | 944 | 7175/7175 |
| `rust` | 1000 | 20.5 | 22.9 | 6.07 | 10.30 | 5.9 | 1380 | 7175/7175 |
| `wasm` | 20 | 32088.8 | 43211.5 | 5248.50 | 6096.07 | 5120.5 | 40068 | 7175/7175 |
| `js` | 20 | 31472.3 | 42688.9 | 5681.89 | 6754.50 | 5543.3 | 38344 | 7175/7175 |

`runelle-x64-opt` vs `runelle-x64-base`: median **1.679×** (min 1.476×, max 2.609×, wins **7/7**).

---

## Verified Compiler Optimization Study v2 (`linux-x64-opt-v2.js`)

Opt-in v2 optimizing Linux x64 ELF64 emitter ([`../linux-x64-opt-v2.js`](../linux-x64-opt-v2.js)) with every pass independently toggleable via `opts`. Leaves both baseline [`../linux-x64.js`](../linux-x64.js) and v1 [`../linux-x64-opt.js`](../linux-x64-opt.js) completely untouched.

### Passes Kept (Default ON — Proven Wins, Zero Regressions)

1. **Exact fuel-preserving inlining** (`inline: true`, `inlineMaxReal: 64`, `inlineDepthLimit: 6`, `inlineMaxFrameSteps: 6144`): Clones callee bodies into callers while preserving every `charge` and instruction `cost` in exact original evaluation order (mapping `param` costs to `charge` steps). Reduces static `call` instructions on Streaming JSON from **119 → 3** and on Parcel from **9 → 1**.
2. **Single-caller inlining** (`inlineSingleCaller: true`): Inlines non-`repeat` callees with exactly one call site across the module DAG (zero duplication, collapses `f26 → f25 → f24 → {f12,f14,f17,f20,f21,f23}` in Streaming JSON). In ablation: JSON **34.95 → 27.27 µs** while *shrinking* `.text` (`9,748 → 9,115 B`).
3. **Repeat-body inlining & register loop** (`inlineRepeat: true`, `repeatRegs: true`): Inlines the `repeat` callee directly into the loop body and keeps `count`, `index`, and `accumulator` in callee-saved `r15d`, `r14d`, and `ebx`. In ablation: `inlineRepeat` JSON **31.63 → 27.27 µs**; `repeatRegs` JSON **31.73 → 27.94 µs**.
4. **Exact signed truncating constant-divisor strength reduction** (`divMagic: true`): Replaces `cdq; idiv` for all positive constants `d >= 1` with shift-bias (`d = 2^k`) or Hacker's Delight Figure 10-1 signed multiply-high magic numbers (`fitsSigned32` and `unsignedM` paths). Achieves **zero `idiv`** instructions on both Streaming JSON (`d = 2, 262144`) and Parcel (`d = 10`). In ablation: JSON **28.81 → 27.27 µs**, Parcel **16.89 → 10.44 µs**.
5. **Exact signed remainder pattern folding** (`remPattern: true`): Folds single-use `sub(x, mul(div(x, 2^k), 2^k))` into branchless signed remainder, and fuses `eq(rem(x, 2), 1)` (both standalone and into `if`) into exact `(x & 0x80000001) == 1`. At `inl64`: JSON **26.78 → 25.58 µs** (−388 B `.text`).
6. **Exact constant folding & algebraic identities** (`constFold: true`): Folds non-trapping constant expressions, identities (`+0`, `-0`, `*1`, `*0`, `/1`), and constant-condition `if`s while preserving all fuel costs as `charge` steps. In ablation: JSON **39.28 → 38.84 µs** (−1,552 B `.text`).
7. **Sound 32-bit interval analysis** (`rangeOpt: true`): Propagates `[lo, hi]` intervals from `const`, `length` (`[0, 256]`), `byte` (`[0, 255]`), `eq`/`lt`/`not` (`[0, 1]`), loop index (`[0, MAX_REPEAT-1]`), and `if lt(x, y)` branch refinements. Skips provably unreachable `jo overflow`, coalesces fuel across proven-infallible ops, lowers non-negative `div(x, 2^k)` to `shr eax, k`, lowers non-negative `div(x, 10)` (`hi <= 1028`) to `imul eax, 205; shr eax, 11`, and drops sign fixups on non-negative magic division. In ablation: Parcel **15.13 → 10.44 µs** (−147 B `.text`), JSON **27.82 → 27.27 µs** (−269 B `.text`).
8. **Private register calling convention** (`regArgs: true`): Passes internal call parameters 0..4 in `esi, edx, r8d, r9d, r10d` (spilling `p5+` to stack; cycle-free conflict handling via stack temp save). In ablation: JSON **28.26 → 27.27 µs**.
9. **Zero-save caller-saved register allocation** (`callerRegAlloc: true`): Uses free caller-saved regs (`esi, edx, r8d, r9d, r10d`) for spilled slots in call-free frames (zero prologue/epilogue saves). In ablation: Parcel **11.06 → 10.44 µs**.
10. **Fuel coalescing across proven non-trapping const `div`** (`fuelCoalesceConstDiv: true`): Merges charges across constant `div` (`d !== 0 && d !== -1`), `rem_pow2`, and `mul(div(x, d), d)`. In ablation (`inl48`): Parcel **11.78 → 10.17 µs**, JSON **26.73 → 26.07 µs**.
11. **Constant non-negative byte-index check elimination** (`byteConstIdx: true`): Skips `test eax, eax; js bounds` when byte index is a non-negative constant while keeping exact `assertReadOnlyR13` upper-bound `cmp`/`movzx` forms. In ablation (`inl48`): Parcel **11.80 → 10.17 µs** (−24 B `.text`).
12. **Dead frame elimination** (`deadFrameElim: true`): Omits frames unreachable from entry after inlining. In ablation: JSON **49,514 B → 9,115 B** (**5.43× smaller**), **29.06 → 27.27 µs**; Parcel **570 B → 310 B**, **10.68 → 10.44 µs**.
13. **Minimal trampoline callee-saved saves** (`minimalTrampolineSaves: true`): Always saves/restores `r13` (exact `assertReadOnlyR13` form), and saves/restores `rbx, r12, r14, r15` only if used by at least one emitted frame (Parcel saves **only `r13`**). In ablation: JSON **27.81 → 27.27 µs**, Parcel **10.67 → 10.44 µs** (−32 B `.text`).
14. **Zero-compare peephole** (`peepholeTestZero: true`): Emits `test r, r` instead of `cmp r, 0`. At `inl64`: JSON **27.12 → 25.58 µs** (−4 B `.text`).

### Rejected Experiments (Honestly Measured — Default OFF)

| Experiment | Evidence (paired ablation) | Reason Rejected |
|---|---|---|
| `regAlloc: true` (callee-saved regs in frames) | Round 1: JSON 36.44 → 38.84 µs (−6.6%), Parcel 15.40 → 16.06 µs (−4.3%). Round 2 (`inl48`): JSON 26.07 → 26.52 µs (−1.7%), Parcel 10.17 → 10.37 µs (−2.0%). | 64-bit callee-saved prologue/epilogue saves/restores (`mov [rbp-disp], r64` / `mov r64, [rbp-disp]`) cost more than 32-bit `[rbp-4]` stack spills with x86 store-to-load forwarding in short frames. |
| `framelessLeaf: true` (omit `rbp` on zero-spill leaves) | Round 2 (`inl48`): Parcel 10.17 → 10.43 µs (−2.6%, +34 B `.text`); JSON 26.07 → 25.61 µs (+1.8%). | Regressed Parcel and duplicated `*_nf` fault stubs; rejected under zero-regression rule. |
| `inlineMaxReal >= 80` (`inl80`, `inl128`) | JSON (`calls: 3 → 1`): `inl64` 25.58 µs (11,647 B) vs `inl80` 26.50 µs (12,480 B) vs `inl128` 27.50 µs (12,480 B). | Code growth (+833 B) hurt I-cache/µop-cache performance past the `inl64` sweet spot. |
| `shortBranches: true` (rel8 jumps) | Not implemented in single-pass rel32 encoder. | Left off; single-pass rel32 keeps branch patching simple and bug-free. |

### Code Size Comparison (`.text` bytes)

| Program | Baseline `.text` | `opt` (v1) `.text` | `opt-v2` `.text` | `opt-v2` vs Base | `opt-v2` vs v1 | `idiv` (v1 → v2) | `call` (v1 → v2) |
|---|---:|---:|---:|---:|---:|---:|---:|
| Streaming JSON (`stdlib/json.runelle`) | 26,693 B | 9,200 B | **11,647 B** | **2.29× smaller** | 1.27× larger | 6 → **0** | 119 → **3** |
| Parcel/Bytes (`parcel`) | 1,034 B | 515 B | **310 B** | **3.34× smaller** | **1.66× smaller** | 3 → **0** | 9 → **1** |

### Verification Gate (`linux-x64-opt-v2.test.js`)

- **1,723 / 1,723** exact 3-way observations (`json`: 614, `faults`: 66, `parcel`: 1,043) match Direct Wasm and `profilePure` on result value, fault code, and exact remaining fuel, with hardware `mprotect(PROT_READ)` `r13` and `assertReadOnlyR13` + `validateElf` passing unchanged.
- **Zero `idiv`** asserted via `objdump -d -M intel` on Streaming JSON, Parcel, and all positive constant-divisor edge-case programs.
- **Dedicated signed-`div`/`mod` edge tests**: `INT_MIN`, `INT_MIN+1`, `-262145`, `-262144`, `-262143`, `-19`, `-10`, `-9`, `-3`, `-2`, `-1`, `0`, `1`, `2`, `3`, `9`, `10`, `19`, `262143`, `262144`, `262145`, `INT_MAX` across `d = 1, 2, 3, 5, 7, 10, 16, 262143, 262144, 262145, -1, -2, -10, 0`, plus `rem_pow2`, `rem(x, 10)`, and fused `eq(rem(x, 2), 1) → if`.
- **Additional edge tests**: register-arg swap (`g(b, a)`), 7-parameter calls (regs + stack spillover), `repeat` with zero/computed counts, `lt(imm, x)` swap, `not`-fused `if`, and high slot counts (`disp32`).

### Results — opt-v2 Confirmation Run (`--mode confirm`, 15 paired trials)

Raw JSON: [`results-opt-v2.json`](./results-opt-v2.json)

#### Streaming JSON (31 frames, 103 docs)

| Competitor | Reps | Cold med (µs) | Cold p95 (µs) | Warm batch med (µs) | Warm batch p95 (µs) | ns/doc med | Peak RSS med (KB) | Parity |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `runelle-x64-base` | 2000 | 133.3 | 362.4 | 122.28 | 139.87 | 1187.2 | 696 | 1545/1545 |
| `runelle-x64-opt` (v1) | 2000 | 60.2 | 317.0 | 49.77 | 62.37 | 483.2 | 676 | 1545/1545 |
| **`runelle-x64-opt-v2`** | 2000 | **36.6** | **89.1** | **25.55** | **27.55** | **248.0** | **680** | **1545/1545** |
| `c-gcc` (`-O2`) | 2000 | 34.6 | 35.6 | 24.86 | 26.22 | 241.3 | 684 | 1545/1545 |
| `c-clang` (`-O2`) | 2000 | 35.2 | 184.4 | 25.14 | 28.27 | 244.0 | 684 | 1545/1545 |
| `rust` (`opt=3`, overflow-checks) | 2000 | 39.2 | 114.0 | 30.86 | 37.34 | 299.6 | 1120 | 1545/1545 |
| `wasm` (`executeFrame`, V8) | 200 | 77052.0 | 87000.7 | 608.37 | 669.31 | 5906.5 | 47928 | 1545/1545 |
| `js` (`pure.js` `parse`+`evaluate`) | 10 | 51447.6 | 65371.8 | 9999.67 | 11441.25 | 97084.2 | 37384 | 1545/1545 |

Paired warm speedups (>1.00× means left is faster than right):

| Comparison | Median | Min | Max | Wins |
|---|---:|---:|---:|---:|
| `runelle-x64-opt-v2` vs `runelle-x64-opt` (v1) | **1.961×** | 1.766× | 2.431× | **15/15** |
| `runelle-x64-opt-v2` vs `runelle-x64-base` | **4.832×** | 4.352× | 5.461× | **15/15** |
| `runelle-x64-opt-v2` vs `c-gcc` | 0.966× | 0.913× | 1.036× | 3/15 |
| `runelle-x64-opt-v2` vs `c-clang` | 0.989× | 0.901× | 1.055× | 6/15 |
| `runelle-x64-opt-v2` vs `rust` | **1.240×** | 1.117× | 1.409× | **15/15** |
| `runelle-x64-opt-v2` vs `wasm` | **23.914×** | 22.080× | 25.129× | **15/15** |
| `runelle-x64-opt-v2` vs `js` | **389.032×** | 362.934× | 455.570× | **15/15** |

#### Parcel/Bytes (5 frames, 1,025 vectors)

| Competitor | Reps | Cold med (µs) | Cold p95 (µs) | Warm batch med (µs) | Warm batch p95 (µs) | ns/doc med | Peak RSS med (KB) | Parity |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `runelle-x64-base` | 1000 | 72.2 | 78.5 | 61.45 | 67.21 | 59.9 | 932 | 15375/15375 |
| `runelle-x64-opt` (v1) | 1000 | 48.9 | 57.4 | 38.44 | 40.69 | 37.5 | 928 | 15375/15375 |
| **`runelle-x64-opt-v2`** | 1000 | **24.4** | **69.5** | **10.42** | **15.78** | **10.2** | **928** | **15375/15375** |
| `c-gcc` (`-O2`) | 1000 | 31.9 | 73.5 | 16.60 | 19.21 | 16.2 | 940 | 15375/15375 |
| `c-clang` (`-O2`) | 1000 | 34.6 | 68.4 | 16.19 | 18.18 | 15.8 | 944 | 15375/15375 |
| `rust` (`opt=3`, overflow-checks) | 1000 | 17.5 | 810.4 | 6.08 | 6.59 | 5.9 | 1380 | 15375/15375 |
| `wasm` (`executeFrame`, V8) | 20 | 30577.6 | 35709.8 | 4962.85 | 5877.13 | 4841.8 | 39636 | 15375/15375 |
| `js` (`pure.js` `parse`+`evaluate`) | 20 | 31373.8 | 38598.1 | 5675.42 | 6550.15 | 5537.0 | 38520 | 15375/15375 |

Paired warm speedups (>1.00× means left is faster than right):

| Comparison | Median | Min | Max | Wins |
|---|---:|---:|---:|---:|
| `runelle-x64-opt-v2` vs `runelle-x64-opt` (v1) | **3.683×** | 2.411× | 4.030× | **15/15** |
| `runelle-x64-opt-v2` vs `runelle-x64-base` | **5.918×** | 3.913× | 6.528× | **15/15** |
| `runelle-x64-opt-v2` vs `c-gcc` | **1.598×** | 1.045× | 1.901× | **15/15** |
| `runelle-x64-opt-v2` vs `c-clang` | **1.569×** | 1.007× | 1.765× | **15/15** |
| `runelle-x64-opt-v2` vs `rust` | 0.588× | 0.388× | 0.649× | 0/15 |
| `runelle-x64-opt-v2` vs `wasm` | **465.963×** | 323.167× | 589.675× | **15/15** |
| `runelle-x64-opt-v2` vs `js` | **533.318×** | 395.232× | 628.793× | **15/15** |

### Results — opt-v2 Quick Run (`--mode quick`, 7 paired trials)

Raw JSON: [`results-opt-v2-quick.json`](./results-opt-v2-quick.json)

- **Streaming JSON**: `opt-v2` **25.63 µs** vs `opt-v1` 50.38 µs (**1.948×, 7/7**), `base` 123.71 µs (**4.839×, 7/7**), `c-gcc` 24.96 µs (0.982×, 3/7), `c-clang` 24.95 µs (0.991×, 3/7), `rust` 31.07 µs (**1.207×, 7/7**), `wasm` 598.91 µs (**23.561×, 7/7**), `js` 9836.87 µs (**382.483×, 7/7**). Parity: 721/721 all.
- **Parcel/Bytes**: `opt-v2` **10.86 µs** vs `opt-v1` 39.35 µs (**3.804×, 7/7**), `base` 64.94 µs (**5.984×, 7/7**), `c-gcc` 17.16 µs (**1.589×, 7/7**), `c-clang` 16.77 µs (**1.589×, 7/7**), `rust` 6.89 µs (0.611×, 0/7), `wasm` 7973.39 µs (**508.976×, 7/7**), `js` 6534.85 µs (**543.150×, 7/7**). Parity: 7175/7175 all.

### Decision: **KEPT (opt-in)**

`linux-x64-opt-v2.js` achieves **15/15** paired wins over both `opt-v1` (**1.961×** JSON, **3.683×** Parcel) and `base` (**4.832×** JSON, **5.918×** Parcel), beats `rustc -O3` on Streaming JSON (**1.240×, 15/15**), beats both `gcc -O2` (**1.598×, 15/15**) and `clang -O2` (**1.569×, 15/15**) on Parcel, sits within **1.6–2.8%** of `clang -O2` / `gcc -O2` on Streaming JSON, eliminates **100% of `idiv` instructions**, cuts Parcel `.text` to **310 B**, and passes **1,723/1,723** exact 3-way parity with read-only `r13` on `mprotect(PROT_READ)`.

---

## Verified Compiler Optimization Study v3 (`linux-x64-opt-v3.js`)

Opt-in v3 optimizing Linux x64 ELF64 emitter ([`../linux-x64-opt-v3.js`](../linux-x64-opt-v3.js)) with every pass independently toggleable via `opts`. Leaves baseline [`../linux-x64.js`](../linux-x64.js), v1 [`../linux-x64-opt.js`](../linux-x64-opt.js), v2 [`../linux-x64-opt-v2.js`](../linux-x64-opt-v2.js), [`../linux-object-check.js`](../linux-object-check.js), and all C/Rust/host benchmark sources completely untouched.

### Passes Kept (Default ON — Proven Wins)

1. **Entry-frame inlining into `runelle_bytes`** (`inlineEntryFrame: true`): Inlines the entry frame directly into `runelle_bytes` (preserving exact `mov QWORD PTR [rbp-0x8], r13`, `mov r13, rsi`, `mov r13, QWORD PTR [rbp-0x8]` forms for `assertReadOnlyR13`), eliminating the trampoline `call`/`ret`/`push rbp`/`leave`/`clc`/`jb` per invocation and omitting unreachable `entry_*` fault stubs. In ablation: Parcel **209 B → 197 B → 168 B**, **8.67 → 7.73 µs**.
2. **Symbolic `len` interval & `repeat(length(input), ...)` in-bounds proof** (`lenAndBoundsOpt: true`): Tracks `length(input)` (`[0, 256]`) symbolically across `eq`/`lt`/`not` refinements (proving `0, 1, 2 < len` in Parcel!) and marks the loop index inside `repeat(length(input), ...)` as proven in-bounds (eliminating all `test eax, eax; js` and `cmp eax, DWORD PTR [r13+0x4]; jge` checks in both JSON and Parcel while keeping exact `movzx eax, BYTE PTR [r13+rax*1+0x8]`). Also skips `cmp r15d, MAX_REPEAT; ja badCount` when `count ∈ [0, MAX_REPEAT]`, and coalesces fuel across proven-in-bounds `byte()` loads. In ablation: JSON **21.29 → 20.62 µs** (6,750 → 6,293 B); Parcel **9.12 → 7.73 µs** (242 → 197 B).
3. **Range-driven constant-`if` folding** (`constIfFold: true`): Folds provably always-true/always-false `if` conditions (such as `lt(b, 0)` and `lt(255, b)` in `step_byte` where `b ∈ [0, 255]`) while preserving exact fuel `charge` steps. In ablation: JSON **21.52 → 20.62 µs** (6,828 → 6,293 B); Parcel **8.42 → 7.73 µs**.
4. **Short-circuit control-flow threading** (`shortCircuitIf: true`): Threads completely infallible `Bool`-returning `if` trees (`is_ws`, `is_digit`, `is_digit19`, `is_hex`, `is_escape_char`, `in_range`, `is_obj_top`) directly to enclosing `if` targets using 3-state fallthrough tracking (`'true' | 'false' | 'none'`) and `not(eq/lt)` fusion, eliminating `mov eax, 1; jmp; sete; movzx; test; je`. In ablation: JSON **20.96 → 20.62 µs** (6,846 → 6,293 B); Parcel **7.91 → 7.73 µs**.
5. **Bottom-up exact-fuel hoisting across infallible `if` trees** (`fuelHoist: true`): Hoists `m = min(leadFuel(T), leadFuel(E))` into `if.cost` bottom-up so the pre-branch charge absorbs common leading fuel (reducing arm charges often to `0`) with 100% exact remaining fuel and `Limit` fault ordering. In ablation: JSON **21.92 → 20.62 µs** (8,646 → 6,293 B, **−2,353 B**!); Parcel **7.79 → 7.73 µs** (202 → 197 B).
6. **O(1) PIC relative jump tables** (`jumpTables: true`, `jumpTableMinCases: 3`, `jumpTableMaxSpan: 8`): Lowers dense consecutive `eq(x, c_i)` chains (`on_struct` `2..7`, `on_utf8` `31..37`, `on_lit` `24..26`) to an unsigned range check plus a 4-byte RIP-relative jump table placed after `codeEnd` in `.text` (zero relocations, exact per-case cumulative fuel stubs). In ablation (`inl96`): `jt8` **20.62 → 19.63 µs** (6,896 B, code 6,562 B).
7. **2-pass optimistic `rel8` short-branch relaxation** (`shortBranches: true`): Fixed-point relaxation of `jcc`/`jmp` from `rel32` (6 B / 5 B) to `rel8` (2 B) plus fallthrough jump elimination. In ablation: JSON **7,876 → 6,293 B**, **20.62 vs 19.92 µs** (with `alignLoop`: **18.75 µs**); Parcel **216 → 197 B → 168 B**, **7.96 → 7.73 µs**.
8. **Hot-loop register promotion & `lea` peepholes** (`hotLoopRegs: true` + `inlineMaxReal: 96`): Inlines `on_num_dot_exp` (`f18`) so JSON has **0 calls**, **0 `jo`**, and **0 `cmp [r13+4]`**, unlocking `CALLER_POOL` (`esi, edx, r8d, r9d, r10d`) in call-free inlined-repeat frames (spills drop **327 → 33–36**) plus 3-operand `lea` for infallible `add`. In ablation: `inl64,jt8` (2 calls, 309 spills) **21.45 µs** vs `inl80/96,jt8` (0 calls, 0 `jo`, 36 spills) **20.19 µs** (and smaller: 6,884 → 6,872 B).
9. **16-byte repeat loop header alignment** (`alignLoop: true`): Aligns `repeat` loop headers for fetch-window / DSB alignment. In ablation (7 trials): `inl96,jt8` **20.63 → 18.75 µs (−9.1%)**, `inl96,jt24` **19.68 → 19.18 µs (−2.5%)**, `inl96,noJT` **20.42 → 19.69 µs (−3.6%)**; zero byte cost on Parcel (168 B).

### Tuned / Rejected Settings (Honestly Measured)

| Setting | Ablation evidence (7 interleaved trials) | Decision |
|---|---|---|
| `jumpTableMaxSpan: 48` | JSON `inl96,jt48`: 8,668 B, 20.40 µs vs `jt8`: 6,872 B, 19.63 µs (and 18.75 µs with `alignLoop`) | Rejected `48` (sparse `is_ws` tables bloated `.text` +1,796 B); tuned default to **`8`**. |
| `jumpTableMaxSpan: 24` | JSON `inl96,jt24,align`: 8,248 B, 19.18 µs vs `inl96,jt8,align`: 6,884 B, 18.75 µs | Rejected `24` (`jt8` is faster and 1,364 B smaller). |
| `inlineMaxReal: 64` | JSON `inl64,jt8`: 6,884 B, 2 calls, 309 spills, 21.45 µs vs `inl80/96,jt8`: 6,872 B, 0 calls, 0 `jo`, 36 spills, 20.19 µs | Raised default to **`96`** (`80`, `96`, `128` produce identical 6,872 B code on JSON). |
| `regAlloc: true` / `framelessLeaf: true` | Regressed in v2 ablation | Kept OFF by default. |

### Code Size Comparison (`.text` bytes)

| Program | Baseline | `opt` (v1) | `opt-v2` | **`opt-v3`** | `opt-v3` vs Base | `opt-v3` vs v2 | `idiv` (exec) | `call` | `jo` | `cmp [r13+4]` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Streaming JSON (`stdlib/json.runelle`) | 26,693 B | 9,200 B | 11,647 B | **6,884 B** (`codeEnd=6,544 B`) | **3.88× smaller** | **1.69× smaller** | **0** | **0** | **0** | **0** |
| Parcel/Bytes (`parcel`) | 1,034 B | 515 B | 310 B | **168 B** (`codeEnd=168 B`) | **6.15× smaller** | **1.85× smaller** | **0** | **0** | **0** | **0** |

### Verification Gate (`linux-x64-opt-v3.test.js`)

- **1,723 / 1,723** exact 3-way observations (`json`: 614, `faults`: 66, `parcel`: 1,043) match Direct Wasm and `profilePure` on result value, fault code, and exact remaining fuel, with hardware `mprotect(PROT_READ)` `r13`, `assertReadOnlyR13`, and `validateElf` passing unchanged.
- **Zero executable `idiv`** asserted via `objdump -d -M intel --stop-address=<codeEnd>` on default Streaming JSON (with jump tables), `noJT` Streaming JSON, Parcel, and all positive constant-divisor edge-case programs.
- **Exhaustive fuel sweep `0..250`** across 16 JSON corpus docs (both default JT and `noJT`), Parcel (`len=0..4`), custom dense-switch + nested short-circuit + fuel-hoist fixture (`jt`, `noJT`, `noHoist`), and bounds fixture.
- **Signed div/mod, `repeat(length(input))` in-bounds, trampoline (`inlineEntryFrame: false`), arg-swap, 7-param, `disp32`, and `in_range` + `rem2` edge tests**.

### Results — opt-v3 Confirmation Run (`--mode confirm`, 15 paired trials)

Raw JSON: [`results-opt-v3.json`](./results-opt-v3.json)

#### Streaming JSON (31 frames, 103 docs)

| Competitor | Reps | Cold med (µs) | Cold p95 (µs) | Warm batch med (µs) | Warm batch p95 (µs) | ns/doc med | Peak RSS med (KB) | Parity |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `runelle-x64-base` | 2000 | 133.1 | 291.0 | 124.65 | 149.90 | 1210.2 | 696 | 1545/1545 |
| `runelle-x64-opt` (v1) | 2000 | 60.9 | 125.6 | 50.65 | 56.04 | 491.8 | 676 | 1545/1545 |
| `runelle-x64-opt-v2` | 2000 | 36.9 | 84.7 | 26.31 | 29.81 | 255.5 | 680 | 1545/1545 |
| **`runelle-x64-opt-v3`** | 2000 | **26.2** | **34.4** | **18.17** | **27.03** | **176.4** | **676** | **1545/1545** |
| `c-gcc` (`-O2`) | 2000 | 34.9 | 55.7 | 25.66 | 28.79 | 249.1 | 680 | 1545/1545 |
| `c-clang` (`-O2`) | 2000 | 34.8 | 44.0 | 25.74 | 30.33 | 249.9 | 684 | 1545/1545 |
| `rust` (`opt=3`, overflow-checks) | 2000 | 39.2 | 138.5 | 31.36 | 37.75 | 304.5 | 1120 | 1545/1545 |
| `wasm` (`executeFrame`, V8) | 200 | 88649.0 | 96698.5 | 637.54 | 713.24 | 6189.7 | 47764 | 1545/1545 |
| `js` (`pure.js` `parse`+`evaluate`) | 10 | 53345.7 | 73504.9 | 10606.39 | 11915.12 | 102974.7 | 37512 | 1545/1545 |

Paired warm speedups (>1.00× means left is faster than right):

| Comparison | Median | Min | Max | Wins |
|---|---:|---:|---:|---:|
| `runelle-x64-opt-v3` vs `runelle-x64-opt-v2` | **1.467×** | 0.973× | 1.571× | **14/15** |
| `runelle-x64-opt-v3` vs `runelle-x64-opt` (v1) | **2.847×** | 1.924× | 3.098× | **15/15** |
| `runelle-x64-opt-v3` vs `runelle-x64-base` | **6.773×** | 4.641× | 8.634× | **15/15** |
| `runelle-x64-opt-v3` vs `c-gcc` (`-O2`) | **1.421×** | 0.902× | 1.542× | **14/15** |
| `runelle-x64-opt-v3` vs `c-clang` (`-O2`) | **1.423×** | 0.932× | 1.568× | **14/15** |
| `runelle-x64-opt-v3` vs `rust` (`-O3`) | **1.721×** | 1.145× | 2.161× | **15/15** |
| `runelle-x64-opt-v3` vs `wasm` | **34.903×** | 21.657× | 38.756× | **15/15** |
| `runelle-x64-opt-v3` vs `js` | **564.551×** | 429.426× | 671.330× | **15/15** |

#### Parcel/Bytes (5 frames, 1,025 vectors)

| Competitor | Reps | Cold med (µs) | Cold p95 (µs) | Warm batch med (µs) | Warm batch p95 (µs) | ns/doc med | Peak RSS med (KB) | Parity |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `runelle-x64-base` | 1000 | 72.6 | 120.6 | 62.09 | 72.87 | 60.6 | 928 | 15375/15375 |
| `runelle-x64-opt` (v1) | 1000 | 50.7 | 219.9 | 38.67 | 42.22 | 37.7 | 928 | 15375/15375 |
| `runelle-x64-opt-v2` | 1000 | 29.1 | 70.7 | 10.28 | 15.43 | 10.0 | 928 | 15375/15375 |
| **`runelle-x64-opt-v3`** | 1000 | **23.2** | **68.1** | **7.86** | **11.11** | **7.7** | **928** | **15375/15375** |
| `c-gcc` (`-O2`) | 1000 | 31.9 | 101.6 | 16.72 | 19.75 | 16.3 | 940 | 15375/15375 |
| `c-clang` (`-O2`) | 1000 | 30.4 | 126.9 | 16.44 | 21.57 | 16.0 | 944 | 15375/15375 |
| `rust` (`opt=3`, overflow-checks) | 1000 | 21.3 | 79.3 | 6.29 | 8.08 | 6.1 | 1380 | 15375/15375 |
| `wasm` (`executeFrame`, V8) | 20 | 32141.2 | 37100.8 | 5215.48 | 6062.66 | 5088.3 | 39920 | 15375/15375 |
| `js` (`pure.js` `parse`+`evaluate`) | 20 | 33275.8 | 46539.2 | 5682.50 | 6667.57 | 5543.9 | 37652 | 15375/15375 |

Paired warm speedups (>1.00× means left is faster than right):

| Comparison | Median | Min | Max | Wins |
|---|---:|---:|---:|---:|
| `runelle-x64-opt-v3` vs `runelle-x64-opt-v2` | **1.328×** | 0.981× | 2.007× | **14/15** |
| `runelle-x64-opt-v3` vs `runelle-x64-opt` (v1) | **4.965×** | 3.568× | 5.397× | **15/15** |
| `runelle-x64-opt-v3` vs `runelle-x64-base` | **7.948×** | 5.710× | 9.475× | **15/15** |
| `runelle-x64-opt-v3` vs `c-gcc` (`-O2`) | **2.160×** | 1.500× | 2.438× | **15/15** |
| `runelle-x64-opt-v3` vs `c-clang` (`-O2`) | **2.134×** | 1.568× | 2.671× | **15/15** |
| `runelle-x64-opt-v3` vs `rust` (`-O3`) | 0.806× | 0.546× | 1.068× | 1/15 |
| `runelle-x64-opt-v3` vs `wasm` | **657.157×** | 503.324× | 788.743× | **15/15** |
| `runelle-x64-opt-v3` vs `js` | **723.211×** | 540.912× | 825.684× | **15/15** |

*Note on Parcel `opt-v3` vs `rust`*: `rust` compiles `run_parcel` in the same translation unit as `main()` with `-C opt-level=3`, so LLVM inlines the entire function into the benchmark loop (6.29 µs ≈ 14 cycles/call). `runelle-x64-opt-v3` executes across an external SysV ABI `call runelle_bytes` boundary with the mandatory `assertReadOnlyR13` frame save/load/restore (7.86 µs ≈ 18 cycles/call, ~4 cycles above inlined Rust) while still beating `gcc -O2` by **2.160×** and `clang -O2` by **2.134×** (**15/15** each).

### Results — opt-v3 Quick Run (`--mode quick`, 7 paired trials)

Raw JSON: [`results-opt-v3-quick.json`](./results-opt-v3-quick.json)

- **Streaming JSON**: `opt-v3` **21.90 µs** vs `opt-v2` 29.72 µs (**1.535×, 7/7**), `opt-v1` 52.35 µs (**2.896×, 7/7**), `base` 132.55 µs (**7.014×, 7/7**), `c-gcc` 26.48 µs (**1.453×, 7/7**), `c-clang` 26.28 µs (**1.449×, 7/7**), `rust` 37.68 µs (**1.968×, 7/7**), `wasm` 722.03 µs (**37.682×, 7/7**), `js` 12587.77 µs (**612.063×, 7/7**). Parity: 721/721 all.
- **Parcel/Bytes**: `opt-v3` **8.11 µs** vs `opt-v2` 10.34 µs (**1.286×, 7/7**), `opt-v1` 38.79 µs (**4.901×, 7/7**), `base` 62.47 µs (**7.942×, 7/7**), `c-gcc` 16.70 µs (**2.038×, 7/7**), `c-clang` 16.64 µs (**2.053×, 7/7**), `rust` 6.32 µs (0.780×, 1/7), `wasm` 4993.91 µs (**622.212×, 7/7**), `js` 5612.01 µs (**688.854×, 7/7**). Parity: 7175/7175 all.

### Decision: **KEPT (opt-in)**

`linux-x64-opt-v3.js` **beats `gcc -O2` (1.421×, 14/15), `clang -O2` (1.423×, 14/15), and `rustc -O3 overflow-checks=on` (1.721×, 15/15) on Streaming JSON** (18.17 µs vs 25.66 / 25.74 / 31.36 µs; also faster cold: 26.2 vs 34.9 / 34.8 / 39.2 µs), **beats `gcc -O2` (2.160×, 15/15) and `clang -O2` (2.134×, 15/15) on Parcel** (7.86 µs vs 16.72 / 16.44 µs), cuts `.text` to **6,884 B** on JSON (`codeEnd=6,544 B`, **3.88× smaller** than baseline) and **168 B** on Parcel (**6.15× smaller** than baseline), has **zero executable `idiv` / `call` / `jo` / `cmp [r13+4]`** on both workloads, and passes **1,723/1,723** exact 3-way parity plus exhaustive `0..250` fuel sweeps with unchanged `assertReadOnlyR13` and `validateElf`.

---

## Replay Commands

```bash
# Quick 7-trial paired benchmark (includes opt-v3)
node compiler/experimental/module-bytes/bench/run.js --mode quick --out compiler/experimental/module-bytes/bench/results-opt-v3-quick.json

# Full 15-trial confirmation paired benchmark (includes opt-v3)
node compiler/experimental/module-bytes/bench/run.js --mode confirm --out compiler/experimental/module-bytes/bench/results-opt-v3.json

# Unit tests (includes baseline + opt-v1 + opt-v2 + opt-v3 1,723/1,723 + exhaustive 0..250 fuel sweeps)
node --test compiler/experimental/module-bytes/*.test.js

# Full 3-way parity proof (baseline === GNU as oracle === Wasm === stock interpreter)
node compiler/experimental/module-bytes/proof.js
```
