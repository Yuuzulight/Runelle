# Runelle 2.0 Developer & Systems Guide (Stage-6)

Runelle 2.0 (Stage-6c/d) is a self-hosted, ahead-of-time native systems language that compiles directly to machine code with **zero LLVM, zero Node.js, and zero external runtime libraries** — linking only against the platform C library (`libc.so.6` on Linux with non-executable `GNU_STACK RW`).

- **Tiny self-hosted compiler:** `rc6_3` (`bootstrap/linux/x64/stage6/runellec6-selfhost.runelle`) achieves a 3-stage bit-identical fixed point (`rc6_2.o === rc6_3.o`) in **`323.3 KiB`** (`331,088 B`), with per-module compile latency measured in milliseconds (`5–20 ms`).
- **Small standalone binaries:** Stripped Stage-6 native executables are **`~42.5 KiB`** (`43,544 B`) with `NEEDED: [libc.so.6]` only, or as small as **`456 B`** with the built-in zero-linker Linux ELF64 emitter (`--emit-exe`).
- **Deterministic safety:** Out-of-bounds access, use-after-free, double-free, freeing a tethered handle, unhandled services, and `geis`/`ward` failures deterministically trap with **`exit 2`**; signed integer overflow and division by zero deterministically trap with **`exit 3`**.
- **Exact dual syntax:** Every Stage-6 program can be authored in **Standard** notation or Runelle's signature **Spell** dialect with **1:1 bit-identical `.o` and `.rmi` output**.

---

## Table of Contents

