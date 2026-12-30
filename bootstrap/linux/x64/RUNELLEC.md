# `runellec.runelle` — Self-Hosted Dual-Mode Native Runelle Compiler

`bootstrap/linux/x64/runellec.runelle` is a standalone, self-hosted native Runelle compiler written 100% in Runelle (`65,301` bytes, `235` bytes headroom strictly under `#219`'s `65,536`-byte cap). It bootstraps directly from `stage3` (`#219`), emits zero-relocation Linux x86-64 ELF64 `.o` objects directly without GNU `as`, reaches a bit-identical fixed point across two independent clean builds (`runellec2.o === runellec3.o`, `runellec2 === runellec3`, `runA === runB`), and compiles both itself and modern multi-module Runelle (all 9/9 unchanged `stdlib/*` modules, `parcel`, `geis`, and flat value-struct `struct`/`form` programs).

Zero Node.js, zero Rust, and zero GNU `as` are used in stages `1 -> 2 -> 3` of `runellec` self-hosting or when `runellec3` compiles programs via `bootstrap/linux/x64/runellec-build.sh`.

## Bootstrap & Fixed-Point Pins

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| `bootstrap/linux/x64/runellec.runelle` | `65,301` | `10f289e5bf128773cad28a8d5c4a80c19509dd7b38d7ad6e073796aa469d5e34` |
| `runellec1.raw` (from `stage3` `#219`) | `237,742` | `20569c853ddf4cb5b335c08b90496b5c739c15447446d73885baf5faee25c8f3` |
| `runellec2.o` === `runellec3.o` (`runA` === `runB`) | `238,388` | `ad1398b4d307307ab801deb769e7e512d2a472753365e38b1a89d3cdaadff972` |
| `runellec2` === `runellec3` (`runA` === `runB`) | `254,304` | `31d8f1d3b61e1d574c56337d88a0a342224d43bf3fc320b1d58205d78b1b9d8d` |

Bootstrap chain (stages `2` and `3` run under `PATH=/usr/bin:/bin` with `setpriv --no-new-privs prlimit`):
1. `stage3` (`#219`, `3b5925c8...`) `< runellec.runelle` -> `runellec1.raw` -> wrap/link `runellec1`.
2. `runellec1 < runellec.runelle > runellec2.o` (direct ELF64, no GNU `as`) -> link `runellec2`.
3. `runellec2 < runellec.runelle > runellec3.o` (direct ELF64, no GNU `as`) -> link `runellec3`.

## Dual-Mode Architecture

Both modes share the same lexer, base-128 exact keyword matcher, hash-chained string interner, and 5-section zero-relocation ELF64 emitter:

- **Mode A (System / Self-Hosting Mode)**: inputs starting with `system` or `program` without `input Bytes` or `module`/`domain`.
  - Complete `#219`-compatible grammar (`system`/`program`, `art`/`fn`, `if`/`else`, `while`, `add`/`sub`/`mul`/`eq`/`lt`/`band`/`shr`/`read`/`write`/`get`/`put`/`abort`, signed `Int32` extrema, checked overflow trapping with exit `3`, call-depth guard `r14d=512`).
  - Lifts `#219` ergonomics: `//` line comments, arbitrary-length `[A-Za-z_][A-Za-z0-9_]*` interned identifiers, up to 8 parameters, forward/mutual calls via fixup pass, and `geis <expr>` contract guards trapping with `abort(2)` when false.
  - Emits zero-relocation ELF64 section `.runelle` exporting `_blobcode` (links directly with `runtime.o` + `entry.o`, `GNU_STACK RW`).
- **Mode B (Pure / `Bytes` Multi-Module Mode)**: inputs starting with `module`/`domain`, or `program input Bytes` / `system input Bytes` (concatenated units on stdin in any order).
  - Supports both standard (`program`, `module`, `fn`, `struct`, `const`, `import`, `export`) and spell-like (`system`, `domain`, `art`, `form`, `rune`, `access`, `export`, `geis`, `invoke`) syntax.
  - Supports `Int`, `Bool` (`true`, `false`, `not`), `Bytes` (`input()`, `length(input())`, `byte(input(), i)`), flat value structs (`struct`/`form` with `Int`/`Bool` fields, constructors `Name(...)`, `.field` projections, struct params/returns/`if`/`repeat`), `const`/`rune` compile-time constants, `div`/`add`/`sub`/`mul`/`eq`/`lt`, `if`/`else` expressions, multiple/library `repeat(count, seed, step_fn)` sites (including non-constant counts), `geis` guards (trapping with `0x80000002` / `Limit`), imported & module-qualified calls, exact 1-visit-per-AST-node fuel accounting, and exact fault codes (`Overflow=2147483648`, `Division=2147483649`, `Limit=2147483650`, `Bounds=2147483651`) with `preserveFuel` on invalid `repeat` counts.
  - Emits zero-relocation ELF64 section `.text` exporting `runelle_bytes`, passing `validateElf` and `assertReadOnlyR13` unchanged (`mov [rbp-8], r13`, `mov r13, rsi`, `mov r13, [rbp-8]`, and read-only `[r13+4]` / `[r13+rax*1+8]` accesses).

### Built-In Mode B v2 Optimizations (`opt-v3`-class + SROA)

- **Flat value-struct (`struct`/`form`) SROA & multi-`repeat`**: scalarizes flat `Int`/`Bool` struct parameters, returns, `if` merges, and `repeat` states directly into scalar IR slots/registers with exact pre-order construct/field/`repeat` fuel and fault ordering across all 9/9 unchanged `stdlib/*.runelle` modules (including `math` and `signed`).
- **Entry-frame inlining & minimal callee-saved saves**: inlines the entry graph directly into `runelle_bytes` (eliminating trampoline `call`/`ret`) and saves only needed callee-saved registers while preserving exact `assertReadOnlyR13` prologue/epilogue forms.
- **Transitive / single-caller / general helper inlining**: eliminates all `call` instructions in Streaming JSON and Parcel (and keeps `.text` tight: `8,380 B` JSON, `168 B` Parcel) while charging exact `+1` call + arg + callee fuel.
- **Sound 32-bit interval + symbolic `len` + `repeat(length(input()), ...)` bounds analysis**: tracks `[lo, hi]` across constants, `length` (`[0, 256]`), `byte` (`[0, 255]`), predicates, loop indices, and branch refinements; tracks symbolic `len` and `idx < len` inside `repeat(length(input()), ...)`; eliminates redundant bounds/length/`MAX_REPEAT` checks (reducing `[r13+0x4]` loads to `1` on both JSON and Parcel), folds provably constant `lt(b, 0)` / `lt(255, b)` branches with exact fuel, and skips proven-safe `jo` overflow traps.
- **Strength reduction & `rem(x, 2)` folding**: lowers non-negative `div(x, 2^k)` to `shr`, non-negative `div(x, 10)` to multiply-shift (`205 >> 11`), general positive constant divisors (including `d = 2, 10, 262144`) to exact Hacker's Delight magic multiplies, and folds `eq(sub(x, mul(div(x, 2), 2)), 1)` without `idiv`.
- **Short-circuit control-flow threading & bottom-up exact-fuel hoisting**: threads boolean `if` trees directly to true/false continuations with exact leaf fuel, and hoists `m = min(leadf(T), leadf(E))` into pre-branch `sub edi, (kC + m); jb limit` while preserving exact `Limit` fault ordering.
- **O(1) PIC RIP-relative jump tables**: converts dense infallible `eq(x, c_i)` chains (`minCases >= 3`, `maxSpan <= 8`) into unsigned range checks + RIP-relative 4-byte offset tables placed after `codeEnd` (zero relocations), with re-entrant switch-arm state (`1044200..1048575`) supporting nested switches (`5` jump tables in JSON).
- **Register promotion, 16-byte loop alignment, and 2-pass `rel8` jump relaxation**: keeps hot `repeat` loop state in registers, aligns loop headers to 16 bytes, and relaxes short branches to compact `rel8` encodings.

## `runtime.c` Cell Layout (`1,048,576` `int32_t` cells)

| Cell Range | Purpose |
| --- | --- |
| `0..255` | Scalar globals, lexer/interner/patch scratch (`100..119`, `120..139`), switch-arm save SP (`188`), dedicated temps (`235`, `239`) |
| `256..511` | Control/patch stack (`sp` at cell `8`) |
| `512..1023` | Active function parameter symbols (`512..`) and types (`768..`) |
| `1500..1599` | Inline parameter AST mappings |
| `1700..1999` | Nested call arg-count stack (`1700..`) and hoisted-fuel flag stack (`1800..`) |
| `4096..135167` | Source input buffer (up to `131,072` bytes) |
| `135168..200703` | Identifier string byte pool (`65,536` bytes) |
| `200704..221183` | Interned symbol table (`4,096` symbols × 4 ints) & hash buckets (`4,096`) |
| `221184..225023` | Module (`64`), constant (`256`), and import (`256`) tables |
| `250000..288999` | Function table (`1,024` functions) |
| `290000..449999` | Mode B AST nodes (`20,000` nodes × stride `8`) |
| `450000..469999` | Call argument node lists (`20,000` ints) |
| `470000..499999` | Relocation/branch fixup tables (`10,000` entries) |
| `500000..501023` | Reachability BFS worklist |
| `524288..` | Mode A emitted machine code buffer (up to `524,288` bytes) |
| `590000..680999` | Mode B v2 IR statements, blocks, and flags |
| `681000..697999` | Mode B v2 arg/slot lists |
| `698000..849999` | Mode B v2 SSA/value/range/def/use/loc/unwind arrays |
| `872000..1030383` | Mode B v2 assembler instructions, labels, jump tables, and emitted code buffer (`938000..`, `<= 65,536` B cap) |
| `1031000..1040591` | Mode B v2 function, struct, regalloc, and switch metadata |
| `1042000..1044199` | Mode B v2 SROA value stack and inline-frame map |
| `1044200..1048575` | Mode B v2 re-entrant switch-arm save arena (stride `3`: label, cost, arm block) |

## Verification, 9/9 Stdlib Parity & Static Counts

All checks run under `PATH=/usr/bin:/bin` via `bootstrap/linux/x64/runellec-build.sh` (with `prlimit --cpu=5` and `timeout: 15000`):

- Self-hosting fixed point: `runellec2.o === runellec3.o`, `runellec2 === runellec3`, `runA === runB` (zero Node/Rust/GNU `as` in stages `2` & `3`).
- Mode A: line comments, arbitrary-length identifiers (`factorial_checked_v1`), recursion, signed `Int32` overflow trap (`exit 3`), `geis` guard pass + trap (`exit 2`), zero ELF relocations.
- Edge fixtures: `edge-sw-nested` (2-level switch, `minJmpRcx: 2`, zero `idiv`/`call`, fuel `0..40`), `edge-sw-wide` (`span > 8` fallback), `edge-sc-hoist` (short-circuit/hoist, fuel `0..40`), `edge-rem2` (signed `rem(x, 2)`), `edge-sroa-form` (`form` multi-field struct param/return/`if`/`repeat`/`.field`, fuel `0..50`).
- Mode B spell-syntax `geis` contract: pass + trap (`2/2`).
- Fault programs: `11/11` (`Overflow`, `Division`, `Limit`, `Bounds`, competing faults, `preserveFuel`).

| Workload (unchanged `stdlib/*` + Parcel) | Parity / Sweeps | `.text` (B) | `idiv` | `call` | `jo` | `[r13+0x4]` | `setcc` | `jmp rcx` | `[rbp-` |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `json` (`stdlib/json.runelle`) | `103/103` + `0..250` sweep (5 docs + `used±1`) | `8,380` | `0` | `0` | `61` | `1` | `32` | `5` | `67` |
| `parcel` (5-frame graph) | `1,025/1,025` + `0..250` sweep (3 inputs) | `168` | `0` | `0` | `0` | `1` | `0` | `0` | `2` |
| `csv` (`stdlib/csv.runelle`) | `6/6` exact value + fuel | `568` | `0` | `0` | `0` | `1` | `1` | `1` | `8` |
| `utf8` (`stdlib/utf8.runelle`) | `6/6` exact value + fuel | `636` | `0` | `0` | `0` | `1` | `1` | `1` | `8` |
| `bounds` (`stdlib/bounds.runelle`) | `3/3` exact value + fuel | `126` | `0` | `0` | `0` | `3` | `1` | `0` | `2` |
| `scalar` (`stdlib/scalar.runelle`) | `3/3` exact value + fuel | `436` | `1` | `0` | `5` | `7` | `0` | `0` | `18` |
| `ascii` (`stdlib/ascii.runelle`) | `7/7` exact value + fuel | `627` | `0` | `0` | `3` | `4` | `7` | `0` | `6` |
| `decimal` (`stdlib/decimal.runelle`) | `4/4` exact value + fuel | `348` | `0` | `0` | `3` | `2` | `2` | `0` | `8` |
| `math` (`stdlib/math.runelle`, all 22 exports) | `41/41` exact value + fuel | `4,760` | `10` | `18` | `33` | `1` | `3` | `4` | `344` |
| `signed` (`stdlib/signed.runelle`, all 4 exports) | `18/18` exact value + fuel | `1,135` | `0` | `4` | `7` | `1` | `3` | `0` | `69` |

## 15-Trial Paired Interleaved Benchmark

Measured by `node bootstrap/linux/x64/bench-selfhost.js` (`2026-12-30T12:21:26.174Z`) on `Intel(R) Xeon(R) CPU @ 2.30GHz`, Linux `6.18.65` (`linux-x64`), `gcc 13.3.0 -O2`, `clang 18.1.3 -O2`, `rustc 1.100.0 -C opt-level=3 -C overflow-checks=on`, `node v22.23.5`, Binutils `2.42`. Full raw output saved in `bootstrap/linux/x64/results-selfhost-bench.json`.

### Streaming JSON (`stdlib/json.runelle`, 103 docs, 2,000 reps/trial, `text = 8,380 B`, zero `idiv`, zero `call`, checksum `cb083f79d595894b`)

| Competitor | Warm med (ns/doc) | Warm p95 (ns/doc) | Cold med (µs) | RSS med (KB) | Parity | Ratio (`self/comp`) |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| `runellec3-selfhost` | `191.1` | `314.4` | `28.5` | `676` | `1545/1545` | `1.00x` |
| `c-gcc -O2` | `244.4` | `332.2` | `34.6` | `680` | `1545/1545` | `0.78x` (`1.28×` faster) |
| `c-clang -O2` | `251.4` | `284.6` | `34.3` | `684` | `1545/1545` | `0.76x` (`1.32×` faster) |
| `rust -O3 (checked)` | `305.9` | `378.9` | `39.4` | `1116` | `1545/1545` | `0.62x` (`1.60×` faster) |

### Parcel/Bytes (5-frame graph, 1,025 vectors, 1,000 reps/trial, `text = 168 B`, zero `idiv`, zero `call`, checksum `1c796ca663eebd79`)

| Competitor | Warm med (ns/doc) | Warm p95 (ns/doc) | Cold med (µs) | RSS med (KB) | Parity | Ratio (`self/comp`) |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| `runellec3-selfhost` | `7.9` | `11.8` | `22.3` | `928` | `15375/15375` | `1.00x` |
| `c-gcc -O2` | `16.3` | `18.9` | `30.9` | `940` | `15375/15375` | `0.48x` (`2.07×` faster) |
| `c-clang -O2` | `16.2` | `23.0` | `33.7` | `944` | `15375/15375` | `0.49x` (`2.05×` faster) |
| `rust -O3 (checked)` | `6.1` | `11.4` | `18.2` | `1376` | `15375/15375` | `1.29x` |

## Usage

```sh
# Emit a standalone Mode A executable (zero Node, zero Rust, zero GNU as):
PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/runellec-build.sh \
  --runellec /path/to/runellec3 \
  --runtime-obj /path/to/runtime.o \
  --entry-obj /path/to/entry.o \
  --in program.runelle \
  --out program

# Emit a Mode B ELF64 object (runelle_bytes ABI) with library modules:
PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/runellec-build.sh \
  --runellec /path/to/runellec3 \
  --lib stdlib/json.runelle \
  --in entry.runelle \
  --emit-obj json.o
```
