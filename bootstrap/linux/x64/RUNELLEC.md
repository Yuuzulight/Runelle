# `runellec.runelle` — Self-Hosted Dual-Mode Native Runelle Compiler

`bootstrap/linux/x64/runellec.runelle` is a standalone, self-hosted native Runelle compiler written 100% in Runelle (`65,511` bytes, `25` bytes headroom strictly under `#219`'s `65,536`-byte cap). It bootstraps directly from `stage3` (`#219`), emits zero-relocation Linux x86-64 ELF64 `.o` objects directly without GNU `as`, reaches a bit-identical fixed point across two independent clean builds (`runellec2.o === runellec3.o`, `runellec2 === runellec3`, `runA === runB`), and compiles both itself and modern multi-module Runelle (all 9/9 unchanged `stdlib/*` modules, `parcel`, `geis`, and flat value-struct `struct`/`form` programs).

Zero Node.js, zero Rust, and zero GNU `as` are used in stages `1 -> 2 -> 3` of `runellec` self-hosting or when `runellec3` compiles programs via `bootstrap/linux/x64/runellec-build.sh`.

## Bootstrap & Fixed-Point Pins

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| `bootstrap/linux/x64/runellec.runelle` | `65,511` | `4efa7c8c7b9e0f5a6a71fbc1e11338008273ad3de414a535fb5d555a0ce0d037` |
| `runellec1.raw` (from `stage3` `#219`) | `228,327` | `d15e7e145476f094a2f42b1f54f19c349fccc41dae1df59edb95eba186318f0f` |
| `runellec2.o` === `runellec3.o` (`runA` === `runB`) | `228,993` | `14f5cfe2d3f6dba35347206d959043caea96042fd346bd624327737ab1226105` |
| `runellec2` === `runellec3` (`runA` === `runB`) | `246,112` | `1de3f8710e7a01d93cf32ce814abf39bc5d408b558becff0ea971d4b384dad30` |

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

### Built-In Mode B Optimizations (`opt-v3`-class + Speed Lab + SROA)

- **Flat value-struct (`struct`/`form`) SROA & multi-`repeat`**: scalarizes flat `Int`/`Bool` struct parameters, returns, `if` merges, and `repeat` states directly into scalar IR slots/registers with exact pre-order construct/field/`repeat` fuel and fault ordering across all 9/9 unchanged `stdlib/*.runelle` modules (including `math` and `signed`).
- **Entry-frame inlining & minimal callee-saved saves**: inlines the entry graph directly into `runelle_bytes` (eliminating trampoline `call`/`ret`), uses `r11d` as a 6th zero-save caller-saved register in call-free frames (halving stack spills on JSON from `67` to `34`), and saves only needed callee-saved registers while preserving exact `assertReadOnlyR13` prologue/epilogue forms.
- **Transitive / single-caller / general helper inlining**: eliminates all `call` instructions in Streaming JSON and Parcel (`6,968 B` JSON `.text` with `6,628 B` code + `340 B` PIC jump tables, `168 B` Parcel) while charging exact `+1` call + arg + callee fuel.
- **Sound 32-bit interval + symbolic `len` + `repeat(length(input()), ...)` bounds analysis**: tracks `[lo, hi]` across constants, `length` (`[0, 256]`), `byte` (`[0, 255]`), predicates, loop indices, and branch refinements; tracks symbolic `len` and `idx < len` inside `repeat(length(input()), ...)`; eliminates redundant bounds/length/`MAX_REPEAT` checks (`0` `cmp [r13+4]`, `1` `mov [r13+4]` on JSON and Parcel), folds provably constant branches with exact fuel, and eliminates all `jo` overflow traps on JSON (`0 jo`) and Parcel (`0 jo`).
- **Strength reduction & `rem_pow2` folding**: lowers non-negative `div(x, 2^k)` to `shr`, `rem_pow2` whenever `uses[mul] == 1` (even when `uses[div] > 1`), non-negative `div(x, 10)` to multiply-shift (`205 >> 11`), general positive constant divisors to exact Hacker's Delight magic multiplies, `noOverflow` `sub(reg, imm)` and `mul(x, 2)` to `lea`/`add`, and folds `eq(rem_pow2(x, 1), 1)` directly without `idiv`.
- **Short-circuit control-flow threading, bool-chain PIC jump tables & bottom-up exact-fuel hoisting**: threads boolean `if` trees directly to true/false continuations with exact leaf fuel, converts both `if`-value and bool-chain dense `eq(x, c_i)` trees into 4-instruction RIP-relative `sub rcx, rax; jmp rcx` PIC jump tables placed after `codeEnd` (`17` PIC jump tables in JSON, zero relocations) with hot fallthrough defaults, and hoists `m = min(leadf(T), leadf(E))` into pre-branch `sub edi, (kC + m); jb limit` while preserving exact `Limit` fault ordering.
- **Latch-Before-Header inverted `repeat` loop, `sameLatch` peephole, jump threading & 2-pass `rel8` relaxation**: keeps hot `repeat` loop state in registers with 16-byte latch alignment and 1 taken branch/iteration, threads `mov eax, ebx; jmp latch` directly to `sameLatch` (eliminating redundant accumulator copies and breaking the `ebx` loop dependency), removes dead jumps, and relaxes short branches to compact `rel8` encodings.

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
| `590000..680999` | Mode B IR statements, blocks, and flags |
| `681000..697999` | Mode B arg/slot lists |
| `698000..849999` | Mode B SSA/value/range/def/use/loc/unwind arrays |
| `872000..1030383` | Mode B assembler instructions, labels, jump tables, and emitted code buffer (`938000..`, `<= 65,536` B cap) |
| `1031000..1040591` | Mode B function, struct, regalloc, and switch metadata |
| `1042000..1044199` | Mode B SROA value stack and inline-frame map |
| `1044200..1048575` | Mode B re-entrant switch-arm save arena (stride `3`: label, cost, arm block) |

## Verification, 9/9 Stdlib Parity & Static Counts

All checks run under `PATH=/usr/bin:/bin` via `bootstrap/linux/x64/runellec-build.sh` (with `prlimit --cpu=5` and `timeout: 15000`) and are independently cross-checked by `bootstrap/linux/x64/verify-runellec-full.js` (**30,006 / 30,006** Mode B observations with `mprotect(PROT_READ)`, `validateElf`, and `assertReadOnlyR13`):

- Self-hosting fixed point: `runellec2.o === runellec3.o` (`228,993 B`), `runellec2 === runellec3` (`246,112 B`), `runA === runB` (zero Node/Rust/GNU `as` in stages `2` & `3`).
- Mode A: line comments, arbitrary-length identifiers (`factorial_checked_v1`), recursion, signed `Int32` overflow trap (`exit 3`), `geis` guard pass + trap (`exit 2`), zero ELF relocations.
- All **9/9 unchanged `stdlib/*.runelle` modules** (`json`, `csv`, `utf8`, `bounds`, `scalar`, `ascii`, `decimal`, `math` all 22 exports, `signed` all 4 exports) + `SYNTHETIC_PARCEL` (`1,025` vectors + `0..250` fuel sweep) + Mode B spell-syntax `geis` + all **11/11 `FAULT_PROGRAMS`** match `profilePure` on BOTH exact result value and exact remaining fuel.
- Key emitted `.text` static metrics (`verify-runellec-full.js`):
  - **Streaming JSON (`stdlib/json.runelle`)**: `.text = 6,968 B` (`6,628 B` executable code + `340 B` PIC jump tables, `1,644` executable instructions, **`0 idiv`, `0 call`, `0 jo`, `0 cmp [r13+4]`, `1 mov [r13+4]`, `17` PIC jump tables, `34` `[rbp-` stack ops**).
  - **Parcel/Bytes (5-frame graph)**: `.text = 168 B` (`49` instructions, **`0 idiv`, `0 call`, `0 jo`, `0 cmp [r13+4]`, `1 mov [r13+4]`**).

## 15-Trial Paired Interleaved Benchmark

Measured by `node bootstrap/linux/x64/bench-selfhost.js` (`2026-12-30T13:34:34.959Z`) on `Intel(R) Xeon(R) CPU @ 2.30GHz`, Linux `6.18.65` (`linux-x64`), `gcc 13.3.0 -O2`, `clang 18.1.3 -O2`, `rustc 1.100.0 -C opt-level=3 -C overflow-checks=on`, `node v22.23.5`, Binutils `2.42`. Full raw output saved in `bootstrap/linux/x64/results-selfhost-bench.json`.

### Streaming JSON (`stdlib/json.runelle`, 103 docs, 2,000 reps/trial, `text = 6,968 B`, zero `idiv`, zero `call`, zero `jo`, checksum `cb083f79d595894b`)

| Competitor | Warm med (ns/doc) | Warm p95 (ns/doc) | Cold med (µs) | RSS med (KB) | Parity | Ratio (`self/comp`) |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| `runellec3-selfhost` | `145.1` | `179.0` | `23.1` | `676` | `1545/1545` | `1.00x` |
| `c-gcc -O2` | `248.5` | `310.6` | `35.7` | `680` | `1545/1545` | `0.58x` (`1.71×` faster) |
| `c-clang -O2` | `248.2` | `333.5` | `34.4` | `684` | `1545/1545` | `0.58x` (`1.71×` faster) |
| `rust -O3 (checked)` | `315.6` | `389.5` | `39.4` | `1116` | `1545/1545` | `0.46x` (`2.18×` faster) |

### Parcel/Bytes (5-frame graph, 1,025 vectors, 1,000 reps/trial, `text = 168 B`, zero `idiv`, zero `call`, zero `jo`, checksum `1c796ca663eebd79`)

| Competitor | Warm med (ns/doc) | Warm p95 (ns/doc) | Cold med (µs) | RSS med (KB) | Parity | Ratio (`self/comp`) |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| `runellec3-selfhost` | `7.8` | `15.0` | `20.9` | `928` | `15375/15375` | `1.00x` |
| `c-gcc -O2` | `16.4` | `21.4` | `32.9` | `940` | `15375/15375` | `0.47x` (`2.11×` faster) |
| `c-clang -O2` | `16.1` | `30.4` | `32.5` | `944` | `15375/15375` | `0.48x` (`2.07×` faster) |
| `rust -O3 (checked)` | `6.1` | `16.2` | `18.9` | `1376` | `15375/15375` | `1.27x` |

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
