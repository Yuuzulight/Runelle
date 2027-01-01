# Runelle Stage-6 / 2.0 Architecture Specification

> **Status:** Stage-6d MT 64-Shard Runtime & Pure Stage-6 `stdlib/stage6/` Implemented (`bootstrap/linux/x64/stage6/`: pure Stage-6c 3-stage self-hosted `rc6_3`, 64-shard MT generational vheap, TLS regions/services, 29 OS/thread/sync C11 APIs, 14-module `stdlib/stage6/`, 4 cross-OS direct object backends)  
> **Scope:** Strictly additive alongside frozen Stage-4/5 contracts (`v1.2` / `v1.3`).  
> **Guiding Principle:** Zero LLVM, zero Node.js, zero Rust in compiled binaries; `< 200 KiB` Stage-6a compiler (`179.7 KiB`) and `< 256 KiB` checked-`i64` 4-target pure Stage-6b self-hosted compiler (`239.0 KiB`); `< 4 ms` startup; 100% deterministic memory and arithmetic safety traps (`exit 2` / `exit 3`).

---

## Executive Summary

Runelle v1.3 (`rc4opt_3` / `rc5opt_3`) pushed the Stage-4 whole-program 32-bit cell architecture to its practical limits: dynamic byte buffers (`32 MiB` source, `48 MiB` `.text`), `32`-parameter ABI, fast checked `i64f_*` / wrapping `u64f_*` runtime slots, `65,536`-handle Wasm with `256 MiB` linear memory, and `2,048` generic instantiations.

Stage-6 (the Runelle 2.0 architectural basis) replaces five foundational bottlenecks rather than enlarging tables inside the Stage-4 model:

| Dimension | Stage-4 / v1.3 Basis | Stage-6 / Runelle 2.0 Basis |
| --- | --- | --- |
| **Core value model** | Single `Int` (`i32`) scalar core; `i64`/`f64` via handle slots | Native 64-bit typed core (`i32`, `i64`, `u64`, `f32`, `f64`, `Bool`, `Handle`, flat value structs via SROA, native 128-bit SIMD `v2f64`/`v4f32`) |
| **Compiler memory & IR** | Whole-program AST inside `64 MiB` `g_cells` | Per-function flat typed block-parameter SSA CFG + linear-scan regalloc with spill-slot reuse; arena resets after each function (`O(largest_fn + symbols)`) |
| **Compilation unit** | Single translation unit | True separate compilation: `.o` / `.obj` + content-hashed `RMI1` module interfaces (`.rmi`, including `SERVICE` contracts) |
| **Managed memory** | 31-bit handle (`131,071` live, `128 MiB` cap) | 64-bit generational handle (`67,108,864` demand-paged slots, `16,777,215` gens, OS virtual memory, no `128 MiB` cap) + escape/SROA + scope tethering + region frames |
| **Linking & delivery** | Always emits `.o`, requires system `cc`/`ld` | Direct cross-OS relocatable objects (`x64-elf`, `win64-coff`, `arm64-elf`, `arm64-macho`) **plus** optional zero-linker static Linux ELF64 emitter (`--emit-exe`, `456 B` minimal image) |
| **Self-hosting & effects** | Stage-4 `r4_*` runtime & global `g_cells` | Pure Stage-6b `runellec6-selfhost.runelle` (`rc6_2.o === rc6_3.o`, `0` `r4_*`, `0` `g_cells`, dynamic generational state root) + lexical `service`/`provide` (`foundation`/`channel`) |

---

## Overall Compilation Pipeline

```mermaid
flowchart LR
    Src["Source (.runelle)"] --> Lex["Lexer (1:1 Standard / Spell)"]
    DepRmi["Imported .rmi Interfaces"] --> Sym["Module Symbol, Const, Service & Layout Table"]
    Lex --> Decl["Top-Level Decl / Struct / Const / Service Pass"]
    Decl --> Sym
    Sym --> FnLoop["Per-Function Loop"]
    subgraph FnLoop ["Per-Function Streaming Pipeline (Arena Reset Each Fn)"]
        direction LR
        Parse["Parse Body + SROA + If-Expr"] --> IR["Block-Param SSA CFG IR"]
        IR --> Opt["VerifyCFG / LowerBB / Fold / CopyProp / CSE / DCE / Coalesce"]
        Opt --> Reg["Loop-Interval Linear-Scan Regalloc + Spill Reuse"]
        Reg --> Emit["x86-64 (SSE2) or AArch64 (NEON) Emission"]
    end
    FnLoop --> RmiOut["Optional .rmi (RMI1 Content Hash)"]
    FnLoop --> ObjOut["x64-elf / win64-coff / arm64-elf / arm64-macho"]
    FnLoop --> ExeOut["Optional Static ELF64 --emit-exe (Zero Linker)"]
```

