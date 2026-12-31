# Runelle Stage-4 Optimizing Native Compiler (`runellec4-opt.runelle`) & 15-Trial Paired Systems Benchmarks

`runellec4-opt.runelle` is a **100% pure-Runelle self-hosted optimizing Linux x86-64 compiler** (Optimizer v2) compiled directly by `rc4_3` — with **zero JavaScript, zero Rust, zero LLVM, and zero GNU `as`** during compilation, self-hosting, or ELF64 `.o` emission.

## Pure-Add Deliverables (`bootstrap/linux/x64/stage4/`)

- **`runellec4-opt.runelle`** (`148,106 B`, 100% pure Stage-4 Runelle):
  - Self-hosts to a **bit-identical fixed point (`rc4opt_2.o === rc4opt_3.o`, `rc4opt_2 === rc4opt_3`, `runA === runB`)** under `PATH=<poison_node_rustc_as>:/usr/bin:/bin`.
  - Emits Linux x86-64 ELF64 `.o` objects directly (`NEEDED: [libc.so.6]` only after linking with `runtime-stage4.o`, `GNU_STACK RW`, zero relocations for pure programs).
  - Preserves **100% exact checked Stage-4 safety semantics** (signed `Int32` overflow / div0 / `INT_MIN / -1` / `INT_MIN % -1` -> exit `3`; `geis` / non-exhaustive `match` / call-depth overflow `> 4096` / invalid handle / OOB / UAF / double-free -> exit `2`; exact fault ordering; dual standard & spell-like syntax equivalence).
- **`bench-stage4.js`**: Automated 15-trial rotated interleaved paired benchmark driver comparing `rc4_3`, `rc4opt_3`, `gcc -O2` (checked C11), `clang -O2` (checked C11), and `rustc -C opt-level=3 -C overflow-checks=on` across 3 runtime-loaded systems workloads.
- **`results-stage4-bench.json`**: Complete machine-readable 15-trial benchmark dataset with per-trial samples, warm/quick/cold medians, p95, peak RSS, `.text` sizes, and SHA-256 digests.
- **`stage4-opt.test.js`**: End-to-end verification suite proving fixed-point self-hosting under poison shims, all Stage-4 correctness/safety/traps/stdlib/OS/TCP/WAV/PPM tests compiled by `rc4opt_3`, optimizer v1 & v2 soundness edge cases (including negative IV overflow-check traps, `ebx` promotion, inlining trap order, SWAR `test` fusion, self-TCO, and immutable copy propagation), benchmark JSON validation, and `73/73` `tools/macos/SHA256SUMS` integrity.

## Optimizer v2 Architecture & Sound Passes

`runellec4-opt.runelle` parses each function into a compact per-function AST inside Stage-4's 64 MiB cell backing (resetting the per-function AST arena between functions, plus a bounded inline AST arena ending at cell `14,593,512 / 16,777,216` — `8.3 MiB` spare headroom), runs sound optimization passes, and emits x86-64 machine code directly:

1. **Overflow-Safe Constant Folding, Immutable Const/Copy Propagation & Algebraic Identities**:
   - Uses explicit overflow-predicates (`can_add_i32`, `can_sub_i32`, `can_mul_i32`, `can_div_i32`) so overflowing constants (`2147483647 + 1`, `-2147483648 / -1`, `1 / 0`) are **never** folded away and still trap deterministically with exit `3` at runtime (while dead branches such as `if false { return 2147483647 + 1 }` are pruned cleanly without spuriously trapping).
   - Propagates `const`/`rune` declarations, non-mutated constant `let`/`bind` locals, and immutable local copies (`let y = x` where `y` is unmutated and `x` is never assigned in the function).
   - Simplifies `x + 0`, `x - 0`, `x * 1`, `x / 1`, `x & -1`, `x | 0`, `x ^ 0`, `x << 0`, `x - x`, and folds pure `x * 0` / `x % 1` / `x & 0` **only** when `is_total_pure(x)` proves `x` can neither side-effect nor trap.
   - Prunes constant `if`/`while`/`geis` guards and folds constant short-circuit `&&`/`||`.