1. [Quickstart & Native Type System](#1-quickstart--native-type-system)
2. [Dual Syntax: Standard vs Spell Dialect](#2-dual-syntax-standard-vs-spell-dialect)
3. [Generational Handles, Scratch Regions & Scope Tethering](#3-generational-handles-scratch-regions--scope-tethering)
4. [Enums, Exhaustive `match`, Postfix `?` & Large-Struct `sret` ABI](#4-enums-exhaustive-match-postfix--large-struct-sret-abi)
5. [Generics, Traits, Spell `grant`, Function Pointers & Closures](#5-generics-traits-spell-grant-function-pointers--closures)
6. [Lexical Services (`service`/`provide` & `foundation`/`channel`)](#6-lexical-services-serviceprovide--foundationchannel)
7. [Native 128-Bit Hardware SIMD (`v2f64` & `v4f32`)](#7-native-128-bit-hardware-simd-v2f64--v4f32)
8. [64-Shard Multithreaded Runtime & Concurrency](#8-64-shard-multithreaded-runtime--concurrency)
9. [Separate Compilation, Content-Hashed `.rmi` & Incremental DAG Builds](#9-separate-compilation-content-hashed-rmi--incremental-dag-builds)
10. [4-OS Cross-Compilation Targets & Zero-Linker `--emit-exe`](#10-4-os-cross-compilation-targets--zero-linker---emit-exe)
11. [Showcase Programs & Native Benchmarks (vs C `-O2` & Node.js)](#11-showcase-programs--native-benchmarks-vs-c--o2--nodejs)
12. [Migrating from Runelle 1.x to Runelle 2.0](#12-migrating-from-runelle-1x-to-runelle-20)

---

## 1. Quickstart & Native Type System

See [Source diagnostics and native debugging](STAGE6_DEBUGGING.md) for caret errors, trap traces and debugger commands.

### Compiling and Running a Program

Compile any Stage-6 `.runelle` file into a native object file with `rc6_3` and link it against the single C11 runtime object `runtime-stage6-vheap.o`:

```bash
# 1. Build the portable C11 Stage-6 runtime object once
gcc -std=c11 -O2 -Wall -Wextra -Werror -Wpedantic \
  -c bootstrap/linux/x64/stage6/runtime-stage6-vheap.c \
  -o build/runtime-stage6-vheap.o

# 2. Compile a Runelle 2.0 program to a native relocatable object
rc6_3 examples/stage6/01_hello_dual_syntax.runelle -o build/hello.o

# 3. Link natively (depends ONLY on libc.so.6, non-executable stack)
gcc -no-pie build/hello.o build/runtime-stage6-vheap.o -Wl,-z,noexecstack -o build/hello

# 4. Run
./build/hello
```

Or use the pure Stage-6 native CLI (`tools/stage6/runelle2-cli.runelle`):

```bash
runelle2 build examples/stage6/01_hello_dual_syntax.runelle -o build/hello
runelle2 run   examples/stage6/06_json_wordcount_cli.runelle -- --text '{"ok":true}'
runelle2 check examples/stage6/04_simd_nbody.runelle
```

### Core Primitive, Vector & Aggregate Types

| Type | Width | Hardware Class | Semantics |
| --- | --- | --- | --- |
| `i32` | 32-bit | GPR | Checked signed integer (`exit 3` on overflow, div-by-zero, or `INT32_MIN / -1`) |
| `i64` | 64-bit | GPR | Checked signed integer (`exit 3` on overflow, div-by-zero, or `INT64_MIN / -1`) |
| `u64` | 64-bit | GPR | Wrapping unsigned integer (`+`, `-`, `*`, `&`, `|`, `^`, `<<`, `>>`; div-by-zero traps `exit 3`) |
| `f32` | 32-bit | XMM (`ss`) / `s` | Unboxed IEEE-754 binary32 floating point |
| `f64` | 64-bit | XMM (`sd`) / `d` | Unboxed IEEE-754 binary64 floating point |
| `v2f64` | 128-bit | XMM (`pd`) / NEON `.2d` | 2-lane packed `f64` SIMD vector |
| `v4f32` | 128-bit | XMM (`ps`) / NEON `.4s` | 4-lane packed `f32` SIMD vector |
| `Bool` | 1-bit logical | GPR (`0` / `1`) | Boolean (`true`, `false`, `&&`, `||`, `!`) |
| `Handle` | 64-bit | GPR | Generational virtual-heap handle `(gen24 << 40) | slot40` |
| `str` / `String` | 64-bit | GPR (`Handle` alias) | UTF-8 byte buffer handle (`"..."` materializes via `r6_str_from_ro`) |
| `struct` / `form` | 1–8 scalar fields | SROA / `sret` | Unboxed value aggregate (1–2 fields in registers; 3–8 fields via hidden `sret`) |
| `enum` / `element` | Tag + payload | 2-field SROA | Tagged union `(__tag: i64, __val: T)` with exhaustive `match` and `?` |
| `fn(...) -> R` | 64-bit | GPR | Direct machine-code function pointer |
| `Fn(...) -> R` | 2 × 64-bit | 2-field SROA | Closure pair `(__fp: u64, __env: i64)` (0-alloc for 0/1-cap closures) |

Explicit numeric conversions are written as typed constructors/intrinsics: `i32(x)`, `i64(x)`, `u64(x)`, `f32(x)`, `f64(x)`, `Handle(x)`, `f64_from_f32(x)`, `f32_from_f64(x)`, `i64_from_f64(x)`, and `r6_f64_to_bits(x)`.

---

## 2. Dual Syntax: Standard vs Spell Dialect

Runelle 2.0 treats **Standard** and **Spell** as two first-class surface spellings of the exact same language. Inside `rc6_3`, both lex directly to identical `KW_*` token IDs before parsing, guaranteeing **byte-for-byte identical SSA IR, `.o` object files, and `.rmi` module interfaces**.

### Exact 1:1 Stage-6 Keyword Mapping

| Standard Keyword | Spell Keyword | Role |
| --- | --- | --- |
| `program` | `spell` / `system` | Executable entry compilation unit |
| `module` | `domain` | Named library module header |
| `import` | `access` | Module dependency declaration |
| `export` / `pub` | `grant` / `manifest` | Exported symbol (`STB_GLOBAL` + `.rmi` entry) |
| `const` | `rune` | Module-local typed constant (`i32`, `i64`, `u64`, `f32`, `f64`, `Bool`) |
| `fn` | `art` | Function declaration |
| `struct` | `form` | Unboxed SROA / `sret` product type |
| `enum` | `element` | Tagged union sum type |
| `let` | `bind` | Local immutable or `mut` variable binding |
| `geis` | `ward` | Runtime invariant guard (`exit 2` on breach) |
| `service` | `foundation` | Lexical handler interface contract |
| `provide` | `channel` | Lexical scope binding handler implementations |
| `tether h as p, n` | `anchor h as p, n` | Scoped zero-copy handle pin with inline `ptr_*` access |
| `impl Trait for Type` | `grant Trait for Type` | Static-dispatch trait implementation |

### Side-by-Side Parity Example

```runelle
// Standard syntax                              // Spell syntax (bit-identical .o)
program                                         spell

const RANK: i64 = 7                             rune RANK: i64 = 7
struct Sigil { mana: i64, res: i64 }            form Sigil { mana: i64, res: i64 }
enum Affinity { Flame(i64), Aether }            element Affinity { Flame(i64), Aether }
service Leyline { fn amp(p: i64) -> i64 }       foundation Leyline { art amp(p: i64) -> i64 }

fn boost(p: i64) -> i64 {                       art boost(p: i64) -> i64 {
  geis p >= 0i64                                  ward p >= 0i64
  return p + RANK                                 return p + RANK
}                                               }

fn run(s: Sigil, buf: Handle) -> i64 {          art run(s: Sigil, buf: Handle) -> i64 {
  let mut acc: i64 = 0i64                         bind mut acc: i64 = 0i64
  provide Leyline { amp: boost } {                channel Leyline { amp: boost } {
    tether buf as p, n {                            anchor buf as p, n {
      acc = Leyline::amp(s.mana)                      acc = Leyline::amp(s.mana)
            + ptr_get64(p, 0u64, n / 8u64)                  + ptr_get64(p, 0u64, n / 8u64)
    }                                               }
  }                                               }
  return acc                                      return acc
}                                               }
```

Use the pure-Stage-6 formatter `runelle2-fmt` (`tools/stage6/runelle2-fmt.runelle`) to format or translate cleanly between dialects:

```bash
runelle2-fmt --to-spell app.runelle
runelle2-fmt --to-std   app.runelle
runelle2-fmt --check    app.runelle
```

See [examples/stage6/01_hello_dual_syntax.runelle](../examples/stage6/01_hello_dual_syntax.runelle) for a complete runnable Spell program exercising `form`, `element`, `foundation`/`channel`, `anchor`, and `ward`.

---

## 3. Generational Handles, Scratch Regions & Scope Tethering

Runelle 2.0 delivers deterministic memory safety without a complex borrow-checker lifetime calculus or garbage-collection pauses by combining **64-bit generational handles** with **three layers of compile-time and scoped overhead elimination**.

### 64-Bit Generational Handle Layout

```text
 63                  40 39                                     0
+----------------------+----------------------------------------+
|  generation (24 bit) |         slot index (40 bit)            |
|  1 .. 16,777,215     |  64 shards x 16 segs x 65,536 slots    |
+----------------------+----------------------------------------+
```

- **Capacity:** Up to **`67,108,864`** simultaneously live handles (`slot 0` is permanently invalid; bit `39` is reserved for disjoint concurrency sync handles).
- **Demand-paged backing:** Large allocations (`>= 65,536` bytes) map directly from OS virtual memory (`mmap` on POSIX / `VirtualAlloc` on Windows) with **no `128 MiB` ceiling**; smaller allocations (`< 65,536` bytes) use heap backing so hundreds of thousands of live small buffers never exhaust OS VMA limits.
- **Deterministic `exit 2` traps:** Any use-after-free (generation mismatch), double-free, slot-0 dereference, out-of-bounds access, cross-kind sync/vheap handle misuse, or freeing/reallocating a pinned handle immediately traps with `exit 2`.
- **Zero-leak verification:** Query `r6_vheap_live_handles()` and assert `geis r6_vheap_live_handles() == 0u64` before returning from `main()` or tests.

### Three-Layer Zero-Cost Safety Elimination

#### Layer 1 — SROA & Automatic Escape-to-Region (`opt_escape_to_region`)

Value structs decompose into hardware registers via SROA (`0` heap allocations). Furthermore, when a function allocates a constant-sized scratch buffer (`1..65536` bytes) via `r6_alloc` and frees it via `r6_free` without the handle escaping, `rc6_3`'s `opt_escape_to_region()` pass automatically rewrites it into a **bump-pointer scratch region frame** (`r6_region_enter` / `r6_region_alloc_u64` / `r6_region_exit`):

```runelle
// Compiles to 0 generational vheap allocations regardless of call count!
export fn scratch_histogram_sum(seed: i64) -> i64 {
  let buf: Handle = r6_alloc(256u64)
  let mut i: i64 = 0i64
  while i < 32i64 {
    r6_set64(buf, u64(i), (i + 1i64) * 3i64 + seed)
    i = i + 1i64
  }
  let mut acc: i64 = 0i64
  let mut j: i64 = 0i64
  while j < 32i64 {
    acc = acc + r6_get64(buf, u64(j))
    j = j + 1i64
  }
  r6_free(buf)
  return acc
}
```

#### Layer 2 — Explicit Thread-Local Scratch Region Frames

For variable-sized or multi-buffer phase scratch memory, open a thread-local `1 MiB` slab region frame explicitly and rewind it in O(1) on exit:

```runelle
fn explicit_region_dot(n: u64) -> i64 {
  let mark: u64 = r6_region_enter()
  let pa: u64 = r6_region_alloc_u64(n * 8u64)
  let pb: u64 = r6_region_alloc_u64(n * 8u64)
  let mut i: u64 = 0u64
  while i < n {
    ptr_set64(pa, i, n, i64(i) + 1i64)
    ptr_set64(pb, i, n, i64(i) * 2i64 + 1i64)
    i = i + 1u64
  }
  let mut sum: i64 = 0i64
  let mut j: u64 = 0u64
  while j < n {
    sum = sum + ptr_get64(pa, j, n) * ptr_get64(pb, j, n)
    j = j + 1u64
  }
  r6_region_exit(mark)
  return sum
}
```

#### Layer 3 — Scope Tethering (`tether` / `anchor`) & Inline Refinement

When scanning or transforming a long-lived heap buffer inside a hot loop, pin the handle **once** outside the loop with `tether h as p, n { ... }` (Spell: `anchor h as p, n { ... }`):

```runelle
fn fnv1a_scan(buf: Handle) -> u64 {
  let mut h: u64 = 14695981039346656037u64
  let prime: u64 = 1099511628211u64
  tether buf as p, n {
    let mut i: u64 = 0u64
    while i < n {
      // Bounds-checked inline load; opt_refinement() elides the bounds check
      // because the loop invariant guarantees 0 <= i < n!
      h = (h ^ u64(ptr_get8(p, i, n))) * prime
      i = i + 1u64
    }
  }
  return h
}
```

- While tethered (`tether_cnt > 0`), any call to `r6_free(buf)` or `r6_realloc(buf, ...)` traps deterministically with `exit 2`, proving the raw pointer `p` and byte length `n` stay valid for the entire scope.
- Available inline pointer intrinsics: `ptr_get8`, `ptr_set8`, `ptr_get64`, `ptr_set64`, `ptr_getf64`, and `ptr_setf64`.
- `rc6_3`'s interval & counted-loop refinement pass (`opt_refinement()`) statically proves bounds (`0 <= i < n`) and non-overflowing loop counters, marking proven-safe ops `IR_NO_TRAP` to emit raw native loads/stores with zero per-element checks.
- Exiting a `tether` block via normal fallthrough, `return`, or `?` automatically emits LIFO `r6_tether_exit`.

### Strings (`str` / `String`)

String literals (`"Runelle 2.0"`) live in `.rodata` and materialize as generational `Handle`s (`str` and `String` alias `Handle`). Strings support `tether s as p, n`, `r6_len(s)`, `r6_str_eq(a, b)`, `r6_str_concat(a, b)`, `r6_print_str(s)`, `r6_eprint_str(s)`, and `r6_write_handle(h)`. Free owned strings with `r6_free(s)` when no longer needed.

---

## 4. Enums, Exhaustive `match`, Postfix `?` & Large-Struct `sret` ABI

### Tagged Enums & Exhaustive `match`

`enum` (Spell: `element`) defines nominal tagged unions with unit or typed payload variants, lowered to a canonical 2-field SROA representation `(__tag: i64, __val: T)` with zero heap allocation:

```runelle
enum Outcome {
  Ok(i64),
  Err(i64),
}

enum Command {
  Add(i64),
  Scale(i64),
  Divide(i64),
  Reset,
}

fn apply_command(acc: i64, cmd: Command) -> Outcome {
  return match cmd {
    Command::Add(v) => Outcome::Ok(acc + v),
    Command::Scale(k) => Outcome::Ok(acc * k),
    Command::Divide(d) => if d == 0i64 { Outcome::Err(400i64) } else { Outcome::Ok(acc / d) },
    Command::Reset => Outcome::Ok(0i64),
  }
}
```

`rc6_3` enforces **compile-time exhaustiveness** on every `match` expression: omitting a variant fails compilation rather than silently producing undefined behavior. Exported enums serialize into `RMI1` `ENUM` records for separate compilation.

### Postfix `?` Propagation with Automatic LIFO Unwinding

Applying postfix `?` to an enum value unwraps variant `0` (such as `Ok(v)` or `Some(v)`) and early-returns any non-zero error variant — automatically unwinding **every active `tether`/`anchor` pin and `provide`/`channel` lexical service** in strict LIFO order before returning:

```runelle
fn run_guarded(seed: i64, div_by: i64, buf: Handle) -> Outcome {
  provide Audit { weight: inner_weight } {
    tether buf as p, n {
      let step1: i64 = apply_command(seed, Command::Scale(3i64))?
      let step2: i64 = apply_command(step1, Command::Divide(div_by))?
      let bonus: i64 = ptr_get64(p, 0u64, n / 8u64)
      return Outcome::Ok(step2 + bonus + Audit::weight())
    }
  }
  return Outcome::Err(500i64)
}
```

When `div_by == 0i64`, `?` releases the `tether` pin on `buf`, pops `Audit` back to its outer handler, and returns `Outcome::Err(400i64)`.

### Multi-Field Value Structs (`sret` Hidden-Pointer ABI)

Structs with 1–2 scalar fields flatten directly into hardware registers (`rax`/`rdx` or `xmm0`/`xmm1`). Structs with **3–8 scalar fields** (all-integer, all-float, or mixed int+float) automatically use the Stage-6c `sret` hidden-pointer ABI — allocating a caller stack slot via `IR_STACK_ADDR`, passing it as hidden parameter `0` (`__sret: u64`), and reloading cleanly across `if`-expressions and `.rmi` module boundaries:

```runelle
struct Report4 {
  code: i64,
  count: i64,
  total: f64,
  span: f64,
}
```

See [examples/stage6/05_enum_match_result.runelle](../examples/stage6/05_enum_match_result.runelle) for a complete runnable demonstration.

---

## 5. Generics, Traits, Spell `grant`, Function Pointers & Closures

### Monomorphized Generics & Static-Dispatch Traits

Runelle 2.0 implements **demand-driven monomorphization** (`Name__T0`) for generic structs and functions, alongside zero-vtable static trait dispatch (`trait`, inherent `impl Type`, `impl Trait for Type`, and Spell `grant Trait for Type`):

```runelle
struct Box<T> { val: T }
struct Circuit { power: i64 }
struct Crest { rank: i64 }

trait Evaluable {
  fn score(self) -> i64
}

impl Circuit {
  fn make(power: i64) -> Circuit { return Circuit { power: power } }
  fn boost(self, factor: i64) -> Circuit { return Circuit { power: self.power * factor } }
}

impl Evaluable for Circuit {
  fn score(self) -> i64 { return self.power + 10i64 }
}

// Spell syntax equivalent for trait implementation
grant Evaluable for Crest {
  fn score(self) -> i64 { return self.rank * 12i64 }
}

export fn evaluate<T: Evaluable>(item: T) -> i64 {
  return item.score()
}
```

- **Compile-time completeness:** Missing trait methods or unsatisfied bounds reject compilation.
- **Zero indirect overhead:** Bounded generic calls (`evaluate(c)`, `evaluate(r)`) monomorphize into direct static calls with zero vtables and zero heap boxing.

### Function Pointers & Closures

- **Function pointers (`fn(T...) -> R`):** Take the address of any top-level function via `IR_FN_ADDR` and invoke through `IR_CALL_IND`.
- **Closures (`Fn(T...) -> R`):** Written `|x: i64| -> i64 { x * slope + intercept }` or `|| -> i64 { 99i64 }` and lowered to a canonical 2-field value `(__fp: u64, __env: i64)`:
  - **0-capture and 1-capture (non-float) closures:** Environment is stored inline inside `__env` with **zero heap allocation**.
  - **Multi-capture or float-capture closures:** Captured values are packed into a generational vheap buffer stored in `__env`; free returned multi-capture closure environments with `r6_free(Handle(cl.__env))` when finished.

See [examples/stage6/03_generics_traits_closures.runelle](../examples/stage6/03_generics_traits_closures.runelle) for all four patterns running together with `0` leaked handles.

---

## 6. Lexical Services (`service`/`provide` & `foundation`/`channel`)

Services provide structured, lexically scoped dependency injection and effect substitution without passing context pointers through every intermediate function signature:

```runelle
service Policy {
  fn adjust(raw: i64) -> i64
}

fn standard_policy(raw: i64) -> i64 { return raw + 15i64 }
fn surge_policy(raw: i64) -> i64    { return raw * 2i64 + 5i64 }

fn compute(x: i64) -> i64 {
  return Policy::adjust(x)
}

fn demo() -> i64 {
  provide Policy { adjust: standard_policy } {
    let base: i64 = compute(20i64)        // 35
    provide Policy { adjust: surge_policy } {
      let surge: i64 = compute(20i64)     // 45
    }
    let restored: i64 = compute(20i64)    // 35 (LIFO restored)
    return base + restored
  }
}
```

- **Zero heap allocation:** Backed by a thread-local 256-slot FNV-1a handler table and undo stack (`r6_svc_push`, `r6_svc_pop`, `r6_svc_get`), performing **`0` vheap allocations** across nested scopes.
- **Deterministic unwinding & safety:** Normal exit, early `return`, and `?` all restore outer handlers in strict LIFO order. Invoking an unprovided `Service::method(...)` deterministically traps with `exit 2`.
- **Cross-module & Spell parity:** Exported services emit `SERVICE` records into `.rmi` interfaces, and Spell `foundation`/`channel` emits bit-identical machine code.

---

## 7. Native 128-Bit Hardware SIMD (`v2f64` & `v4f32`)

Runelle 2.0 exposes portable 128-bit packed floating-point vector types directly in the SSA IR, lowering natively to **x86-64 SSE2** (`addpd`/`mulpd`/`sqrtpd`, `addps`/`mulps`/`sqrtps`) and **AArch64 NEON** (`.2d`/`.4s` vector pipelines):

| Vector Type | Lanes | Operators | Intrinsics |
| --- | --- | --- | --- |
| `v2f64` | 2 × `f64` | `+`, `-`, `*`, `/` | `v2f64_splat(x)`, `v2f64_make(a, b)`, `v2f64_lo(v)`, `v2f64_hi(v)`, `v2f64_sqrt(v)`, `v2f64_hsum(v)` |
| `v4f32` | 4 × `f32` | `+`, `-`, `*`, `/` | `v4f32_splat(x)`, `v4f32_make(a, b, c, d)`, `v4f32_sqrt(v)`, `v4f32_hsum(v)` |

```runelle
fn dot_v4f32(steps: i64) -> f32 {
  let mut a: v4f32 = v4f32_make(0.25f32, 0.50f32, 0.75f32, 1.00f32)
  let mut b: v4f32 = v4f32_make(1.00f32, 0.75f32, 0.50f32, 0.25f32)
  let mut acc: v4f32 = v4f32_splat(0.0f32)
  let da: v4f32 = v4f32_splat(0.99999f32)
  let mut i: i64 = 0i64
  while i < steps {
    acc = acc + a * b
    a = a * da
    i = i + 1i64
  }
  return v4f32_hsum(acc)
}
```

Pair `v2f64` with `tether` + `ptr_getf64`/`ptr_setf64` to stream double-precision heap buffers directly into hardware vector registers (see [examples/stage6/04_simd_nbody.runelle](../examples/stage6/04_simd_nbody.runelle)). On Linux x64, `rc6_3` achieves **`1.02x` of C (`gcc -O2`)** (`13.8x` faster than Node.js) on `v4f32` dot reductions and **`1.10x` of C (`gcc -O2`)** (`1.83x` faster than Node.js) on `v2f64` AXPY.

---

## 8. 64-Shard Multithreaded Runtime & Concurrency

Stage-6d upgrades `bootstrap/linux/x64/stage6/runtime-stage6-vheap.c` into a portable, multithreaded C11 runtime with zero extra dynamic library dependencies on modern Linux (`NEEDED: [libc.so.6]` only on glibc 2.34+, native `SRWLOCK`/`CONDITION_VARIABLE`/`_beginthreadex`/`CreateProcessA` on Windows x64, and POSIX `pthread` on macOS/Linux ARM64).

### Architecture of the 64-Shard Virtual Heap & TLS Isolation

```mermaid
flowchart TB
    subgraph Threads ["OS Worker Threads (r6_thread_spawn)"]
        T1["Thread 1 (tid=1)<br/>TLS Region Slab + TLS Service Stack"]
        T2["Thread 2 (tid=2)<br/>TLS Region Slab + TLS Service Stack"]
        TN["Thread N (tid=N)<br/>TLS Region Slab + TLS Service Stack"]
    end
    subgraph Heap ["64-Shard Generational Virtual Heap (67.1M Slots)"]
        S0["Shard 0..15<br/>Per-Shard Lock + 16x64K Segs"]
        S1["Shard 16..31<br/>Per-Shard Lock + 16x64K Segs"]
        S2["Shard 32..63<br/>Per-Shard Lock + 16x64K Segs"]
    end
    subgraph Sync ["Disjoint Sync Handle Table (Bit 39 Set)"]
        SY["Thread / Atomic64 / Mutex / Chan64"]
    end
    T1 --> S0
    T2 --> S1
    TN --> S2
    T1 -.-> SY
    T2 -.-> SY
    TN -.-> SY
```

- **Low-contention allocation:** Slots partition as `shard = slot_idx & 63` and `local_idx = slot_idx >> 6`. Each thread prefers `tid & 63` with automatic cross-shard fallback, lock-free atomic telemetry (`r6_vheap_live_handles`, `r6_vheap_alloc_count`), and strict ascending shard lock ordering for two-handle ops (`r6_copy`, `r6_str_eq`, `r6_str_concat`) to prevent deadlocks.
- **Thread-local regions & services:** Every OS thread owns its own scratch region slab stack and lexical `service`/`provide` stack in TLS (`_Thread_local` / `__declspec(thread)`), automatically cleaned up via `r6_tls_cleanup()` on thread exit.
- **Disjoint sync handles:** Concurrency primitives carry bit `39` set (`1ULL << 39`), so passing a sync handle to a vheap API (or vice versa) traps deterministically with `exit 2`.

### Multithreading, Synchronization & OS Runtime APIs

| Category | Exports | Deterministic Safety Guarantees |
| --- | --- | --- |
| **OS Threads** | `r6_thread_spawn`, `r6_thread_join`, `r6_thread_id`, `r6_cpu_count`, `r6_yield` | Monotonic positive thread IDs (`main == 1`); null fn-ptr, self-join, or double-join traps `exit 2` |
| **Atomics** | `r6_atomic_new`, `r6_atomic_free`, `r6_atomic_load`, `r6_atomic_store`, `r6_atomic_add`, `r6_atomic_cas` | Sequentially consistent 64-bit atomics; `r6_atomic_add` traps `exit 3` on signed `i64` overflow |
| **Mutexes** | `r6_mutex_new`, `r6_mutex_lock`, `r6_mutex_unlock`, `r6_mutex_free` | Non-recursive checked mutexes: self-relock, foreign/unlocked unlock, or freeing while locked traps `exit 2` |
| **Channels (`Chan64`)** | `r6_chan_new`, `r6_chan_send`, `r6_chan_recv`, `r6_chan_recv_ok`, `r6_chan_close`, `r6_chan_free` | Bounded MPMC ring buffer (`cap` in `1..65536`); `send` returns `0` after close; `recv` on closed+empty traps `exit 2` |
| **OS & File I/O** | `r6_copy`, `r6_eprint_str`, `r6_env`, `r6_file_exists`, `r6_mkdir`, `r6_file_mtime_ns`, `r6_sleep_ms`, `r6_spawn_wait` | Overlap-safe `memmove` (`exit 2` on OOB), negative sleep traps `exit 2`, NUL-delimited argv subprocess execution |

### Pure Stage-6 Standard Library (`stdlib/stage6/`)

All modules under `stdlib/stage6/` compile cleanly via `rc6_3 --lib --emit-rmi`, reference zero Stage-4 `r4_*` symbols, and span:

- **Core:** `mem`, `str`, `vec`, `hashmap`, `math`, `bitset`, `heap`, `sort`, `graph`, `ring`
- **Data & Formats:** `hash` (SHA-256/CRC32/FNV-1a), `utf8`, `json`, `csv`, `toml`, `url`, `path`, `args`, `binpack`, `semver`, `uuid`, `time`, `decimal`, `bigint`
- **Concurrency & Systems:** `sync` (`Atomic64`/`Mutex`/`Chan64`/`WaitGroup`), `thread`, `io`, `actor`, `reactor`, `pool`
- **Extended Ecosystem:** `crypto`, `compress`, `regex`, `http`, `ws`, `html`, `mcp`, `markdown`, `template`, `diff`, `linalg`, `stats`, `fft`, `tensor`, `math3d`, `canvas2d`, `audio_dsp`, `proptest`, `wasm_emit`, `gpu_emit`, `obj_inspect`

---

## 9. Separate Compilation, Content-Hashed `.rmi` & Incremental DAG Builds

Runelle 2.0 replaces whole-program concatenation with **true separate compilation**. Each library module compiles once into a relocatable object (`.o` / `.obj`) plus a compact canonical interface file (`.rmi`):

```text
RMI1
HASH 0123456789abcdef
MODULE math_mod
ABI sysv-x64
STRUCT Vec2 2 x:f64 y:f64
ENUM Outcome 2 Ok:0:i64 Err:1:i64
SERVICE Calc 1 apply:42:1:i64->i64
FN vec_dot 4 f64 f64 f64 f64 -> f64
END
```

### How `.rmi` Content Hashing Accelerates Rebuilds

1. `HASH` is a **64-bit FNV-1a digest** computed strictly over the exported interface (`MODULE`, `ABI`, `STRUCT`, `ENUM`, `SERVICE`, `FN`) — **never over function bodies**.
2. Downstream modules pass `--import-rmi dep.rmi` so `rc6_3` resolves cross-module types, SROA/sret layouts, enums, and lexical service slots **without reparsing imported source files**.
3. When you edit only a function body inside `math_mod.runelle`, its emitted `HASH` stays identical: the incremental builder recompiles **only `math_mod.o`**, skips **every downstream `.o`**, and relinks directly.

```bash
# Compile library module once
rc6_3 lib/math_mod.runelle --lib --emit-rmi build/math_mod.rmi -o build/math_mod.o

# Compile consumer importing ONLY the .rmi interface
rc6_3 src/app.runelle --import-rmi build/math_mod.rmi -o build/app.o

# Link object files + Stage-6 runtime
cc -no-pie build/app.o build/math_mod.o build/runtime-stage6-vheap.o -Wl,-z,noexecstack -o build/app
```

### Native Stage-6 Toolchain & DAG Build Engine

| Tool | Source | Key Commands |
| --- | --- | --- |
| **`rc6_3`** | `bootstrap/linux/x64/stage6/runellec6-selfhost.runelle` | `<src> [-o out] [--lib] [--target t] [--emit-rmi p] [--import-rmi p] [--emit-exe bin]` |
| **`runelle2`** | `tools/stage6/runelle2-cli.runelle` | `build`, `run`, `check`, `rmi-hash <file.rmi>` (zero-Node native CLI) |
| **`build-graph.js`** | `tools/stage6/build-graph.js` | Multi-module `runelle2.json` DAG topo-sort, `.runelle-cache/graph.json` incremental cache |
| **`runelle2-fmt`** | `tools/stage6/runelle2-fmt.runelle` | `<file>`, `--check`, `--to-spell`, `--to-std` (zero-Node formatter & dialect translator) |
| **`runelle2-test`** | `tools/stage6/runelle2-test.runelle` | TAP v13 zero-Node native `.runelle` test runner with timing & `--import-rmi`/`--link-obj` |
| **`runelle2-pkg`** | `tools/stage6/runelle2-pkg.runelle` | `init`, `hash`, `lock`, `verify` native package manifest & lockfile tool |

---

## 10. 4-OS Cross-Compilation Targets & Zero-Linker `--emit-exe`

A single `rc6_3` binary directly emits native relocatable object files for all four desktop/server targets with zero external assemblers or cross-compilers:

| Target Flag | Object Format | Architecture / ABI | Linking & Notes |
| --- | --- | --- | --- |
| `--target x64-elf` *(default)* | ELF64 `ET_REL` (`.o`) | Linux x86-64 / SysV AMD64 | `gcc -no-pie app.o runtime-stage6-vheap.o -Wl,-z,noexecstack -o app` (`libc.so.6` only, `GNU_STACK RW`) |
| `--target win64-coff` | PE/COFF (`.obj`) | Windows x64 / MS x64 | `cl /nologo /O2 /Fe:app.exe app.obj runtime-stage6-vheap.obj` (32B shadow space, `ud2` traps) |
| `--target arm64-elf` | ELF64 `ET_REL` (`.o`) | Linux ARM64 / AAPCS64 | `cc app.o runtime-stage6-vheap.o -Wl,-z,noexecstack -o app` (`brk #2`/`#3` traps, NEON SIMD) |
| `--target arm64-macho` | Mach-O 64 (`.o`) | macOS Apple Silicon / AAPCS64 | `clang app.o runtime-stage6-vheap.o -o app` (`_`-prefixed C symbols; **100% bit-identical `.text`** to `arm64-elf`) |
| `--emit-exe <bin>` | ELF64 `ET_EXEC` | Linux x86-64 (zero linker) | Standalone static image (`456 B` minimal) using raw `syscall 1`/`231`, no `libc` or `ld` required |

Verify all 4 targets and reproducible release bundles with:

```bash
# Cross-OS verification suite across all 4 targets
node tools/ci/stage6-cross-verify.js --compile-only --json

# Reproducible release packager & SHA256SUMS verifier
node tools/ci/package-stage6-release.js --target linux-x64 --version 2.0.0 --out /tmp/r2-dist
node tools/ci/package-stage6-release.js --verify /tmp/r2-dist
```

---

## 11. Showcase Programs & Native Benchmarks (vs C `-O2` & Node.js)

Try the [standalone oscilloscope](../examples/stage6/scope/README.md) to
build a native PNG and WAV exporter from separately compiled Stage-6
modules. Its optional Linux SDL2 monitor exercises a hidden window,
synthetic events and queued audio with dummy drivers.

### Six Runnable Showcase Programs (`examples/stage6/`)

Every showcase compiles across all 4 OS targets, runs natively with deterministic stdout, links strictly against `libc.so.6` with `GNU_STACK RW`, and asserts `r6_vheap_live_handles() == 0`:

| Example | Highlights |
| --- | --- |
| [`01_hello_dual_syntax.runelle`](../examples/stage6/01_hello_dual_syntax.runelle) | Pure Spell syntax (`spell`, `rune`, `form`, `element`, `foundation`/`channel`, `anchor`, `ward`) compiled directly to bare metal |
| [`02_regions_and_services.runelle`](../examples/stage6/02_regions_and_services.runelle) | Automatic `opt_escape_to_region()` (`0` vheap allocs across 64 calls), explicit scratch regions, and early-return LIFO `service`/`provide` |
| [`03_generics_traits_closures.runelle`](../examples/stage6/03_generics_traits_closures.runelle) | Monomorphized `Box<T>` & `evaluate<T: Evaluable>`, `impl` & Spell `grant`, function pointers, 0/1-cap inline closures, and returned multi-cap closures |
| [`04_simd_nbody.runelle`](../examples/stage6/04_simd_nbody.runelle) | 4-wide `v4f32` orbital N-body integrator and 2-wide `v2f64` tethered particle energy kernel |
| [`05_enum_match_result.runelle`](../examples/stage6/05_enum_match_result.runelle) | Exhaustive `enum`/`match`, postfix `?` unwinding both `tether` and `provide`, and 4-field float & mixed `sret` ABI returns |
| [`06_json_wordcount_cli.runelle`](../examples/stage6/06_json_wordcount_cli.runelle) | Practical standalone UTF-8 & JSON structural word-count CLI (`--text <payload>`, `<filepath>`, or built-in sample) returning compact JSON stats |

### Native Benchmark Suite (`tools/bench/stage6-bench.mjs`)

Run the 5-kernel native benchmark suite comparing **Runelle 2.0 Stage-6 (`rc6_3`)** against **C (`gcc -O2`)** and **Node.js**:

```bash
node tools/bench/stage6-bench.mjs --quick --json /tmp/test_s6_showcase/bench.json
```

Measured reference results on Linux x86-64 (`rc6_3`, `gcc 13.3.0 -O2`, Node `v22.23.5`, `--quick`, 3 trials, 1 warmup, total run time `~3.3 s`):

| Workload | Runelle 2.0 (ms) | C `gcc -O2` (ms) | Node.js (ms) | vs C | vs Node.js | `rc6_3` Compile (ms) | Stripped Bin (B) | NEEDED | Check |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| `simd_f32_dot` | 5.931 | 5.829 | 81.612 | 1.02x of C | 13.76x | 18.93 | 43544 | `libc.so.6` | PASS |
| `simd_f64_axpy` | 5.162 | 4.692 | 9.437 | 1.10x of C | 1.83x | 11.50 | 43544 | `libc.so.6` | PASS |
| `sret_vec3_transform` | 7.963 | 6.155 | 14.473 | 1.29x of C | 1.82x | 15.34 | 43544 | `libc.so.6` | PASS |
| `region_scratch_loop` | 10.718 | 5.760 | 142.302 | 1.86x of C | 13.28x | 6.51 | 43544 | `libc.so.6` | PASS |
| `tether_byte_scan` | 5.086 | 4.191 | 264.911 | 1.21x of C | 52.09x | 5.94 | 43544 | `libc.so.6` | PASS |

All 5 workloads verify identical numeric/hash outputs across Runelle 2.0, C `-O2`, and Node.js, assert `r6_vheap_live_handles() == 0`, verify `GNU_STACK RW`, and depend solely on `libc.so.6`.

---

## 12. Migrating from Runelle 1.x to Runelle 2.0

Runelle 2.0 lives strictly alongside frozen Stage-4/5 (`v1.2`/`v1.3`) contracts so existing projects can migrate module by module without breaking builds.

### Core Upgrade Checklist

1. **Explicit native types:** Replace untyped `Int` (`i32`) with explicit `i64` (signed counts/indices), `u64` (lengths/masks/hashes), `f64`/`f32` (unboxed floats), and `Handle`/`str`.
2. **Runtime calls (`r4_*` → `r6_*`):** Switch `r4_alloc`/`r4_realloc`/`r4_free`/`r4_len` to `r6_alloc`/`r6_realloc`/`r6_free`/`r6_len`, `r4_print_h` to `r6_print_str`, `r4_clock_ms` to `r6_clock_ns`, and `r4_live_handles` to `r6_vheap_live_handles`.
3. **Eliminate global `g_cells`:** Store persistent state in generational `Handle` buffers or `r6_root_set`/`r6_sget`/`r6_sput` instead of fixed global arrays.
4. **Upgrade hot loops & error handling:** Replace repeated `r4_get8`/`r4_get32` loops with `tether h as p, n { ptr_get8(...) }`, replace integer error codes with `enum`/`match`/`?`, and replace manual callback threading with lexical `service`/`provide`.
5. **Switch to separate compilation:** Compile reusable libraries once via `rc6_3 --lib --emit-rmi` and consume them with `--import-rmi` instead of whole-program source concatenation.
6. **Verify hygiene:** Link only `runtime-stage6-vheap.o` (zero `r4_*` symbols), assert `r6_vheap_live_handles() == 0u64`, and test cross-target builds across all 4 `--target` backends.

For complete Stage-4 → Stage-6 API tables and step-by-step migration recipes, see [docs/MIGRATION_2.0.md](MIGRATION_2.0.md) and [docs/STAGE6_ARCHITECTURE.md](STAGE6_ARCHITECTURE.md).