---

## Basis 1 — Native 64-Bit Typed Core, SIMD & Unboxed Value Structs (SROA)

### Scalar, Vector & Aggregate Types

| Type | IR Tag | Width | Storage Class | Semantics |
| --- | --- | --- | --- | --- |
| `i32` | `TY_I32` | 32-bit | GPR | Checked signed 32-bit (`jo -> trap3`, div-by-zero / `INT32_MIN / -1 -> trap3`) |
| `i64` | `TY_I64` | 64-bit | GPR (`REX.W`) | Checked signed 64-bit (`jo -> trap3`, div-by-zero / `INT64_MIN / -1 -> trap3`) |
| `u64` | `TY_U64` | 64-bit | GPR (`REX.W`) | Wrapping unsigned 64-bit (`add`/`sub`/`imul`/`and`/`or`/`xor`/`shl`/`shr`; div-by-zero -> `trap3`) |
| `f32` | `TY_F32` | 32-bit | XMM (`ss`) / `s` | Unboxed IEEE-754 binary32 |
| `f64` | `TY_F64` | 64-bit | XMM (`sd`) / `d` | Unboxed IEEE-754 binary64 |
| `v2f64` | `TY_V2F64` | 128-bit | XMM (`pd`) / `v.2d` | Packed 2-lane IEEE-754 binary64 SIMD vector (`+`, `-`, `*`, `/`, `v2f64_splat/make/lo/hi/sqrt/hsum`) |
| `v4f32` | `TY_V4F32` | 128-bit | XMM (`ps`) / `v.4s` | Packed 4-lane IEEE-754 binary32 SIMD vector (`+`, `-`, `*`, `/`, `v4f32_splat/make/sqrt/hsum`) |
| `Bool` | `TY_BOOL` | 1-bit logical / 64-bit slot | GPR | Normalized `0` / `1` |
| `Handle` | `TY_HANDLE` | 64-bit | GPR (`REX.W`) | `(gen24 << 40) | slot40` generational managed heap handle |
| `struct` / `form` | `TY_STRUCT_BASE + id` | Up to 8 scalar fields | **SROA** | Decomposed into scalar vregs/locals; zero heap allocation |

### Native Calling Conventions & Value-Struct ABI

