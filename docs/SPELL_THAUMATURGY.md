# Runelle Spell Thaumaturgy & Standard Parity Guide

Runelle supports two strictly equivalent surface dialects — **Standard** and **Spell** — that lower to the same canonical Stage-4 representation, enforce the same static checks, and share the same runtime semantics.

Every keyword in the finalized Spell dialect has **one distinct semantic role** with zero redundant synonyms.

---

## 1. The 4-Stage Spell-Carving Architecture

The Spell dialect reads top-to-bottom like carving and executing a formal magecraft ritual:

### Stage 1 — Drawing the Circle (Scope & Lineage)
Establish the unit boundary, import lineage, and granted exports.

| Standard | Spell | Role |
|---|---|---|
| `program` | `system` | Executable entry compilation unit |
| `module Name` | `domain Name` | Named module boundary (enforced by `sealed`/`seal`) |
| `import path` | `access path` | Dot-path (`std.io`, `math::{dot, Vec2}`) or relative quoted (`"./util.runelle" [as util]`) import with deduplication and cycle guard |
| `export` | `grant` | Mark a declaration as exported from the current unit |

> **Reserved name — `crest` (Magic Crest):** `crest` is intentionally **not** a synonym for `domain`/`module`. It is reserved for future package-level re-export facade and lineage lockfile semantics.

### Stage 2 — Carving Runes, Forms & Sigils (Inscribed Blueprints)
Inscribe constants, types, interfaces, encapsulation boundaries, and attunements.

| Standard | Spell | Role |
|---|---|---|
| `const NAME = ...` | `rune NAME = ...` | Immutable compile-time carved constant |
| `struct T { ... }` | `form T { ... }` | Nominal product (record) type |
| `enum E { ... }` | `aspect E { ... }` *(also `element`)* | Nominal tagged union (sum type); Stage-4 Spell uses `aspect`, while `element` is also accepted for v1 Pure Core compatibility |
| `trait Tr { ... }` | `sigil Tr { ... }` | Interface declaring required method signatures and associated functions |
| `sealed struct T` / `sealed trait Tr` | `seal form T` / `seal sigil Tr` | **Concealment of Mystery:** forbids constructing the type or implementing the trait outside its defining `module`/`domain` |
| `impl T { ... }` | `attune T { ... }` | Inherent methods and associated functions (`T::assoc(...)`, `x.method(...)`) |
| `impl Tr for T { ... }` | `attune T with Tr { ... }` | Trait/sigil implementation with completeness, receiver, and arity checks |

### Stage 3 — Binding Oaths & Weaving Arts (Logic & Control Flow)
Define callable arts, erased contracts, local bindings, pipelines, and tracing loops.

| Standard | Spell | Role |
|---|---|---|
| `fn f(...) -> R` | `art f(...) -> R` | Callable function / magecraft formula |
| `kernel fn ...` | `incantation art ...` | GPU / isolated kernel entry point |
| `geis <cond>` | `geis <cond>` | Static, erased compile-time oath (*Self-Geas Scroll*) — distinct from runtime-checked `ward` |
| `ward` | `ward` | Runtime-checked guard / sandbox boundary (*Bounded Field*) — distinct from erased `geis` |
| `weave` | `weave` | Structured execution pipeline / staged Formalcraft |
| `let [mut] x = ...` | `bind [mut] x = ...` | Introduce a local immutable (or `mut`) binding |
| `for i in 0..n` / `0..=n` / `for x in items` | `trace i in 0..n` / `0..=n` / `trace x in items` | Half-open range, overflow-safe inclusive range (`..=`), or `Vec`/`VecOf<T>` iteration |

### Stage 4 — Materializing, Channeling & Chanting (Execution)
Instantiate new values, project updated copies, invoke arts, cast inline closures, channel scalar types, and speak interpolated strings.

