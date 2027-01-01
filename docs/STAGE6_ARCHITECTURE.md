# Runelle Stage-6 / 2.0 Architecture Specification

> **Status:** Design Specification + Vertical-Slice Prototype (`bootstrap/linux/x64/stage6/`)  
> **Scope:** Strictly additive alongside frozen Stage-4/5 contracts (`v1.2` / `v1.3`).  
> **Guiding Principle:** Zero LLVM, zero Node.js, zero Rust in compiled binaries; `< 200 KiB` self-hosted compiler binaries; `< 4 ms` startup; 100% deterministic memory and arithmetic safety traps (`exit 2` / `exit 3`).

---

## Executive Summary

Runelle v1.3 (`rc4opt_3` / `rc5opt_3`) pushed the Stage-4 whole-program 32-bit cell architecture to its practical limits: dynamic byte buffers (`32 MiB` source, `48 MiB` `.text`), `32`-parameter ABI, fast checked `i64f_*` / wrapping `u64f_*` runtime slots, `65,536`-handle Wasm with `256 MiB` linear memory, and `2,048` generic instantiations.

Stage-6 (the Runelle 2.0 architectural basis) replaces five foundational bottlenecks rather than enlarging tables inside the Stage-4 model:

| Dimension | Stage-4 / v1.3 Basis | Stage-6 / Runelle 2.0 Basis |
| --- | --- | --- |
| **Core value model** | Single `Int` (`i32`) scalar core; `i64`/`f64` via handle slots | Native 64-bit typed core (`i32`, `i64`, `u64`, `f32`, `f64`, `Bool`, `Handle`, flat value structs via SROA) |
| **Compiler memory & IR** | Whole-program AST inside `64 MiB` `g_cells` | Per-function flat typed SSA IR + linear-scan regalloc; arena resets after each function (`O(largest_fn + symbols)`) |
| **Compilation unit** | Single translation unit | True separate compilation: `.o` / `.obj` + content-hashed `RMI1` module interfaces (`.rmi`) |
| **Managed memory** | 31-bit handle (`131,071` live, `128 MiB` cap) | 64-bit generational handle (`67,108,864` demand-paged slots, `16,777,215` gens, OS virtual memory, no `128 MiB` cap) + escape/SROA + scope tethering + region frames |
| **Linking & delivery** | Always emits `.o`, requires system `cc`/`ld` | Standard `.o`/`.obj` for C-FFI/cross-OS interop **plus** optional zero-linker static Linux ELF64 emitter (`--emit-exe`) |

---

## Overall Compilation Pipeline

```mermaid
flowchart LR
    Src["Source (.runelle)"] --> Lex["Lexer (1:1 Standard / Spell)"]
    DepRmi["Imported .rmi Interfaces"] --> Sym["Module Symbol & Layout Table"]
    Lex --> Decl["Top-Level Decl / Struct / Export Pass"]
    Decl --> Sym
    Sym --> FnLoop["Per-Function Loop"]
    subgraph FnLoop ["Per-Function Streaming Pipeline (Arena Reset Each Fn)"]
        direction LR
        Parse["Parse Body + SROA"] --> IR["Flat Typed SSA IR"]
        IR --> Opt["Fold / CopyProp / Local CSE / DCE"]
        Opt --> Reg["Loop-Interval Linear-Scan Regalloc"]
        Reg --> Emit["x86-64 Machine Code Emission"]
    end
    FnLoop --> RmiOut["Optional .rmi (RMI1 Content Hash)"]
    FnLoop --> ObjOut["ELF64 .o (System Linker / C FFI)"]
    FnLoop --> ExeOut["Optional Static ELF64 --emit-exe (Zero Linker)"]
```

---

## Basis 1 — Native 64-Bit Typed Core & Unboxed Value Structs (SROA)

### Scalar & Aggregate Types