- **Linux x86-64 (SysV AMD64):** Integer/handle arguments in `rdi, rsi, rdx, rcx, r8, r9`; floating-point/SIMD arguments in `xmm0..xmm7`; excess integer arguments pushed onto the stack in reverse order (16-byte aligned before every `call`, verified with `8`-arg calls).
- **Windows x86-64 (MS x64 PE/COFF):** Positional arguments in `rcx/xmm0, rdx/xmm1, r8/xmm2, r9/xmm3`; stack arguments at `[rsp + 32 + (k - 4) * 8]` with 32-byte shadow space and 7 non-volatile GPRs (`rbx, rsi, rdi, r12..r15`).
- **ARM64 (AAPCS64 ELF64 & Mach-O):** Integer/handle arguments in `x0..x7`; floating-point/NEON arguments in `v0..v7`; callee-saved GPRs `x19..x27` (`x18` never touched for Apple Silicon safety).
- **SROA parameter & return flattening:** Small value structs (up to 2 scalar fields, matching SysV AMD64's 16-byte register aggregate rule) flatten transparently into consecutive scalar registers and `.rmi` ABI signatures:
  - Example: `struct Vec2 { x: f64, y: f64 }`, `fn vec_dot(a: Vec2, b: Vec2) -> f64` lowers to `(f64, f64, f64, f64) -> f64` (`xmm0, xmm1, xmm2, xmm3 -> xmm0`) with zero stack boxing and zero heap allocations even across separate compilation units.
  - Returning a 2-field value struct uses `(rax, rdx)` for integer/handle classes or `(xmm0, xmm1)` for floating-point classes (and mixed integer+float pairs map directly to their class registers).

### Exact 1:1 Standard ↔ Spell Equivalence

Both surface notations lex to identical token/keyword IDs before parsing, guaranteeing bit-identical `.o` and `.rmi` output:

| Standard Keyword | Spell Keyword | Role |
| --- | --- | --- |
| `program` | `spell` / `system` | Program unit header |
| `module` | `domain` | Module namespace declaration |
| `import` | `access` | Module import |
| `export` / `pub` | `grant` / `manifest` | Exported symbol (`STB_GLOBAL` + `.rmi` entry) |
| `const` | `rune` | Top-level typed constant declaration (int, float, bool) |
| `fn` | `art` | Function declaration |
| `struct` | `form` | Flat value aggregate declaration |
| `let` | `bind` | Immutable/mutable (`mut`) local binding |
| `geis` | `ward` | Runtime safety contract (`exit 2` on violation) |
| `service` | `foundation` | Lexical handler interface contract |
| `provide` | `channel` | Lexical scope binding handler implementations (LIFO restore) |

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

1. **Block-parameter SSA CFG verification & lowering:** `if`-expressions emit explicit `IR_BB_BEGIN`, `IR_BB_PARAM`, and `IR_EDGE_ARG` instructions (handling both scalars and SROA structs). `verify_cfg_ssa()` validates every edge argument matches a declared block parameter of identical type before `opt_lower_block_params()` lowers merges into register-friendly moves.
2. **Constant folding & algebraic identities:** Overflow-safe 64-bit folding (using native 64-bit `u64` math in `runellec6-selfhost.runelle` and 8-bit limbs in the Stage-4 host compiler); `x + 0 -> x`, `x - 0 -> x`, `x * 1 -> x`, `x ^ 0 -> x`, `u64 * 2^k -> shl`.
3. **Copy propagation & destination coalescing:** Collapses single-assignment `MOV` chains directly to their defining vreg and fuses `(ALU tmp, a, b); (MOV mut_dst, tmp) -> (ALU mut_dst, a, b)`.
4. **Local CSE / GVN & fixpoint DCE:** Reuses identical pure `(op, ty, a, b)` expressions within basic blocks and sweeps dead pure definitions with fixpoint backwards liveness marking while preserving side effects, branches, calls, service push/pop/call, traps, `geis`/`ward`, divisions, and checked integer ops whose overflow could trap.
5. **Structured-loop live intervals, spill-slot reuse & linear-scan regalloc:**
   - Dedicated scratch registers stay out of the allocatable pool (`rax`, `rdx`, `rcx` + dual XMM scratch `xmm14`, `xmm15` on x86-64; `x16`, `x17`, `v16`, `v17` on AArch64).
   - **x86-64 leaf functions (no `CALL`):** 11 allocatable 64-bit GPRs (`r8..r11, rsi, rdi, rbx, r12..r15`) and 14 allocatable XMM registers (`xmm0..xmm13`).
   - **x86-64 non-leaf functions:** Non-call-crossing intervals can use caller-saved `r10, r11` directly; call-spanning intervals use callee-saved GPRs (`rbx, r12..r15` on SysV; `rbx, rsi, rdi, r12..r15` on Win64). Call-crossing XMM intervals spill safely with 8-byte stride on SysV scalar functions and 16-byte stride on Win64/SIMD functions, reusing expired spill slots via a free list.
   - **AArch64:** 16 GPRs (`x9..x15, x19..x27`) in leaf functions, 9 callee-saved GPRs (`x19..x27`) across calls, and `v0..v15` FP/NEON registers.
   - **Codegen density:** Direct SysV non-leaf integer param/call-arg transfers (bypassing stack-temp bounces), 7-byte sign-extended `mov r64, imm32` for negative `s32`, `IR_CALL; IR_RET` return fusion, and unreachable fallback epilogue elimination shrink `rc6_3` by `-36.3%` (`375.0 KiB -> 239.0 KiB`).

### Native 128-Bit SIMD Vector IR (`v2f64` & `v4f32`)

- **Opcodes:** `IR_VSPLAT`, `IR_VMAKE2`, `IR_VEXT0`, `IR_VEXT1`, `IR_VHSUM`, `IR_VPACK2_F32`, `IR_VMOVLH`, plus lane-wise `IR_FADD`, `IR_FSUB`, `IR_FMUL`, `IR_FDIV`, `IR_FSQRT`.
- **x86-64 lowering:** Unaligned-safe `movupd`/`movups`, `addpd`/`subpd`/`mulpd`/`divpd`/`sqrtpd`, `addps`/`subps`/`mulps`/`divps`/`sqrtps`, `unpcklpd`/`unpckhpd`/`pshufd`/`unpcklps`/`movlhps`/`shufps`.
- **AArch64 NEON lowering:** `fadd`/`fsub`/`fmul`/`fdiv`/`fsqrt` on `.2d`/`.4s`, `dup`, `ins`, `faddp`.
- **Measured speedups (median of 5 runs, `rc6_3`):**
  - `v4f32` (`20M x 4`): scalar `204.69 ms` → packed `v4f32` **`67.64 ms`** (**`3.03x`** speedup, bit-identical output).
  - `v2f64` (`20M x 2`): scalar `103.04 ms` → packed `v2f64` **`68.06 ms`** (**`1.51x`** speedup, bit-identical output).

---

## Basis 3 — True Separate Compilation (`.o` + Content-Hashed `.rmi`)

Inspired by Zig's per-declaration compilation and Unison's content-addressed definitions, every compiled module can emit a compact canonical interface file (`.rmi`) alongside its relocatable object (`.o` / `.obj`):

```text
RMI1
HASH 0123456789abcdef
MODULE math_mod
ABI sysv-x64
STRUCT Vec2 2 x:f64 y:f64
SERVICE Calc 1 apply:42:1:i64->i64
FN vec_dot 4 f64 f64 f64 f64 -> f64
FN mix64 1 u64 -> u64
END
```

### Incremental Rebuild Guarantee

- `HASH` is a **64-bit FNV-1a digest** computed strictly over `MODULE`, `ABI`, `STRUCT`, `SERVICE`, and `FN` lines — **never over function bodies**.
- Downstream modules pass `--import-rmi <dep.rmi>` to resolve cross-module types, SROA field layouts, lexical `service` slots, and call ABI signatures without reparsing or recompiling imported source files.
- **Body-only edits** in `math_mod.runelle` produce a byte-identical `.rmi` and identical `HASH`: the build only recompiles `math_mod.o` and relinks against already-compiled downstream `.o` files.

```mermaid
flowchart TD
    Edit["Body-only edit in math_mod.runelle"] --> Recomp["Recompile math_mod.o + math_mod.rmi"]
    Recomp --> HashChk{"RMI1 HASH unchanged?"}
    HashChk -->|"Yes"| Skip["Skip downstream recompilation (reuse app.o)"]
    Skip --> Relink["Relink math_mod.o + app.o + runtime-stage6-vheap.o"]
    HashChk -->|"No (ABI/struct/service changed)"| Rebuild["Recompile dependent modules importing math_mod.rmi"]
    Rebuild --> Relink
```

### Lexical Services (`service`/`provide` & Spell `foundation`/`channel`)

Stage-6b ships zero-allocation lexical handler substitution backed by `runtime-stage6-vheap.c` (`r6_svc_push`, `r6_svc_pop`, `r6_svc_get` over 256 deterministic FNV-1a slots with a dynamic undo stack):

- **Zero heap overhead:** `r6_vheap_alloc_count() == 0` across nested `provide` scopes and dispatches.
- **Guaranteed LIFO restore:** Normal block exit **and** early `return` paths emit reverse-order `IR_SVC_POP` unwinding for all active handlers pushed inside the function.
- **Deterministic unhandled trap:** Calling an unprovided `Service::method(...)` deterministically traps with `exit 2`.
- **Separate-compilation parity:** Exported services serialize into `RMI1` `SERVICE` records with identical slot IDs, and Standard (`service`/`provide`) vs Spell (`foundation`/`channel`) produce bit-identical `.o` and `.rmi` outputs.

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

- **Max live handles:** `1024 × 65,536 = 67,108,864` handles (up from `131,071` in Stage-4), extendable without changing the 64-bit handle ABI.
- **Initial table footprint:** Only `8 KiB` (`1024` null segment pointers); each 65,536-slot segment allocates lazily on first use.
- **Dynamic state root & runtime helpers (Stage-6b):** `r6_root_set`/`r6_root_get`/`r6_sget`/`r6_sput` allow pure Stage-6 programs (including `runellec6-selfhost.runelle`) to store all compiler tables inside the 64-bit generational virtual heap with zero fixed global arrays; `r6_argc`/`r6_argv`/`r6_file_read`/`r6_file_write`/`r6_read_byte`/`r6_write_handle`/`r6_get32`/`r6_set32`/`r6_abort`/`r6_clock_ns` complete standalone hosting.
- **Backing allocation strategy:**
  - Large allocations (`>= 65,536` bytes): direct OS virtual memory (`mmap` `MAP_PRIVATE | MAP_ANONYMOUS` on POSIX, `VirtualAlloc` on Windows) — **zero `128 MiB` ceiling**.
  - Small allocations (`< 65,536` bytes): heap-backed (`calloc`) so creating `200,000+` simultaneously live handles stays fast and never collides with OS VMA limits (such as Linux `vm.max_map_count = 65,530`).
- **Trap determinism:** Invalid handle, slot `0`, generation mismatch (use-after-free), double-free, out-of-bounds element/byte access, or freeing/reallocating a tethered handle all deterministically call `_exit(2)`.

### Three-Layer Zero-Cost Safety Elimination

1. **Layer 1 — SROA & Escape Analysis (0% overhead, 0 heap allocs):** Non-escaping value structs and scalars live purely in hardware registers or stack frames (`r6_vheap_alloc_count() == 0`).
2. **Layer 2 — Scope Tethering (`r6_tether_enter` / `r6_tether_exit`):** Loops needing repeated access to a heap buffer call `r6_tether_enter(h, &len)` once on entry to increment `tether_cnt` and obtain a pinned `(ptr, len)` slice. While `tether_cnt > 0`, any attempt to `r6_free` or `r6_realloc` that handle traps with `exit 2`, guaranteeing the pointer remains valid across the entire loop without per-element generation checks.
3. **Layer 3 — Scratch Region Frames (`r6_region_enter` / `r6_region_alloc` / `r6_region_exit`):** Short-lived phase buffers allocate via an 8-byte-aligned bump pointer inside `1 MiB` virtual-memory slabs (zero individual handle table entries, zero per-object frees, bulk rewind on `r6_region_exit`).

---

## Basis 5 — Cross-OS Relocatable Emitters + Zero-Linker Static ELF64 (`--emit-exe`)

General-purpose cross-platform linkers (PE/COFF + PDB on Windows, Mach-O + `dyld` + code signing on macOS) are multi-year maintenance investments with rapidly shifting OS rules. Runelle Stage-6b emits clean native objects directly for all four primary targets:

| Flag | Format | Architecture / ABI | Key Details |
| --- | --- | --- | --- |
| `--target x64-elf` (default) | ELF64 `ET_REL` | Linux x86-64 / SysV AMD64 | `EM_X86_64 (62)`, `.note.GNU-stack RW`, `R_X86_64_PLT32`/`PC32` |
| `--target win64-coff` | PE/COFF `.obj` | Windows x64 / MS x64 | `IMAGE_FILE_MACHINE_AMD64 (0x8664)`, `.text` + `.rdata`, `IMAGE_REL_AMD64_REL32 (4)`, implicit `.rdata` addends, `sub rsp, 40` shadow space, `ud2` traps |
| `--target arm64-elf` | ELF64 `ET_REL` | Linux ARM64 / AAPCS64 | `EM_AARCH64 (183)`, `.note.GNU-stack RW`, relocs `275`/`277`/`283`, `brk #2`/`brk #3` traps |
| `--target arm64-macho` | Mach-O 64 `.o` | macOS Apple Silicon / AAPCS64 | `0xfeedfacf`, `0x0100000c`, `LC_SEGMENT_64`, `LC_BUILD_VERSION`, `LC_SYMTAB`, `LC_DYSYMTAB`, `_`-prefixed C symbols, local `__const` symbols keeping `.text` words **100% bit-identical** to `arm64-elf` |
| `--emit-exe <bin>` | ELF64 `ET_EXEC` | Linux x86-64 (zero linker) | Single `PT_LOAD` (`RX`) + `PT_GNU_STACK` (`RW`), no `libc`/`cc`/`ld`, raw `syscall 1` / `syscall 231`, **`456 B`** minimal image |

---

See [direct Stage-6 compute targets](STAGE6_DIRECT_TARGETS.md) for the separate wasm32, spirv and ptx compiler flags and their supported subsets.

## Pure Stage-6c Self-Hosting (`rc6_stage0 -> rc6_1 -> rc6_2 === rc6_3`)

`bootstrap/linux/x64/stage6/runellec6-selfhost.runelle` is written **100% in pure Stage-6b Runelle** (so the frozen Stage-6a/b seed `runellec6-ssa.runelle` compiles it) and links **only** with `runtime-stage6-vheap.o` and `libc.so.6`:

- **Zero Stage-4 dependencies:** `0` `r4_*` symbols, `0` fixed `g_cells` global array; state tables live in a dynamically allocated 64-bit generational handle (`r6_root_set(r6_alloc(24000000u64))`).
- **3-stage bit-identical fixed point:** `rc6_stage0` (`runellec6-ssa`, `184,008 B` / `179.7 KiB`) compiles `runellec6-selfhost.runelle` to `rc6_1`, which compiles `rc6_2`, which compiles `rc6_3`. `rc6_2.o` and `rc6_3.o` are byte-for-byte identical (SHA-256 `6d6596826487857d982a05257a89866bfea716d4074afaf0f1a800e441dc3df1`).
- **Binary size & hygiene:** `rc6_3` = **`331,088 B` (`323.3 KiB < 384 KiB`)** including all Stage-6c language features, refinement/escape passes, checked `i64` traps, and all 4 target backends; `NEEDED: [libc.so.6]` only; `GNU_STACK RW`.

### Stage-6c Language & Type-System Parity

| Feature | Surface Syntax | Lowering / Runtime |
| --- | --- | --- |
| **Tagged enums & `?`** | `enum` / Spell `element`, exhaustive `match` (`=>`), postfix `?` | Canonical 2-field SROA struct `(__tag: i64, __val: T)`, compile-time exhaustiveness check, block-param SSA merge, LIFO `tether` + `service` unwinding on `?` early return, `RMI1` `ENUM` export/import |
| **Strings, tethering & `ptr_*`** | `"..."`, `str`/`String`, `tether`/`anchor h as p, n`, `ptr_get8/set8/get64/set64/getf64/setf64` | `.rodata` literals via `r6_str_from_ro`; runtime helpers `r6_str_eq`/`r6_str_concat`/`r6_print_str`/`r6_tether_ptr`/`r6_region_alloc_u64`/`r6_getf32`/`r6_setf32`; inline bounds-checked `IR_MEM_*` ops (`exit 2` trap) |
| **Generics, traits & Spell `grant`** | `struct<T>`, `fn<T: Trait>`, `trait`, `impl Trait for Type`, `grant Trait for Type` | Demand-driven monomorphization (`Name__T0`), static inherent/trait dispatch (zero vtables), compile-time trait completeness verification |
| **Fn pointers & closures** | `fn(...) -> R`, `Fn(...) -> R`, `|...| -> R { ... }` / `|| ...` | Direct `IR_FN_ADDR` + `IR_CALL_IND`; closures lower to canonical 2-field `(__fp: u64, __env: i64)` with 0-alloc inline env for 1 non-float capture and vheap env for multi/float captures |
| **Large-struct `sret` ABI** | `3..8`-field structs (incl. mixed int/float) | Callee hidden `__sret: u64` param 0; caller stack-frame slot via `IR_STACK_ADDR` + `IR_MEM_LOAD` reload; works across `.rmi` separate compilation |
| **Escape-to-region & refinement** | `opt_escape_to_region()`, `opt_refinement()` | Non-escaping constant `r6_alloc(1..65536)` + matched `r6_free` lower to `r6_region_enter`/`r6_region_alloc_u64`/`r6_region_exit` (`0` vheap allocs); interval & counted-loop refinement elides proven-safe `IR_MEM_BOUNDS` and checked overflow/div traps (`IR_NO_TRAP`) |

### Stage-6d Multithreaded 64-Shard Runtime & `stdlib/stage6/`

Stage-6d upgrades `bootstrap/linux/x64/stage6/runtime-stage6-vheap.c` to a portable C11 multithreaded runtime (zero `-lpthread` `NEEDED` on Linux glibc 2.34+, `SRWLOCK`/`CONDITION_VARIABLE`/`_beginthreadex`/`CreateProcessA` on Windows x64 MSVC, and POSIX `pthread` on macOS/Linux ARM64) and ships the 14-module pure Stage-6 standard library under `stdlib/stage6/`:

#### 64-Shard Generational Virtual Heap & TLS Isolation

- **Sharded handle directory (`64` independent shards):** The 40-bit slot index is partitioned as `shard = slot_idx & 63` and `local_idx = slot_idx >> 6` (`16` demand-paged `65,536`-slot segments per shard = `67,108,864` total slots; slot `0` permanently invalid; 24-bit generation in bits `40..63`).
- **Low-contention parallel allocation:** Each thread prefers shard `tid & 63` with cross-shard fallback if a shard fills, per-shard mutexes (`SRWLOCK` / `pthread_mutex_t`), lock-free atomic telemetry (`g_live_bytes`, `g_live_handles`, `g_alloc_count`), atomic root handle (`g_root_h`), and strict ascending shard lock ordering for two-handle operations (`r6_copy`, `r6_str_eq`, `r6_str_concat`) to prevent deadlock.
- **Thread-local regions & lexical services:** Scratch region frames (`r6_region_enter`/`alloc`/`alloc_u64`/`exit`) and lexical `service`/`provide` handler stacks (`r6_svc_push`/`pop`/`get`) live in thread-local storage (`_Thread_local` / `__declspec(thread)`) with automatic `r6_tls_cleanup()` when spawned OS threads exit.
- **Disjoint generational sync handle table:** Sync handles (`Thread`, `Atomic64`, `Mutex`, `Chan64`) carry bit `39` set (`1ULL << 39`), ensuring any cross-kind misuse against vheap APIs traps deterministically with `exit 2`.

#### Stage-6d OS, Threading & Sync Runtime APIs (29 Exports)

| Category | Runtime Exports | Semantics / Trap Guarantees |
| --- | --- | --- |
| **Memory & OS I/O** | `r6_copy`, `r6_eprint_str`, `r6_env`, `r6_file_exists`, `r6_mkdir`, `r6_file_mtime_ns`, `r6_sleep_ms`, `r6_spawn_wait` | Bounds-checked `memmove` (`exit 2` on OOB/overflow), stderr line write, env lookup, POSIX/Win32 stat/mkdir/mtime_ns, negative sleep -> `exit 2`, NUL-delimited argv child process execution |
| **OS Threads** | `r6_thread_spawn`, `r6_thread_join`, `r6_thread_id`, `r6_cpu_count`, `r6_yield` | Monotonic positive thread IDs (`main == 1`), `fn_ptr == 0` / double-join / self-join -> `exit 2`, automatic `r6_tls_cleanup()` on thread exit |
| **Atomics** | `r6_atomic_new`, `r6_atomic_free`, `r6_atomic_load`, `r6_atomic_store`, `r6_atomic_add`, `r6_atomic_cas` | Sequentially consistent 64-bit atomics; `r6_atomic_add` returns previous value and traps `exit 3` on signed `i64` overflow |
| **Mutexes** | `r6_mutex_new`, `r6_mutex_lock`, `r6_mutex_unlock`, `r6_mutex_free` | Non-recursive checked mutexes: self re-lock, unlocked/foreign unlock, and freeing a locked mutex trap `exit 2` |
| **Channels (`Chan64`)** | `r6_chan_new`, `r6_chan_send`, `r6_chan_recv`, `r6_chan_recv_ok`, `r6_chan_close`, `r6_chan_free` | Bounded MPMC ring buffer (`cap` in `1..65536`, else `exit 2`); `send` returns `0` after close; `recv` on closed+empty traps `exit 2`; `recv_ok` returns `0` |

#### Pure Stage-6 Standard Library (`stdlib/stage6/`, 14 Core Modules)

All 14 modules compile independently via `rc6_3 --lib --emit-rmi` across all 4 targets (`x64-elf`, `win64-coff`, `arm64-elf`, `arm64-macho` with bit-identical AArch64 `.text`), reference zero `r4_*` Stage-4 APIs, and link with `NEEDED: [libc.so.6]` only:

| Group | Modules | Key Capabilities |
| --- | --- | --- |
| **Core (`stdlib-core`)** | `mem`, `str`, `vec`, `hashmap`, `math` | Pinned `tether` byte slices/clones; UTF-8/ASCII strings & `i64` parse/format; growable `Vec64` & `v2f64` SIMD `VecF64.dot`; open-addressing `Map64` (splitmix64, 70% rehash) & `StrMap` (FNV-1a64); `Vec2`/`Vec3`/`Vec4` (`sret` + `v2f64`) & `v4f32` SIMD `dot_f32_simd` |
| **Data (`stdlib-data`)** | `hash`, `utf8`, `json`, `path`, `args` | FIPS 180-4 SHA-256 (`sha256_bytes`/`sha256_hex`), IEEE CRC32, FNV-1a64, hex; RFC 3629 UTF-8 validation/decode/encode; RFC 8259 JSON scanner/unescaper/escaper; POSIX path normalize/join/dirname/basename/ext; CLI flag/option/positional parsing |
| **Concurrency & Systems (`stdlib-sys`)** | `sync`, `thread`, `io`, `csv` | Typed `Atomic64`, `Mutex`, `Chan64` (`enum ChanRecv { Val(i64), Closed }`), `WaitGroup`; OS `thread_spawn`/`join`/`parallel_run_n`; file/dir/env/clock/spawn I/O wrappers; RFC 4180 CSV parser with quoted fields and `""` escapes |

---

## Phased Migration Roadmap

| Milestone | Scope | Status |
| --- | --- | --- |
| **v1.3 (`rc4opt_3` / `rc5opt_3`)** | Dynamic buffers, 32-param ABI, `i64_fast.runelle`, Wasm 64K/256MiB, 4-OS prebuilt releases | Merged (`main`) |
| **Stage-6a Prototype** | `docs/STAGE6_ARCHITECTURE.md`, `runtime-stage6-vheap.c` (64-bit gen handles, `>200 MiB`, `200K+` handles, tethering, regions), `runellec6-ssa.runelle`, `.o` + `RMI1` `.rmi`, zero-linker `--emit-exe`, `tests/stage6-prototype.test.js` | Merged (`main`, PR `#376`) |
| **Stage-6b Full Foundation** | Block-param multi-block SSA CFG + nested `if`-expressions, `const`/`rune`, `>6`-arg SysV calls, native 128-bit SIMD (`v2f64`/`v4f32`), lexical `service`/`provide` (`foundation`/`channel`), 4 cross-OS emitters (`x64-elf`, `win64-coff`, `arm64-elf`, `arm64-macho`), pure Stage-6b 3-stage self-hosting (`rc6_2.o === rc6_3.o`), `tests/stage6b-full-foundation.test.js`, real 4-OS native CI matrix | Merged (`main`, PRs `#377`, `#378`) |
| **Stage-6c Language Parity** | `enum`/`element` + exhaustive `match` + `?`, strings + `tether`/`anchor` + `ptr_*`, monomorphized generics + `trait`/`impl`/`grant`, fn-ptrs + closures, `3..8`-field `sret` ABI (`.rmi`), `opt_escape_to_region()` + `opt_refinement()`, `tests/stage6c-lang-parity.test.js`, `s6c_lang` cross-OS workload | Merged (`main`) |
| **Stage-6d MT Runtime & Stdlib** | 64-shard MT generational vheap, TLS regions & lexical services, 29 OS/thread/sync C11 APIs (`libc.so.6` only), 14-module pure Stage-6 `stdlib/stage6/`, `tests/stage6d-mt-stdlib.test.js`, `s6d_mt` 4-OS cross-verify workload | Implemented on `feat/stage6d-mt-stdlib` |
| **Runelle 2.0 Tooling & Ecosystem** | Native Stage-6 CLI (`runelle2`), `.rmi`-hash incremental build graph, LSP/formatter/v1->v2 migration, 4-OS release packaging, ecosystem Stage-6 rollout | In progress |