| Standard | Spell | Role |
|---|---|---|
| `Type { ... }` | `generate Type { ... }` | Direct construction of a `struct`/`form` (distinct from `project`) |
| `Type { f: v, ..base }` | `project Type from base { f: v }` *(or `project base { f: v }` when `base`'s type is known)* | **Projection:** copies all unspecified fields from `base` once and overrides listed fields |
| `f(...)` | `invoke f(...)` | Explicit call to an `fn`/`art` (distinct from `cast` closures) |
| `\|x: Int\| -> f64 { ... }` | `cast \|x: Int\| -> f64 { ... }` | Inline anonymous Spell closure (exclusively reserved for closures) |
| `<expr> as <Type>` | `<expr> into <Type>` | Contextual infix scalar conversion (`f64`, `f32`, `i32`/`Int`, `u64`, `u32`, `bool`/`Bool`) |
| `f"Hello {name}"` | `aria"Hello {name}"` | **High-Speed Aria:** single canonical interpolated string prefix (`{{`/`}}` escape literal braces; plain `"..."` stays 100% raw) |

> **Removed / avoided names:**
> - `verse` is **not** accepted; `aria"..."` is the single canonical Spell interpolation prefix.
> - `cast` is **exclusively** for Spell closures (`cast |...|` / `cast || ...`), never for scalar type conversion (`into`).
> - `code` is intentionally avoided to prevent collision with general identifiers and Mystic Code terminology.

---

## 2. Contextual Parsing & Zero-Collision Guarantees

Several ergonomics keywords are parsed **contextually** so existing programs and identifier names continue compiling unchanged:

- `trace` and `for` parse as loops only when followed by `<ident> in ...`.
- `into` parses as an infix scalar cast only when immediately followed by a recognized scalar target type (`f64`, `f32`, `i32`, `Int`, `u64`, `u32`, `bool`, `Bool`), so `let into = 5` compiles cleanly.
- `seal` / `sealed` act as encapsulation modifiers only immediately before `struct`, `form`, `trait`, or `sigil`, so variables named `seal` or `sealed` remain valid.
- `project` acts as Projection only when followed by `Type from base { ... }` or `base { ... }` on the same line inside expression value position, so `let project = 1` remains valid.
- `generate` acts as a constructor prefix only when followed by a known `struct`/`form`/`enum`/`aspect`/`element` name.
- `cast` acts as a Spell closure prefix only when followed by `|` or `||`, so `fn cast(x: Int) -> Int` and `cast(x)` remain valid.
- Plain `"Hello {name}"` double-quoted strings remain **100% raw** with zero interpolation. Only `f"..."` and `aria"..."` interpolate `{expr}`.

---

## 3. Magecraft Architecture Mappings

Runelle's Spell terminology maps directly onto Type-Moon / Fate magecraft concepts and concrete Stage-4 runtime architecture:

| Magecraft Concept | Runelle Architecture |
|---|---|
| **Magic Circuits** | Execution lanes, worker threads, and SIMD/GPU dispatch lanes executing formulas independently |
| **Od vs Mana & Leylines** | Thread-local / stack / private heap memory (**Od**) vs shared global / arena / GPU buffer pools (**Mana & Leylines**) |
| **Magecraft Foundation** | The standard library, runtime object (`runtime-stage4*.o`), effect registry, and host ABI that give spells stable meaning |
| **Formalcraft & Rituals** | Ahead-of-time compilation, monomorphization, import resolution, and staged setup separated from runtime execution |
| **Incantations (One-Step, One-Bar, Ten-Count, High-Speed Aria, Divine Words)** | Scales of invocation complexity: single inline expression (`One-Step`), short helper / `invoke` (`One-Bar`), multi-statement ritual (`Ten-Count`), concise interpolated string `aria"..."` (`High-Speed Aria`), and lowered `incantation` GPU kernels (`Divine Words`) |
| **Geis / Self-Geas Scroll** | `geis` — a static, compile-time erased contract/oath binding caller and callee without runtime overhead |
| **Magic Crest** | Reserved `crest` facade for inherited module re-exports, package manifests, and lockfile lineage |
| **Mystic Codes** | First-class callable values: one-shot linear / `FnOnce` charged jewel vs reusable `Fn` staff |
| **Bounded Fields** | `ward` — runtime-checked guards, capability gates, and sandboxed memory/IO boundaries (distinct from static `geis`) |
| **Reality Marble** | Isolated execution domain — sandboxed VM instance or GPU kernel address space (`incantation`) |
| **Concealment of Mystery** | `sealed` / `seal` module-domain encapsulation preventing external construction or trait implementation |
| **Gradation Air (Projection)** | `project Type from base { ... }` / `Type { ..., ..base }` synthesizing a modified replica from a traced base value |

### The 7-Step UBW Tracing Pipeline

Runelle's `trace` loop and Stage-4 lowering mirror the 7 steps of Structural Grasping & Projection:

1. **Judging the Concept of Creation** — Lex and identify unit header (`system`/`domain`/`program`/`module`), dialect surface, and `import`/`access` lineage.
2. **Hypothesizing the Basic Structure** — Parse declarations (`form`/`struct`, `sigil`/`trait`, `seal`/`sealed`, `art`/`fn`) and construct the arena AST.
3. **Duplicating the Composition Material** — Recursively load, deduplicate, and cycle-guard imported files while preserving each node's originating source buffer and module symbol.
4. **Imitating the Skill of Its Making** — Verify `sigil`/`trait` completeness, receiver kinds, arity, and `seal`/`sealed` domain encapsulation boundaries.
5. **Sympathizing with the Experience of Its Growth** — Lower `trace`/`for` loops (snapshotting `Vec` `buf`/`len` and using overflow-safe `done` flags for `..=`), `project`/`..base` (hoisting `base` once), `self`/`Self` receivers, `into`/`as` scalar casts, and `aria"..."`/`f"..."` interpolations.
6. **Reproducing the Accumulated Years** — Monomorphize generics, emit mangled inherent (`T__im_m`) and trait (`T__tr_Tr_m`) functions, and attach non-duplicate runtime externs.
7. **Excelling Every Manufacturing Process** — Emit canonical Stage-4 IR and compile/optimize natively via `rc4opt_3` into standalone machine code.

---

## 4. Current Runtime Cast Notes & Honest Limits

- Scalar conversions (`<expr> into <Type>` / `<expr> as <Type>`) lower directly to Stage-4 scalar runtime intrinsics (`r4_f64_from_i32`, `r4_f64_to_i32`, `r4_f64_from_u64`, `r4_f64_to_u64`, `r4_f64_from_f32_bits`, `r4_f64_to_f32_bits`, `r4_f32_from_i32_bits`, `r4_f32_to_i32_bits`, `r4_f32_from_u64_bits`, `r4_f32_to_u64`, `r4_u64_from_u32`, `r4_i64_lo`).
- **Full 64-bit `u64` <-> `f64`/`f32` conversions:** `u64` -> `f64`/`f32` uses pure-C11 IEEE-754 round-to-nearest-even conversion with zero libm dependency. `f64`/`f32` -> `u64` clamps `NaN` and values `<= 0.0` to `0u64`, saturates values `>= 2^64` (`18446744073709551616.0`) to `UINT64_MAX` (`18446744073709551615u64`), and truncates in-range values directly to `uint64_t`.
- **`sealed`/`seal` boundary scope:** Encapsulation is enforced across `module`/`domain` headers within the lowered compilation unit (including recursively imported files).
- **`runelle migrate` scope:** Bidirectional `--to-spell` / `--to-standard` handles strict 1-to-1 rewrites across headers, declarations, `for`/`trace`, `trait`/`sigil`, `impl`/`attune`/`with`, `f"..."`/`aria"..."`, `Type { ..., ..base }` / `project Type from base { ... }`, `as`/`into` (scalar targets only), and `sealed`/`seal` (before type/trait declarations), while preserving comments, plain strings, `.field` accesses, and `cast |...|` closures.

---

## 5. Side-by-Side Runnable Examples

### Spell Dialect

```runelle
system

extern art r4_print_h(h: Int) -> Int
extern art r4_write(b: Int) -> Int

rune BASE_RANK: Int = 5

seal form Blade {
  power: Int,
  years: Int,
}

seal sigil Relic {
  art rank(self) -> Int
}

attune Blade {
  art forge(power: Int) -> Self {
    return generate Blade { power: power, years: 1 }
  }
}

attune Blade with Relic {
  art rank(self) -> Int {
    return self.power + self.years
  }
}

art main() -> Int {
  bind origin = Blade::forge(BASE_RANK)
  bind copy = project Blade from origin { years: 10 }
  bind lift = cast |x: Int| -> f64 { x into f64 }
  bind mut total = 0
  trace i in 1..=3 {
    total = total + i
  }
  bind ratio = lift(copy.rank() + total) / 2 into f64
  r4_print_h(aria"rank={copy.rank()}, sum={total}, ratio={ratio} {{ok}}")
  r4_write(10)
  return 0
}
```

### Standard Dialect (Exact 1-to-1 Equivalent)

```runelle
program

extern fn r4_print_h(h: Int) -> Int
extern fn r4_write(b: Int) -> Int

const BASE_RANK: Int = 5

sealed struct Blade {
  power: Int,
  years: Int,
}

sealed trait Relic {
  fn rank(self) -> Int
}

impl Blade {
  fn forge(power: Int) -> Self {
    return Blade { power: power, years: 1 }
  }
}

impl Relic for Blade {
  fn rank(self) -> Int {
    return self.power + self.years
  }
}

fn main() -> Int {
  let origin = Blade::forge(BASE_RANK)
  let copy = Blade { years: 10, ..origin }
  let lift = |x: Int| -> f64 { x as f64 }
  let mut total = 0
  for i in 1..=3 {
    total = total + i
  }
  let ratio = lift(copy.rank() + total) / 2 as f64
  r4_print_h(f"rank={copy.rank()}, sum={total}, ratio={ratio} {{ok}}")
  r4_write(10)
  return 0
}
```

Convert cleanly back and forth with the native CLI:

```sh
runelle migrate blade.runelle --write --to-spell
runelle migrate blade.runelle --write --to-standard
```