| Type | IR Tag | Width | Storage Class | Semantics |
| --- | --- | --- | --- | --- |
| `i32` | `TY_I32` | 32-bit | GPR | Checked signed 32-bit (`jo -> trap3`, div-by-zero / `INT32_MIN / -1 -> trap3`) |
| `i64` | `TY_I64` | 64-bit | GPR (`REX.W`) | Checked signed 64-bit (`jo -> trap3`, div-by-zero / `INT64_MIN / -1 -> trap3`) |
| `u64` | `TY_U64` | 64-bit | GPR (`REX.W`) | Wrapping unsigned 64-bit (`add`/`sub`/`imul`/`and`/`or`/`xor`/`shl`/`shr`; div-by-zero -> `trap3`) |
| `f32` | `TY_F32` | 32-bit | XMM (`ss`) | Unboxed IEEE-754 binary32 |
| `f64` | `TY_F64` | 64-bit | XMM (`sd`) | Unboxed IEEE-754 binary64 |
| `Bool` | `TY_BOOL` | 1-bit logical / 64-bit slot | GPR | Normalized `0` / `1` |
| `Handle` | `TY_HANDLE` | 64-bit | GPR (`REX.W`) | `(gen24 << 40) | slot40` generational managed heap handle |
| `struct` / `form` | `TY_STRUCT_BASE + id` | Up to 8 scalar fields | **SROA** | Decomposed into scalar vregs/locals; zero heap allocation |

### Native Calling Conventions & Value-Struct ABI