2. **Loop-Aware AST-Level Small User-Function Inlining**:
   - Retains post-fold ASTs for small non-recursive, loop-free, `match`-free functions (`<= 4` params, `<= 32` locals) supporting straight-line trailing returns (Form 1) and conditional early returns (`if cond { return A } [else] return B`, Form 2a/2b).
   - Uses a loop-aware cost model that avoids cascading user-call bloat: pure leaf functions inline anywhere up to `<= 20` AST nodes (`u32_rotr`, `rgrep_ascii_lower`) and inside `while` loops up to `<= 44` nodes (`u32_add`, `map_hash_i32`); extern-only wrappers with `<= 3` extern calls and `<= 28` nodes (`vec_get`, `vec_set`) inline inside `while` loops only.
   - Substitutes unmutated `NK_INT` and non-aliasing `NK_LOCAL` arguments directly and binds all other arguments left-to-right in fresh `NK_LET` slots before re-scanning/re-folding (turning `u32_rotr(w15, 7)` into immediate `shr`/`shl`/`or` with constant `32 - 7 = 25`), preserving exact evaluation and trap ordering.
   - Self-host peak arena usage: `inl_ast_cnt = 611 / 131,072` (`0.47%`), `inl_list_cnt = 162 / 131,072` (`0.12%`), `inl_ty_cnt = 76 / 65,536` (`0.12%`), `max_fn_ast = 1,116 / 131,072` (`0.85%`), `max_fn_locs = 50 / 512` (`9.8%`), `237` inline expansions across `267` functions.
3. **Extern-Only `ebx` Promotion (5th Callee-Saved Register) & Loop-Weighted Register Allocation**:
   - Separates `has_user_call` from `is_leaf`. Functions with `has_user_call == 0` (including extern-only functions like `adler_checksum`, `rgrep_find_*`, and post-inline `sha256_i_compress`) cannot deepen Runelle's call stack: they omit `dec ebx; js trap2; ...; inc ebx` and promote `ebx` as a **5th callee-saved register** (`ebx`, `r12d..r15d`) with zero REX prefix overhead. Functions with `has_user_call != 0` keep `ebx` strictly reserved for the `4096` call-depth limit (direct & mutual recursion `> 4096` still trap with exit `2`).
   - Weights variable references exponentially by `while` loop nesting depth (`8^d`), and promotes up to `9` locals in pure leaf functions (`r10d`, `r11d`, `r8d`/`r9d` when `param_cnt <= 4`, `ebx`, `r12d..r15d`), allowing small leaf functions to run frameless.
4. **Direct Operand, In-Place Assignment, Sound IV Overflow-Check Elision & Zero-Push Calls**:
   - Eliminates stack-machine round-trips via direct register/immediate/`[rbp+disp8]` ALU operands, 3-operand checked `imul r32, reg, imm`, leaf RHS evaluation directly into `ecx`, and in-place compound updates.
   - **Sound induction-variable overflow-check elision**: ONLY when a `while` header proves strict `v < bound` (or `v < bound && rhs` where `rhs` does not mutate `v`), `v` is unmodified in `cond` and all preceding body statements, and the trailing non-NOP statement is `v = v + 1`, emits unchecked `inc r32` / `inc [rbp+disp]` without `jo trap3` (mathematically safe since `v < bound <= INT_MAX`). Symmetrically emits unchecked `dec` for strict `v > bound` with trailing `v = v - 1`. Loops using `<=`, `>=`, `||`, or mutating `v` earlier in the body remain strictly checked (`jo trap3` -> exit `3`).
   - Statically tracks call-site stack push depth for direct SysV register argument loads (`edi..r9d`).