- **Linux x86-64 (SysV AMD64):** Integer/handle arguments in `rdi, rsi, rdx, rcx, r8, r9`; floating-point arguments in `xmm0..xmm7`; excess arguments spilled on stack in 8-byte slots; 16-byte stack alignment before every `call`.
- **SROA parameter & return flattening:** Small value structs (up to 2 scalar fields in Stage-6a, matching SysV AMD64's 16-byte register aggregate rule) flatten transparently into consecutive scalar registers and `.rmi` ABI signatures:
  - Example: `struct Vec2 { x: f64, y: f64 }`, `fn vec_dot(a: Vec2, b: Vec2) -> f64` lowers to `(f64, f64, f64, f64) -> f64` (`xmm0, xmm1, xmm2, xmm3 -> xmm0`) with zero stack boxing and zero heap allocations even across separate compilation units.
  - Returning a 2-field value struct uses `(rax, rdx)` for integer/handle classes or `(xmm0, xmm1)` for floating-point classes (and mixed integer+float pairs map directly to their class registers).
- **Target roadmap:** Stage-6b applies the same scalarized ABI rules to Win64 (`rcx, rdx, r8, r9` / `xmm0..xmm3` + 32-byte shadow space) and AAPCS64 (`x0..x7` / `v0..v7`).

### Exact 1:1 Standard ↔ Spell Equivalence

Both surface notations lex to identical token/keyword IDs before parsing, guaranteeing bit-identical `.o` and `.rmi` output:

| Standard Keyword | Spell Keyword | Role |
| --- | --- | --- |
| `program` | `spell` | Program unit header |
| `module` | `domain` | Module namespace declaration |
| `import` | `access` | Module import |
| `export` / `pub` | `manifest` | Exported symbol (`STB_GLOBAL` + `.rmi` entry) |
| `fn` | `art` | Function declaration |
| `struct` | `form` | Flat value aggregate declaration |
| `let` | `bind` | Immutable/mutable (`mut`) local binding |
| `geis` | `geis` | Runtime safety contract (`exit 2` on violation) |

---

## Basis 2 — Per-Function Flat Typed SSA IR & Linear-Scan Regalloc

Informed by QBE's compact typed flat IR, Cranelift's structured lowering (avoiding brittle retrofitted `phi`-node edge-splitting), and Zig's per-declaration `AIR` streaming model:

### Memory Scaling

Rather than holding the AST of an entire program inside a fixed global array, Stage-6 parses one function body at a time into a reusable per-function arena:

- Instruction table: flat array of fixed-width 6-word records `(op, ty, dst, src1, src2, aux)`.
- Virtual register table: scalar vregs with type tag and SSA single-def metadata (or loop-carried slot ID for `mut` variables).
- Local table: `mut`/immutable bindings and SROA-expanded struct field slots.
- After machine code for the function is appended to the dynamic `.text` buffer, all per-function arena counters reset to `0`.
- **Peak compiler memory = `O(largest_single_function + module_symbol_table)`**, eliminating whole-program AST ceilings entirely.

### Instruction Categories

| Category | Opcodes | Notes |
| --- | --- | --- |
| Constants / Moves | `CONST_INT`, `CONST_F64`, `CONST_F32`, `MOV`, `ARG` | 64-bit immediates stored as `(lo32, hi32)` pairs (zero 32-bit host overflow) |
| Integer ALU | `ADD`, `SUB`, `MUL`, `DIV`, `MOD`, `NEG`, `AND`, `OR`, `XOR`, `SHL`, `SHR` | Checked `i32`/`i64` emit `jo __r6_trap3` and div/INT_MIN guards; `u64` wraps |
| Floating-Point ALU | `FADD`, `FSUB`, `FMUL`, `FDIV`, `FNEG`, `FSQRT`, `I2F`, `F2I`, `F32_TO_F64`, `F64_TO_F32` | Scalar SSE/SSE2 (`addsd`/`sqrtsd`/`addss`/`sqrtss`) |
| Comparisons | `CMP_EQ`, `CMP_NE`, `CMP_LT`, `CMP_LE`, `CMP_GT`, `CMP_GE` | Fused with `BR_IF` whenever used directly as a branch predicate |
| Control Flow | `LABEL`, `JMP`, `BR_IF`, `RET`, `TRAP2`, `TRAP3`, `LOOP_BEGIN`, `LOOP_END` | Structured loop brackets drive sound live-interval extension |
| Calls / Aggregates | `CALL`, `CALL_ARG`, `RET_FIELD1` | Calls carry explicit symbol ID and flattened scalar arg count |

### Optimization Passes (Per Function, Before Emission)

1. **Constant folding & algebraic identities:** Overflow-safe 64-bit folding (using 4×16-bit limb arithmetic in the Stage-4 host compiler so compile-time `i64` overflow preserves runtime trap semantics); `x + 0 -> x`, `x - 0 -> x`, `x * 1 -> x`, `x ^ 0 -> x`, `u64 * 2^k -> shl`.
2. **Copy propagation:** Collapses single-assignment `MOV` chains directly to their defining vreg.
3. **Local CSE / GVN & dead code elimination:** Within basic blocks, reuses identical pure `(op, ty, a, b)` expressions and sweeps unused pure instructions while preserving side effects, branches, calls, traps, `geis`, divisions, and checked integer ops whose overflow could trap.
4. **Structured-loop live intervals & linear-scan regalloc:**
   - Dedicated scratch registers stay out of the allocatable pool (`rax`, `rdx`, `rcx` for GPR return/div/shift/scratch; `xmm15` for XMM scratch), preventing fixed-register clobber bugs.
   - **Leaf functions (no `CALL`):** 11 allocatable 64-bit GPRs (`r8, r9, r10, r11, rsi, rdi, rbx, r12, r13, r14, r15`) and 15 allocatable XMM registers (`xmm0..xmm14`).
   - **Non-leaf functions:** 5 callee-saved 64-bit GPRs (`rbx, r12, r13, r14, r15`) for call-surviving values; XMM registers (`xmm0..xmm14`) allocated only to intervals that do **not** span a `CALL`, spilling call-crossing XMMs safely to `[rbp - slot*8]`.
   - Every variable defined before a `LOOP_BEGIN` and used inside or after `LOOP_END` (or mutated inside the loop) extends its live interval through `LOOP_END`, ensuring register-resident loop induction variables and accumulators across the full loop body.

### Why Avoid Retrofitting Classic `phi` Nodes?

Stage-6a uses structured IR with explicit loop brackets and scalarized mutable slots; Stage-6b expands multi-block CFG IR using **basic-block parameters** (as in Cranelift's CLIF). Block parameters unify dataflow merges and call-site argument passing without edge-splitting pitfalls or lost-copy bugs during out-of-SSA destruction.

---

## Basis 3 — True Separate Compilation (`.o` + Content-Hashed `.rmi`)

Inspired by Zig's per-declaration compilation and Unison's content-addressed definitions, every compiled module can emit a compact canonical interface file (`.rmi`) alongside its relocatable object (`.o`):

```text
RMI1
MODULE math_mod
ABI sysv-x64
HASH 0123456789abcdef
STRUCT Vec2 2 x:f64 y:f64
FN vec_dot 4 f64 f64 f64 f64 -> f64
FN mix64 1 u64 -> u64
END
```

### Incremental Rebuild Guarantee

- `HASH` is a **64-bit FNV-1a digest** computed strictly over `MODULE`, `ABI`, `STRUCT`, and `FN` lines — **never over function bodies**.
- Downstream modules pass `--import-rmi <dep.rmi>` to resolve cross-module types, SROA field layouts, and call ABI signatures without reparsing or recompiling imported source files.
- **Body-only edits** in `math_mod.runelle` produce a byte-identical `.rmi` and identical `HASH`: the build only recompiles `math_mod.o` and relinks against already-compiled downstream `.o` files.

```mermaid
flowchart TD
    Edit["Body-only edit in math_mod.runelle"] --> Recomp["Recompile math_mod.o + math_mod.rmi"]
    Recomp --> HashChk{"RMI1 HASH unchanged?"}
    HashChk -->|"Yes"| Skip["Skip downstream recompilation (reuse app.o)"]
    Skip --> Relink["Relink math_mod.o + app.o + runtime-stage6-vheap.o"]
    HashChk -->|"No (ABI/struct changed)"| Rebuild["Recompile dependent modules importing math_mod.rmi"]
    Rebuild --> Relink
```

### Roadmap Synergy: Effects & Refinements

Stage-6 builds directly on Runelle's existing `//@needs` / `//@fails` effect annotations, `geis` runtime contracts, property-based testing, and finite-state model checker:

1. **Lexical service substitution (`provide { ... }`):** Bind deterministic clock, in-memory filesystem, or deterministic task scheduler handlers lexically over a scope without global mutable hooks.
2. **Static refinement types:** Allow bounded domain types (e.g., `type Percent = u64 where self <= 100`) that discharge redundant `geis` checks statically at compile time while retaining deterministic `exit 2` traps where unproved.

---

## Basis 4 — 64-Bit Generational Segmented Virtual Heap, Escape Analysis & Scope Tethering

Pure compile-time lifetime-inference borrow checkers offer zero runtime overhead only when the checker is mathematically sound; incomplete inference engines have been documented to accept unsafe aliasing programs in practice. Following **Vale's Hybrid-Generational Memory (HGM) and Region Borrowing** model, Runelle Stage-6 keeps **100% sound deterministic `exit 2` generational checking** as the universal safety net and eliminates its cost through three layered optimizations:

### 64-Bit Generational Handle Layout

```text
 63                  40 39                                     0
+----------------------+----------------------------------------+
|  generation (24 bit) |         slot index (40 bit)            |
|  1 .. 16,777,215     |  2-level dir: 1024 segs x 65,536 slots |
+----------------------+----------------------------------------+
```

- **Max live handles in Stage-6a:** `1024 × 65,536 = 67,108,864` handles (up from `131,071` in Stage-4), extendable without changing the 64-bit handle ABI.
- **Initial table footprint:** Only `8 KiB` (`1024` null segment pointers); each 65,536-slot segment allocates lazily on first use.
- **Backing allocation strategy:**
  - Large allocations (`>= 65,536` bytes): direct OS virtual memory (`mmap` `MAP_PRIVATE | MAP_ANONYMOUS` on POSIX, `VirtualAlloc` on Windows) — **zero `128 MiB` ceiling**.
  - Small allocations (`< 65,536` bytes): heap-backed (`calloc`) so creating `200,000+` simultaneously live handles stays fast and never collides with OS VMA limits (such as Linux `vm.max_map_count = 65,530`).
- **Trap determinism:** Invalid handle, slot `0`, generation mismatch (use-after-free), double-free, out-of-bounds element/byte access, or freeing/reallocating a tethered handle all deterministically call `_exit(2)`.

### Three-Layer Zero-Cost Safety Elimination

1. **Layer 1 — SROA & Escape Analysis (0% overhead, 0 heap allocs):** Non-escaping value structs and scalars live purely in hardware registers or stack frames (`r6_vheap_alloc_count() == 0`).
2. **Layer 2 — Scope Tethering (`r6_tether_enter` / `r6_tether_exit`):** Loops needing repeated access to a heap buffer call `r6_tether_enter(h, &len)` once on entry to increment `tether_cnt` and obtain a pinned `(ptr, len)` slice. While `tether_cnt > 0`, any attempt to `r6_free` or `r6_realloc` that handle traps with `exit 2`, guaranteeing the pointer remains valid across the entire loop without per-element generation checks.
3. **Layer 3 — Scratch Region Frames (`r6_region_enter` / `r6_region_alloc` / `r6_region_exit`):** Short-lived phase buffers allocate via an 8-byte-aligned bump pointer inside `1 MiB` virtual-memory slabs (zero individual handle table entries, zero per-object frees, bulk rewind on `r6_region_exit`).

---

## Basis 5 — Universal `.o` / `.obj` Interop + Optional Zero-Linker Static ELF64 (`--emit-exe`)

General-purpose cross-platform linkers (PE/COFF + PDB on Windows, Mach-O + `dyld` + code signing on macOS) are multi-year maintenance investments with rapidly shifting OS rules. Runelle Stage-6 adopts a pragmatic split:

1. **Default mode (`-o out.o`):** Emits clean standard relocatable objects (`ELF64` on Linux, `COFF` on Windows, `Mach-O` on macOS in Stage-6b) for seamless C FFI, debuggers (`DWARF`), shared libraries, and platform system linkers.
2. **Zero-linker mode (`--emit-exe out_bin`):** For standalone Linux x86-64 binaries, `runellec6-ssa` directly emits an executable `ET_EXEC` ELF64 image:
   - Single `PT_LOAD` (`PF_R | PF_X`) + `PT_GNU_STACK` (`PF_R | PF_W`) — no `PT_INTERP`, no `PT_DYNAMIC`, no `libc`, no `cc`, no `ld`.
   - Entry stub at `0x400100` calls `main` and exits via raw `sys_exit_group` (`syscall 231`).
   - Built-in `write_byte` emits raw `sys_write(1, &b, 1)` (`syscall 1`).
   - `.rodata` constants are patched directly with RIP-relative offsets (zero relocations); typical output size is **`< 8 KiB`**.

---

## Phased Migration Roadmap

| Milestone | Scope | Status |
| --- | --- | --- |
| **v1.3 (`rc4opt_3` / `rc5opt_3`)** | Dynamic buffers, 32-param ABI, `i64_fast.runelle`, Wasm 64K/256MiB, 4-OS prebuilt releases | Merged (`main`) |
| **Stage-6a (This Prototype)** | `docs/STAGE6_ARCHITECTURE.md`, `runtime-stage6-vheap.c` (64-bit gen handles, `>200 MiB`, `200K+` handles, tethering, regions), pure-Runelle `runellec6-ssa.runelle` (native `i32`/`i64`/`u64`/`f32`/`f64`, SROA structs, per-function SSA + linear-scan regalloc, `.o` + `RMI1` `.rmi`, zero-linker `--emit-exe`), `tests/stage6-prototype.test.js` | Prototype on `feat/stage6-architecture-prototype` |
| **Stage-6b** | Block-parameter multi-block SSA CFG, full self-hosting (`runellec6-ssa` compiles itself), Win64 COFF + ARM64 ELF64/Mach-O backends, native SIMD vector IR (`v4f32`/`v2f64`/`v4i32`), lexical `provide` effects | Planned |
| **Runelle 2.0** | Full Stage-4/5 stdlib ported onto native 64-bit typed core & segmented vheap, static refinement checking, optional unified CLI defaulting to Stage-6 backend with `--stage4-compat` | Planned |