5. **Bitwise-Test/Shift-Mask Branch Fusion, Inverted `while` Loops, Self-TCO & Cached `match` Tags**:
   - Fuses `(x & imm) == 0 / != 0`, `(x & y) == 0 / != 0`, and `shr(x, k) == 0 / != 0` directly into `test r32, imm32` / `test [rbp+disp], imm32` / `test r32, r32` + `jz/jnz` (turning `rgrep`'s 4-byte SWAR checks including `shr(x, 24) == 0` into single `test r12d, 0xff000000; jz` instructions).
   - Emits inverted single-branch `while` loops, caches enum variant tags once per `match`, eliminates self-tail-calls (`return self(args)` with `pcnt <= 6` -> evaluate all args, store params, `jmp body_entry`), and compiles direct extern wrappers/returns to frameless tail-jumps.
6. **General Signed Constant-Divisor Strength Reduction, Peephole & Jump Threading**:
   - Branchless exact signed bias-and-shift for powers of two `2^1..2^30`, and general compile-time Hacker's Delight (Fig. 10-1) magic-multiplier `imul` + shift for all positive `d >= 3`.
   - Basic-block peephole (redundant reload, `push rax; pop reg`, `xor reg, reg`, dead code, `jmp +0`) + whole-function jump threading.

### Profiled & Rejected Tuning Experiments (`--quick` 7-Trial Ablation)

- **Pure-leaf inlining outside loops (`INL_LEAF_ANY_NODES = 44`)**: Tested inlining `21..44`-node pure leaves outside loops; regressed `rkv` (`25.75 -> 26.50 ms`, `+934 B` `.text`), `sieve_arith` (`41.52 -> 43.20 ms`), and `packet_framer` (`23.98 -> 24.59 ms`). Rejected in favor of `INL_LEAF_ANY_NODES = 20` (`21..44`-node pure leaves loop-only).
- **16-byte loop header alignment**: Tested canonical multi-byte x86-64 NOP padding before `while` bodies; slightly helped `hashmap_ops` (`37.75 -> 35.67 ms`) and `packet_framer` (`24.59 -> 23.70 ms`), but grew `rjq` (`56,768 -> 60,864 B`) and regressed `rjq` (`34.31 -> 35.54 ms`), `rkv` (`26.50 -> 27.31 ms`), `sieve_arith` (`43.20 -> 43.62 ms`), and self-host `.text` reduction (`55.46% -> 55.06%`). Rejected.
- **Unrestricted `<= 28`-node inlining (incl. cold & cascading user-call helpers)**: Bloated `rc4opt_3.o` to `191,360 B` (`39.32%` self `.text` reduction) and `rjq` to `73,152 B` (`33.58%` `.text` reduction) via `jdom_i_err -> jdom_i_node` expansion. Replaced with the loop-aware cost model above.

## Verified Self-Hosting Fixed-Point & `.text` Size Reduction

Bootstrapped strictly under `PATH=<poison_node_rustc_as>:/usr/bin:/bin`:

| Artifact / Target | `rc4_3` `.text` (B) | `rc4opt_3` `.text` (B) | Reduction | Verified SHA-256 (`rc4opt_2 === rc4opt_3`, `runA === runB`) |
| --- | ---: | ---: | ---: | --- |
| `runellec4-opt.runelle` (`148,106 B` src) | `220,641` | `98,093` | **-55.54%** | `.o` (`128,200 B`): `ed7bbbcad6c35d78de67e46078a410ff684421d2043d34047cd06ecd4a0beffc` |
| `rc4opt_3` linked ELF exe (`126,400 B`) | — | — | — | `b4e0c65966868bbecd0027a254c0b516699d1a22fee606a653be8fe100b6abb8` |
| `runellec4.runelle` (cross-compiled) | `115,810` | `52,424` | **-54.73%** | Cross-selfhost reproduces `rc4_3.o` (`156,024 B`) bit-for-bit |
| Workload 1 (`sieve_arith`) | `9,767` | `3,720` | **-61.91%** | `135/135` bit-exact parity (`CHECKSUM=94607387 PRIMES=1862`) |
| Workload 2 (`hashmap_ops`) | `19,763` | `7,518` | **-61.96%** | `135/135` bit-exact parity (`CHECKSUM=117386460 OPS=200000`) |
| Workload 3 (`packet_framer`) | `15,105` | `5,645` | **-62.63%** | `135/135` bit-exact parity (`CHECKSUM=197780751 PACKETS=8000`) |

## 15-Trial Paired Benchmark Methodology

- **Host environment**: Linux x86-64, 4× Intel(R) Xeon(R) CPU @ 2.30GHz, `gcc 13.3.0`, `clang 18.1.3`, `rustc 1.100.0`, `node v22.23.5`.
- **Honest runtime-loaded inputs**: All workload sizes, round counts, and seeds are passed via CLI arguments (`argv[1..3]`) and parsed at runtime — zero compile-time constant folding of benchmark inputs by any engine.
- **Equivalent checked safety across all 5 engines**:
  - `rc4_3` / `rc4opt_3`: native checked `Int32` overflow/div0/`INT_MIN%-1` traps (exit `3`) + generation-checked safe managed heap / `Vec` / `Str` / `HashMap` bounds & UAF traps (exit `2`).
  - `gcc -std=c11 -O2` / `clang -std=c11 -O2`: explicit `__builtin_{add,sub,mul}_overflow` and div0/`INT_MIN/-1` traps (`_exit(3)`) + explicit bounds checks on every `Vec`/array/byte access (`_exit(2)`).
  - `rustc -C opt-level=3 -C overflow-checks=on`: checked `i32` arithmetic + `Vec`/slice bounds checks.
- **Schedule & timing**: For each workload: 3 rotated cold-start trials (freshly copied binaries), 2 untimed warmup runs per engine, 7 rotated interleaved quick trials, and **15 rotated interleaved confirmation trials** (`(t + k) % 5` cyclic rotation). Wall time (`CLOCK_MONOTONIC`) and kernel peak RSS (`wait4` `ru_maxrss`) are measured via a minimal C11 runner executing `/usr/bin/setpriv --no-new-privs /usr/bin/prlimit --cpu=10 -- <bin> <args>` (20s timeout), preventing Node heap RSS contamination.
- **Parity**: Every single trial across all phases (**135/135 per workload, 405/405 total**) asserts exact stdout checksum equality across all 5 engines.

## 15-Trial Paired Benchmark Results (Optimizer v2)

### 1. Checked Sieve & Arithmetic Kernel (`sieve_arith`, args: `16000 80 1337`)

*`Vec`-backed Sieve of Eratosthenes (`1,862` primes up to `16,000`) + 80 rounds of tight nested checked arithmetic (`/ 10`, `% 7`, `/ 4`, `% 3`, `+`, `*`, `^`, `>>`) over all primes. Output: `CHECKSUM=94607387 PRIMES=1862` (`135/135` parity).*

| Engine | Warm Median (ms) | Warm p95 (ms) | Quick Median (ms) | Cold Median (ms) | Peak RSS (KiB) | Ratio vs `rc4opt_3` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `rc4_3` (Stage-4 baseline) | `111.053` | `118.418` | `113.517` | `112.150` | `644` | `2.683×` slower (`2.670×` paired median) |
| **`rc4opt_3` (Stage-4 opt v2)** | **`41.386`** | **`44.701`** | **`41.611`** | **`41.766`** | **`644`** | **`1.000×` (baseline ref)** |
| `gcc -O2` (checked C11) | `30.983` | `32.864` | `31.080` | `30.705` | `644` | `rc4opt_3` is `1.336×` of `gcc -O2` |
| `clang -O2` (checked C11) | `29.531` | `32.931` | `29.252` | `31.300` | `644` | `rc4opt_3` is `1.401×` of `clang -O2` |
| `rustc -O3` (overflow-checks) | `25.481` | `29.398` | `25.480` | `25.328` | `1,076` | `rc4opt_3` is `1.624×` of `rustc -O3` |

- **Paired `rc4_3 / rc4opt_3` speedup across all 15 trials**: median **`2.670×`** (min `2.316×`, max `2.910×`), zero regressions. *(v1 paired median: `2.650×`.)*
- **`.text` reduction**: `9,767 B -> 3,720 B` (**-61.91%**).

### 2. Checked Open-Addressing HashMap Workload (`hashmap_ops`, args: `3000 20 7919`)

*20 rounds × 3,000-key open-addressing map (200,000 total insert/overwrite/lookup/delete/tombstone-reuse ops) using unmodified `stdlib/stage4/hashmap.runelle` vs identical checked C11/Rust open-addressing maps. Output: `CHECKSUM=117386460 OPS=200000` (`135/135` parity).*

| Engine | Warm Median (ms) | Warm p95 (ms) | Quick Median (ms) | Cold Median (ms) | Peak RSS (KiB) | Ratio vs `rc4opt_3` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `rc4_3` (Stage-4 baseline) | `50.772` | `52.487` | `51.229` | `52.495` | `768` | `1.384×` slower (`1.386×` paired median) |
| **`rc4opt_3` (Stage-4 opt v2)** | **`36.680`** | **`38.115`** | **`36.298`** | **`37.876`** | **`768`** | **`1.000×` (baseline ref)** |
| `gcc -O2` (checked C11) | `12.363` | `13.713` | `12.360` | `12.397` | `768` | `rc4opt_3` is `2.967×` of `gcc -O2` |
| `clang -O2` (checked C11) | `12.480` | `13.615` | `12.381` | `12.540` | `768` | `rc4opt_3` is `2.939×` of `clang -O2` |
| `rustc -O3` (overflow-checks) | `13.619` | `14.507` | `13.499` | `13.741` | `1,204` | `rc4opt_3` is `2.693×` of `rustc -O3` |

- **Paired `rc4_3 / rc4opt_3` speedup across all 15 trials**: median **`1.386×`** (min `1.289×`, max `1.451×`), zero regressions.
- **`.text` reduction**: `19,763 B -> 7,518 B` (**-61.96%**, down from v1 `7,739 B`).

### 3. Binary/Text Packet Framer & Checksum Engine (`packet_framer`, args: `8000 64 4242`)

*8,000 framed 76-byte packets (`608 KiB`) encoded, Adler-251 checksummed, decoded into `struct PacketHdr`, converted to tagged `enum FrameKind`, dispatched via `match`, periodically formatted via dynamic `Str`, and aggregated into `Vec`. Output: `CHECKSUM=197780751 PACKETS=8000` (`135/135` parity).*

| Engine | Warm Median (ms) | Warm p95 (ms) | Quick Median (ms) | Cold Median (ms) | Peak RSS (KiB) | Ratio vs `rc4opt_3` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `rc4_3` (Stage-4 baseline) | `49.512` | `55.968` | `49.973` | `48.694` | `644` | `2.016×` slower (`2.017×` paired median) |
| **`rc4opt_3` (Stage-4 opt v2)** | **`24.563`** | **`28.173`** | **`24.549`** | **`24.118`** | **`644`** | **`1.000×` (baseline ref)** |
| `gcc -O2` (checked C11) | `15.728` | `18.299` | `15.469` | `16.091` | `644` | `rc4opt_3` is `1.562×` of `gcc -O2` |
| `clang -O2` (checked C11) | `11.863` | `13.456` | `11.869` | `11.617` | `644` | `rc4opt_3` is `2.071×` of `clang -O2` |
| `rustc -O3` (overflow-checks) | `12.253` | `13.051` | `12.124` | `12.225` | `1,076` | `rc4opt_3` is `2.005×` of `rustc -O3` |

- **Paired `rc4_3 / rc4opt_3` speedup across all 15 trials**: median **`2.017×`** (min `1.605×`, max `2.404×`), zero regressions. *(v1 paired median: `1.857×`; `1.630× -> 1.562×` vs `gcc -O2`, `2.168× -> 2.071×` vs `clang -O2`, `2.041× -> 2.005×` vs `rustc -O3`.)*
- **`.text` reduction**: `15,105 B -> 5,645 B` (**-62.63%**, down from v1 `5,870 B`).

## Honest Architectural Analysis

- **Compute-bound native code (`sieve_arith`)**: `rc4opt_3` achieves a **`2.67×` paired speedup** over `rc4_3` and lands within **`1.34×` of `gcc -O2`**, **`1.40×` of `clang -O2`**, and **`1.62×` of `rustc -O3`** — while preserving 100% checked `Int32` overflow and safe-heap semantics in a self-hosted pure-Runelle compiler with zero LLVM/GCC backend.
- **Mixed struct/enum/match + framing (`packet_framer`)**: Optimizer v2 lifts `rc4opt_3` past **`2.02×` over `rc4_3`** (up from `1.86×` in v1) and narrows the gap against every native compiler to **`1.56×` of `gcc -O2`**, **`2.07×` of `clang -O2`**, and **`2.01×` of `rustc -O3`**, driven by extern-only `ebx` promotion in `adler_checksum`, sound IV overflow-check elision, loop-aware `vec_*` inlining, Hacker's Delight `% 251` strength reduction, cached enum `match` tags, and frameless `get8`/`set8` tail-thunks.
- **FFI-heavy container workloads (`hashmap_ops`)**: `rc4opt_3` achieves a **`1.39×` paired speedup** over `rc4_3` (`-61.96%` `.text`), but remains **`2.69×–2.97×` slower than C/Rust** because unmodified `stdlib/stage4/hashmap.runelle` crosses the C ABI boundary (`call r4_get32` / `call r4_set32`) on every single probe step with generation-checked handle lookup (`resolve_handle`) and bounds checks in `runtime-stage4.c`.
- **Memory footprint**: `rc4opt_3` binaries match `gcc -O2` and `clang -O2` peak RSS (`644–768 KiB`) and stay ~400 KiB leaner than `rustc -O3` (`1,076–1,204 KiB`).

## Reproduction Commands

```sh
# 1. Run the full Stage-4 optimizer verification suite (fixed point, all 31+10 traps, v2 soundness, stdlib, TCP, WAV/PPM, bench validation, SHA256SUMS):
node --test bootstrap/linux/x64/stage4/stage4-opt.test.js

# 2. Re-run the full 15-trial paired benchmark suite (writes results-stage4-bench.json):
node bootstrap/linux/x64/stage4/bench-stage4.js

# 3. Quick 7-trial sanity run to a temporary path:
node bootstrap/linux/x64/stage4/bench-stage4.js --quick --out /tmp/stage4-quick.json
```
