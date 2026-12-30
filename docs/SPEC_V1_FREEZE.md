# Runelle Language Specification v1.0 (Frozen Core & Standalone Native Profiles)

- **Document ID:** `RUNELLE-SPEC-1.0-FROZEN`
- **Specification Version:** `1.0.0-frozen`
- **Binary ABI Companion:** [`docs/ABI_V1.md`](ABI_V1.md) & [`docs/abi-v1-manifest.json`](abi-v1-manifest.json)
- **Historical RC Baseline:** [`SPEC_1_0.md`](../SPEC_1_0.md) (preserved unchanged as historical Release Candidate record)
- **Organization:** Mashiron Labs (`https://github.com/Yuuzulight/Runelle`)

---

## 0. Status, Scope & Normative Conventions

The key words **MUST**, **MUST NOT**, **REQUIRED**, **SHALL**, **SHOULD**, and **MAY** in this specification are to be interpreted as normative requirements.

Runelle v1.0 freezes a **deterministic, bounded, capability-explicit programming language** with:

1. **Zero implicit I/O or ambient authority** in pure programs and standalone `Bytes` modules.
2. **Checked signed 32-bit two's-complement integer arithmetic** (`Int`) with zero undefined behavior and zero silent wraparound.
3. **Deterministic evaluation order, pre-order fuel accounting, and fault precedence** verified identically across the JavaScript reference evaluator, direct WebAssembly (`wasm32-unknown-unknown`), direct native machine-code emitters (`linux-x64`, `win64-coff`, `arm64-macho`, `arm64-elf`), and the 100% self-hosted native compiler (`runellec`).
4. **First-class Standard and Spell surface dialects** standing in exact 1:1 semantic bijection (compiling to bit-identical native machine code).

> [!NOTE]
> **Honest Platform Verification Boundary:** Every claim in this specification reflects actual repository evidence:
> - **Hardware-verified on Linux x86-64:** Pure JS interpreter/verifier, direct WebAssembly, Linux x86-64 ELF64 (`linux-x64`, `opt-v3`/`opt-v4`, self-hosted `runellec3` 3-stage bit-identical fixed point), self-hosted native `fmt`/`check`/`build`, and direct AVX2 SIMD kernels (`compiler/experimental/simd-x64` & `runellec-simd.runelle`).
> - **Hardware-verified on Darwin ARM64 (CI release baseline):** Pure JS suite, Rust-backed scalar CLI, and Darwin `arm64` 3-stage self-hosting (`bootstrap/darwin/arm64/`).
> - **Offline-verified on Linux x86-64 (awaiting target-OS CI hardware runs):** Windows x64 PE/COFF `.obj` emission (`win64-x64.js`, `runellec-win64.runelle`) via `validateCoff`, `assertReadOnlyR13Win64`, GNU `objdump`, and Linux x64 MS-ABI canary execution; ARM64 Mach-O & ELF64 `.o` emission (`arm64-target.js`, `runellec-arm64.runelle`) via `validateArm64MachO`, `validateArm64Elf`, GNU `readelf`, and raw-binary AArch64 emulation (`arm64-decode.js`).
> - **Host-oracle-verified only (`gpuVerified: false` on GPU-less hosts):** CUDA checked kernels (`compiler/cuda-add/`, `compiler/cuda-kit/`). Device execution remains `gpuVerified: false` until executed on NVIDIA CUDA hardware.

---

## 1. Lexical Structure, UTF-8 & Comments

### 1.1 Character Encoding & UTF-8 Validation

- Runelle source text MUST be valid **RFC 3629 UTF-8** (no NUL `0x00`, no raw C0 control bytes `< 0x20` other than horizontal tab `0x09`, LF `0x0A`, and CR `0x0D`, no DEL `0x7F`, no overlong encodings, no UTF-16 surrogates `U+D800..U+DFFF`, no code points `> U+10FFFF`, no bare continuation bytes, and no truncated multibyte sequences).
- Non-ASCII bytes are forbidden in code tokens (identifiers, keywords, numbers, punctuation) and are permitted ONLY inside opt-in `"..."` string literals (`strings` header) or `//` comments in profiles that enable comments.
- Self-hosted `runelle-check` enforces full RFC 3629 UTF-8 cleanliness across the entire source file (including inside `//` comments and `"..."` string literals).

### 1.2 Whitespace & Comments by Profile

| Profile | Whitespace | Comments | Source Size Cap | Identifier Rule |
| --- | --- | --- | ---: | --- |
| **Pure JS Core** (`runelle/pure.js`, `runelle/check.js`, `runelle/strings.js`) | Space (`0x20`), Tab (`0x09`), CR (`0x0D`), LF (`0x0A`) | **None** (`//` rejected as `Syntax`) | `8,192` UTF-16 units/unit (`32,768` B CLI read cap; `16` libs / `32,768` UTF-16 units per graph) | `/^[A-Za-z_][A-Za-z0-9_]*$/` |
| **Bootstrap `#219` Seed** (`bootstrap/compiler.runelle`, `stage3`) | Space, Tab, CR, LF | **None** | `65,536` bytes | `[A-Za-z_][A-Za-z0-9_]*` (`<= 5`-char lowercase `[a-z]{1,5}` in self-host compiler sources) |
| **Self-Hosted Native Toolchain** (`runellec` Mode A/B, `runellec-arm64`, `runellec-win64`, `runellec-simd`, `runelle-fmt`, `runelle-check`) | Space, Tab, CR, LF | `//` single-line comments to LF or EOF | `131,072` bytes (128 KiB) | `/^[A-Za-z_][A-Za-z0-9_]*$/` (arbitrary length, interned) |

### 1.3 Tokens & Literals

- **Identifiers:** `[A-Za-z_][A-Za-z0-9_]*`. Case-sensitive.
- **Integer Literals:** Optional unary `-` followed immediately by one or more ASCII decimal digits `[0-9]+`, representing a value strictly within signed 32-bit range `[-2147483648, 2147483647]`. Values outside this range MUST fail statically (`Range` in pure JS; `number` exit `2` in `runelle-check`/`stage3`/`runellec`). Leading `+`, decimal points, exponents, and alphanumeric suffixes (`123abc`) are rejected.
- **Boolean Literals:** `true` (canonical value `1`) and `false` (canonical value `0`).
- **String Literals (`strings` opt-in, Pure JS Core & `runelle-check`/`runelle-fmt`):**
  - Single-line double-quoted `"..."`; raw C0 controls (`< 0x20`) and DEL (`0x7F`) are rejected (`StringControl`).
  - Supported escapes: `\n`, `\t`, `\r`, `\"`, `\\`, `\$`, and `\u{H...}` (`1..6` hex digits; unpaired surrogates and `> U+10FFFF` rejected with `StringUnicode`).
  - Scalar interpolation `${ident}`: up to `32` holes per literal (`StringHoles`), referencing only an in-scope `Int`/`Bool` parameter, `match` binding, or local `const`/`rune` (`InterpolationType`).
  - Cumulative rendered UTF-8 size per evaluation capped at `MAX_TEXT = 4,096` bytes (`StringLimit`), charging `1` fuel unit per rendered UTF-8 byte.
- **Punctuation & Delimiters:** `->`, `(`, `)`, `{`, `}`, `[`, `]`, `<`, `>`, `,`, `:`, `;`, `.`, `=`, `?`, `&`.

---

## 2. Standard & Spell Dialects (Normative 1:1 Bijection & Grammar)

Runelle provides two first-class surface spellings — **Standard (Classic)** and **Spell (System/Domain)** — selected per source file by its opening header (`program`/`module` vs `system`/`domain`; or `art`/`bind` in host jobs). Standard and Spell library units link together seamlessly in the same module graph.

### 2.1 Normative Standard <-> Spell Dialect Bijection Table

| Standard (Classic) | Spell (Themed) | Grammar Role | Profile Scope & Notes |
| --- | --- | --- | --- |
| `program` | `system` | Pure entry unit header | Pure Core, Mode A, Mode B |
| `module` | `domain` | Pure library unit header | Pure Core, Mode B |
| `fn` | `art` | Function declaration | Pure Core, Host Job, Mode A, Mode B |
| `struct` | `form` | Nominal record / flat value struct | Pure Core, Mode A (`#219` `system`), Mode B Extended & `runellec3` |
| `enum` | `element` | Nominal sum type declaration | Pure Core (interpreter, `runEnumResult`) |
| `const` | `rune` | Private compile-time scalar constant | Pure Core, Mode B |
| `let` | `bind` | Local / host-job binding | Host Job (`runelle/check.js`); `#219` `system` immutable local; Stage-4 roadmap |
| `import` | `access` | Explicit function import (`<Mod>.<fn>`) | Pure Core, Mode B |
| `impl` | `grant` | Trait implementation binding (`for T = fn;`) | Pure Core (`runelle/pure.js`; binds trait method only, grants no host authority). See visibility note below. |
| `drop` | `release` | Explicit linear ownership drop | Host Job (`runelle/check.js`) |
| `P(...)`, `E.V(...)`, `C()` | `generate P(...)`, `generate E.V(...)`, `generate C()` | Optional constructor prefix | Pure Core (`generate` is reserved in themed pure files; zero extra fuel) |
| `f(...)`, `add(...)` | `invoke f(...)`, `invoke add(...)` | Contextual pure call prefix | Pure Core & `opt-v3`: user functions + scalar built-in ops (`invoke` before `ident(` or `ident<`); self-hosted `runellec3` Mode B: user/imported function calls (`invoke f(...)` / `invoke M.f(...)`). Not reserved; zero extra fuel. |
| `requires <pred>` | `geis <pred>` | Precondition / runtime guard | Dual-profile semantics — see Section 2.2 & Section 4.4 |

**Module Visibility Note (`export` vs `grant`):**
- In frozen v1.0 Pure Core and Mode B (`runelle/pure.js`, `bytes-linker.js`, `runellec.runelle`), library exports use `export fn` (Standard) or `export art` (Spell `domain`), while `grant` is the Spell spelling of `impl` for trait bindings (granting zero host privileges).
- Unchanged shared keywords across both dialects: `export`, `trait`, `for`, `return`, `if`, `else`, `match`, `repeat`, `input`, `Bytes`, `strings`, `Int`, `Bool`, `String`, `true`, `false`, `ensures`, and built-in operations (`add`, `sub`, `mul`, `div`, `lt`, `eq`, `not`, `length`, `byte`).
- Existing Standard declaration keywords remain accepted inside themed files, EXCEPT raw `authority` and `requires`, which MUST be rejected (`Reserved`) in themed pure files (`rejectPermissions` in `runelle/check.js`).
- Forward Stage-4 systems profile roadmap (non-normative for v1.0): extends `grant` to also act as an export alias alongside `export` in Stage-4 systems units.

### 2.2 Dialect Equivalence Invariant (Normative)

> **Theorem (Bit-Identical Dialect Bijection):** For any valid Standard program `(E_std, L_std)` and its mechanically translated Spell counterpart `(E_spell, L_spell)` under the bijection table in Section 2.1 (including optional `invoke` / `generate` prefixes where supported by the target profile), lowering MUST yield an identical typed AST/IR, native compilation under both `linux-x64-opt-v3` and self-hosted `runellec3` MUST emit **100% bit-identical ELF64 `.o` object bytes**, and execution MUST produce identical return values, fault codes, and remaining fuel across all inputs and fuel budgets.

### 2.3 Formal EBNF Grammar (Frozen Pure & Mode B Profile)

Declarations within a pure unit MUST appear in the exact canonical section order below (enforced by `runelle/pure.js` lines 551–694):

```ebnf
EntryUnit     ::= EntryHeader [ "input" "Bytes" ] [ "strings" ]
                  ImportDecl* ConstDecl* DataDecl* ItemDecl*
                  "return" Expr ;

LibraryUnit   ::= LibHeader Ident [ "strings" ]
                  ImportDecl* ConstDecl* DataDecl* ItemDecl* ;

EntryHeader   ::= "program" | "system" ;
LibHeader     ::= "module"  | "domain" ;

ImportDecl    ::= ("import" | "access") Ident "." Ident ;

ConstDecl     ::= ("const" | "rune") Ident ":" ("Int" | "Bool") "=" ConstExpr ";" ;

DataDecl      ::= StructDecl | EnumDecl | CollectionDecl ;
StructDecl    ::= ("struct" | "form") Ident "(" FieldList ")" ;
FieldList     ::= Field ( "," Field )* ;                        (* non-empty, <= 16 *)
Field         ::= Ident ":" TypeName ;
EnumDecl      ::= ("enum" | "element") Ident "(" VariantList ")" ;
VariantList   ::= Variant ( "," Variant )* ;                    (* non-empty, <= 16 *)
Variant       ::= Ident [ ":" TypeName ] ;
CollectionDecl::= "collection" Ident "(" TypeName "," Capacity ")" ; (* 1..64 *)

ItemDecl      ::= TraitDecl | ImplDecl | FnDecl ;
TraitDecl     ::= "trait" Ident "{" ("fn" | "art") Ident
                  "(" "Self" "," "Self" ")" "->" "Bool" "}" ;
ImplDecl      ::= ("impl" | "grant") Ident "for" TypeName "=" Ident ";" ;

FnDecl        ::= [ "export" ] ("fn" | "art") Ident [ GenericParam ]
                  "(" [ ParamList ] ")" "->" TypeName
                  ContractClause*
                  "{" BodyGuard* "return" Expr "}" ;
ParamList     ::= Param ( "," Param )* ;                        (* 0..16 *)
Param         ::= Ident ":" TypeName ;
ContractClause::= ( ("requires" | "geis") Expr ) | ( "ensures" Expr ) ;
BodyGuard     ::= "geis" Expr ;                                 (* self-hosted runellec Mode B *)

TypeName      ::= "Int" | "Bool" | "Bytes" | "String" | Ident ;

Expr          ::= Primary ( "." Postfix )* ;
Postfix       ::= Ident                                         (* struct field projection *)
                | CollectionMethod "(" [ ArgList ] ")" ;
Primary       ::= [ "invoke" ] ( BuiltinOp | Ident [ "<" TypeName ">" ] ) "(" [ ArgList ] ")"
                | [ "generate" ] Ident [ "." Ident ] "(" [ ArgList ] ")"
                | "if" Expr "{" Expr "}" "else" "{" Expr "}"
                | "repeat" "(" Expr "," Expr "," Ident ")"
                | "match" "(" Expr ")" "{" MatchArm ( "," MatchArm )* "}"
                | "input" "(" ")"
                | "length" "(" Expr ")"
                | "byte" "(" Expr "," Expr ")"
                | "true" | "false" | IntLiteral | StringLiteral | Ident ;
BuiltinOp     ::= "add" | "sub" | "mul" | "div" | "lt" | "eq" | "not" ;
```

### 2.4 Mode A Bootstrap / Self-Host Statement Grammar Summary

Mode A (`runellec` Mode A and `#219` `stage3`) compiles `system` / `program` units without `input Bytes` or `module`/`domain`:

```ebnf
ModeAUnit     ::= ("system" | "program") [ "limit" UInt32 ]
                  ModeAForm* ModeAFn* [ "return" ModeAExpr ] ;
ModeAFn       ::= ("art" | "fn") Ident "(" [ ModeAParams ] ")" "->" "Int"
                  "{" ModeAStmt* "return" ModeAExpr "}" ;
ModeAStmt     ::= "if" ModeAExpr "{" ModeAStmt* "}" "else" "{" ModeAStmt* "}"
                | "while" ModeAExpr "{" ModeAStmt* "}"
                | "geis" ModeAExpr                              (* Mode A runellec: abort(2) if 0 *)
                | "bind" Ident "=" ModeAExpr                    (* #219 system immutable local *)
                | ModeAExpr ;
```

Built-in Mode A primitives: `add`, `sub`, `mul`, `eq`, `lt`, `band`, `shr`, `read()`, `write(b)`, `get(i)`, `put(i, v)`, `abort(code)`.

---

## 3. Type System & Checked Arithmetic Semantics

### 3.1 Scalar & View Types

| Type | Domain / Representation | Immutability & Boundary Rules |
| --- | --- | --- |
| `Int` | Signed 32-bit two's-complement integer `[-2147483648, 2147483647]` | Exact checked arithmetic; NO implicit conversion to/from `Bool`. |
| `Bool` | Logical boolean: canonical `0` (`false`) or `1` (`true`) | Produced by `true`, `false`, `lt`, `eq`, `not`; required by `if`, `not`, `geis`/`requires`/`ensures`. |
| `Bytes` | Immutable read-only snapshot view of `0..256` raw bytes (`Uint8Array` / 264-byte Version-1 frame) | Opt-in via entry header `input Bytes`. Entry-only: MUST NOT cross module boundaries (`ExportType`/`ModuleProfile`). Accessed ONLY via `input()`, `length(input())` (`0..256`), and `byte(input(), idx)` (unsigned `0..255` as `Int`). |
| `String` | Immutable unnormalized UTF-8 text (max `4,096` bytes/run) | Opt-in via `strings` header (Pure JS Core only; rejected with `UnsupportedStrings` in Mode B native). |

### 3.2 Flat Value `struct`/`form` & SROA Rules

- A `struct` (Standard) or `form` (Spell) declaration defines a **nominal**, non-empty (`>= 1` field, else `EmptyType`), non-recursive record whose fields are ordered strictly by declaration order.
- Two distinct `struct`/`form` declarations with identical field lists are distinct nominal types.
- **Mode B Extended & `runellec3` SROA (Scalar Replacement of Aggregates):**
  - Permitted when EVERY field of the `struct`/`form` has scalar type `Int` or `Bool` (nested structs, `enum`/`element`, `collection`, `Bytes`, and `String` fields fail closed with `UnsupportedData`/`UnsupportedCollection`).
  - Struct values are **pure flat values** with zero heap allocation and zero aliasing.
  - Struct parameters, returns, `if` branch merges, and `repeat` loop accumulators are flattened in declaration order into contiguous scalar IR slots/registers (see [`docs/ABI_V1.md`](ABI_V1.md) Section 6 for exact multi-output `sret` and Wasm multi-value rules).
  - The entry unit's root expression MUST still return a single scalar (`Int` or `Bool`, else `ScalarRoot`).
  - Unit-private structs with identical names in unrelated modules are isolated via disjoint-set component grouping (`struct-sroa.js`) and never collide.

### 3.3 Exact Checked Arithmetic Semantics

Every integer operation computes the exact mathematical result over $\mathbb{Z}$ and checks the result against $[-2^{31}, 2^{31}-1] = [-2147483648, 2147483647]$:

| Operation | Signature | Exact Semantics | Fault Conditions |
| --- | --- | --- | --- |
| `add(a, b)` | `(Int, Int) -> Int` | $a + b \in [-2^{31}, 2^{31}-1]$ | `Overflow` if $a + b < -2147483648$ or $a + b > 2147483647$ |
| `sub(a, b)` | `(Int, Int) -> Int` | $a - b \in [-2^{31}, 2^{31}-1]$ | `Overflow` if $a - b < -2147483648$ or $a - b > 2147483647$ |
| `mul(a, b)` | `(Int, Int) -> Int` | $a \times b \in [-2^{31}, 2^{31}-1]$ | `Overflow` if $a \times b < -2147483648$ or $a \times b > 2147483647$ (including `-2147483648 * -1`) |
| `div(a, b)` | `(Int, Int) -> Int` | $\mathrm{trunc}(a / b)$ (truncation toward zero) | 1. `Division` if $b = 0$; 2. `Overflow` if $a = -2147483648 \land b = -1$ |
| `rem(a, b)` *(stdlib)* | `(Int, Int) -> Int` | Defined via `sub(a, mul(div(a, b), b))` (`stdlib/scalar.remainder`, `stdlib/math.rem`) | 1. `Division` if $b = 0$; 2. `Overflow` if $a = -2147483648 \land b = -1$ (inherited from `div`) |
| `lt(a, b)` | `(Int, Int) -> Bool` | `1` if $a < b$ else `0` | None (besides fuel `Limit`) |
| `eq(a, b)` | `(Int, Int) -> Bool` | `1` if $a = b$ else `0` | None (besides fuel `Limit`) |
| `not(b)` | `(Bool) -> Bool` | `1 - b` | None (besides fuel `Limit`) |
| `length(input())` | `(Bytes) -> Int` | Byte length of snapshot (`0..256`) | None (besides fuel `Limit`) |
| `byte(input(), i)` | `(Bytes, Int) -> Int` | Unsigned byte value `data[i]` in `0..255` | `Bounds` if $i < 0$ or $i \ge \mathrm{length}$ |

> [!IMPORTANT]
> **Mandatory Hardware Division Guard:** On x86-64, unguarded `idiv` raises `#DE` (`SIGFPE`) on both `b == 0` and `INT_MIN / -1`. On AArch64, `sdiv` silently returns `0` for `x / 0` and `INT_MIN` for `INT_MIN / -1`. Conforming backends MUST emit explicit pre-guards checking `b == 0` FIRST (`Division`), then `a == -2147483648 && b == -1` SECOND (`Overflow`).

---

## 4. Deterministic Fault Model, Evaluation Order & Fuel Accounting

### 4.1 Canonical Fault Codes & Cross-Layer Mapping

| Canonical Code | Name | Mode B Native `int64_t` Result | Mode B Wasm `i64` Tag (`>> 16`) | `runelle-native.js` Exit | `modeb-entry.c` Exit | Mode A `runtime.c` Exit | Remaining Fuel on Fault |
| ---: | --- | --- | --- | ---: | ---: | ---: | --- |
| `0` | `Ok` | `[-2147483648, 2147483647]` (sign-extended `i32` / `0` or `1` for `Bool`) | Signed `i32` (`<= 2147483647`) | `0` | `0` | `0` *(or `main` return)* | Exact remaining fuel |
| `1` | `Overflow` | `0x80000000` (`2147483648`) | `2147483648` | `2` | `2` (`FAULT:Overflow`) | `3` | **Preserved** (fuel after faulting op charge) |
| `2` | `Division` | `0x80000001` (`2147483649`) | `2147483649` | `3` | `2` (`FAULT:Division`) | *(n/a in `#219`)* | **Preserved** (fuel after faulting op charge) |
| `3` | `Limit` | `0x80000002` (`2147483650`) | `2147483650` | `4` | `2` (`FAULT:Limit`) | `2` (`geis`), `5` (depth), `6` (`while` limit) | **`0`** on fuel exhaustion or initial `fuel > 10000`; **Preserved** on invalid `repeat` count (`< 0` or `> 10000`) and Mode B `geis` trap |
| `4` | `Bounds` | `0x80000003` (`2147483651`) | `2147483651` | `5` | `2` (`FAULT:Bounds`) | `2` (`get`/`put` OOB, `write > 255`) | **Preserved** (fuel after `byte` node & index evaluation) |

### 4.2 Evaluation Order (Normative)

1. **Strict Left-to-Right Eager Evaluation:** All binary operators (`add`, `sub`, `mul`, `div`, `lt`, `eq`), `byte(input(), idx)`, `struct`/`form` constructors, and function call arguments MUST evaluate their operands strictly left-to-right.
2. **Lazy Conditional Branching (`if`):** `if cond { yes } else { no }` evaluates `cond` first. If `cond == 1`, ONLY `yes` is evaluated; if `cond == 0`, ONLY `no` is evaluated. Fuel charges and faults in the untaken branch MUST NOT be observed.
3. **Bounded Iteration (`repeat`):** `repeat(count, seed, step_fn)` evaluates `count` first, then `seed` (strictly left-to-right), then validates `0 <= count <= 10000` (faulting `Limit` with **remaining fuel preserved** otherwise), then invokes `step_fn(acc, i)` sequentially for `i = 0, 1, ..., count - 1`. If `count == 0`, `step_fn` is never invoked and `seed` is returned directly.
4. **No Recursion in Pure / Mode B:** Functions may call only previously declared or imported functions in a strict acyclic DAG (validated statically: `0 <= callee < fnIndex` in Typed IR). Recursion is supported ONLY in Mode A (`runellec` / `#219`, guarded by `r14d = 512`).

### 4.3 Exact Pre-Order Fuel Accounting Rules

- **Default Budget:** `MAX_FUEL = 10000`. Native `runelle_bytes` accepts any `uint32_t fuel`; if `fuel > 10000u` (unsigned), entry MUST immediately return `{ result = 0x80000002 (Limit), remaining = 0 }`.
- **Pre-Order Charging (1 Visit per AST Node):** Matching `runelle/pure.js` `visit()` and `tools/profiler/profiler.js`:
  - Every AST node deducts `1` fuel unit **BEFORE** evaluating any child expression (`if (fuel <= 0) fault(Limit, remaining = 0); fuel--;`).
  - Leaf nodes (`const`, `param`, `input`): cost `1`.
  - Unary/projection nodes (`not`, `length`, `field`): cost `1` before evaluating child.
  - Binary/call/construct nodes (`add`, `sub`, `mul`, `div`, `lt`, `eq`, `byte`, `call`, `construct`): cost `1` before evaluating operands left-to-right.
  - `if`: cost `1` before evaluating `cond`, followed by visits in the taken branch only.
  - `repeat`: cost `1` before evaluating `count` then `seed`; zero extra synthetic per-iteration fee (each iteration charges the visits inside `step_fn`'s body).
  - Compile-time `const`/`rune` declarations: initializer evaluation consumes `0` runtime fuel; each runtime reference to the constant charges `1` fuel unit.
  - Spell prefixes `invoke` and `generate`: cost `0` additional fuel.
  - **SROA Struct Fuel Equivalence:** Accessing a whole struct parameter costs `1` visit total (`charge(1)` + `k` zero-cost scalar field loads); direct projection `s.f` on a struct parameter `s` costs `2` visits (`1` for `.f` + `1` for `s`).
- **Optimization Legality Contract:** Any optimizing backend (`linux-x64-opt-v3`, `runellec3`, `runellec-arm64`, `runellec-win64`, `compiler/opt`) performing fuel coalescing, hoisting, sinking, constant folding, CSE, inlining, or loop collapse MUST produce the **exact same `(result_or_fault, remaining_fuel)`** as unoptimized pre-order evaluation for every fuel budget `0..10000` (and `> 10000`).

### 4.4 `geis` Semantics Across Profiles

Runelle preserves `geis` with explicit, non-overlapping profile semantics:

1. **Pure JS Frontend & Formal Verifier (`runelle/pure.js`, `runelle/verify.js`, `cli.js verify`):**
   - Syntax: `art f(x:Int)->Int geis <bool_expr> [ensures <bool_expr>] { return ... }` (contract clause position after return type, before `{`).
   - Semantics: Maps to the exact same `requires` ghost precondition AST as classic `requires`, checked statically by `cli.js verify` / `cli.js replay`, and **erased** at runtime.
2. **Self-Hosted Native Mode A (`runellec` Mode A):**
   - Syntax: `geis <expr>` statement inside function body before `return`.
   - Semantics: Runtime guard; evaluates `<expr>`, and if `0` (false), immediately traps via `runelle_abort(2)` (process exit `2`).
3. **Self-Hosted Native Mode B (`runellec` Mode B, `runellec-arm64`, `runellec-win64`):**
   - Syntax: `geis <bool_expr>` guard inside function body before `return`.
   - Semantics: Runtime guard; evaluates `<bool_expr>` using normal pre-order fuel accounting. If true (`1`), execution continues to `return`. If false (`0`), traps immediately with `Limit` (`0x80000002`) **preserving remaining fuel** after predicate evaluation (matching `repeat` invalid-count `preserveFuel` semantics).

### 4.5 Fault Precedence Rules

When multiple fault conditions exist in one expression, the **first fault encountered in strict left-to-right pre-order execution** MUST win:

1. **Outer `fuel > 10000`** -> `Limit` (`remaining = 0`) before any AST node executes.
2. **Pre-order fuel exhaustion (`fuel < cost`)** -> `Limit` (`remaining = 0`) before evaluating children or performing arithmetic/bounds checks.
3. **Left operand before right operand:**
   - `add(byte(input(), 1), div(1, 0))` on 1-byte input -> **`Bounds`** (never `Division`).
   - `add(div(1, 0), byte(input(), 1))` on 1-byte input -> **`Division`** (never `Bounds`).
   - `add(mul(2147483647, 2), byte(input(), 1))` on 1-byte input -> **`Overflow`** (never `Bounds`).
4. **Division checks:** `div(x, 0)` -> **`Division`** before `INT_MIN / -1` -> **`Overflow`**.
5. **Untaken `if` branches:** Faults inside untaken branches are NEVER triggered (`if eq(length(input()), 0) { 77 } else { byte(input(), 0) }` on empty input returns `77`, never `Bounds`).
6. **`repeat` count validation:** `count` and `seed` evaluate completely (and may fault with `Limit`/`Overflow`/`Division`/`Bounds`) BEFORE `0 <= count <= 10000` is checked.

---

## 5. Profile Tiers & Stability Roadmap

| Tier | Profile Name | Source / Compiler | Limits & Capabilities | Output / ABI | Status |
| --- | --- | --- | --- | --- | --- |
| **Tier 0** | **Bootstrap `#219` Seed** | `bootstrap/compiler.runelle` (`stage3`) | `<= 65,536 B`, no comments, `<= 4` params, `Int` + `form`/`bind` in `system`, `while`, recursion (`r14d=512`), `1,048,576` cells | Raw x86-64 / ELF64 `.runelle` `_blobcode` | **Frozen & Hardware-Verified** (`stage2 === stage3`) |
| **Tier 1** | **Mode A Self-Host** | `bootstrap/linux/x64/runellec.runelle` (`runellec3` Mode A) | `<= 131,072 B`, `//` comments, arbitrary idents, `<= 8` params, forward/mutual calls, checked `Int32` (exit `3`), `geis` (exit `2`) | Direct zero-reloc ELF64 `.runelle` `_blobcode` (zero GNU `as`) | **Frozen & Hardware-Verified** (`rc2.o === rc3.o`) |
| **Tier 2a** | **Mode B Default** | `compiler/experimental/module-bytes` (`LIMITS`) | `<= 36` fns, depth `16`, branch `16`, `256` instrs, `128` slots, `8` params, `1` entry-only `repeat`, `65,536 B` `.text`/`.wasm`, scalar + `Bytes` + `const`/`rune`, 7/9 stdlibs | `runelle_bytes` C ABI (Linux x64, Win64, ARM64 Mach-O/ELF64) & Wasm `observe` | **Frozen & Verified** |
| **Tier 2b** | **Mode B Extended + SROA** | `module-bytes` (`EXTENDED_LIMITS`, `opt-v3`/`opt-v4`) & `runellec3` Mode B | `<= 128` fns, depth `32`, branch `32`, `512` instrs, `256` slots, `16` params, `64` repeats (entry & libs), flat `struct`/`form` SROA, `262,144 B` `.text`/`.wasm`, **9/9 `stdlib/*.runelle`** | Same frozen `runelle_bytes` C ABI & Wasm multi-value | **Frozen & Verified** |
| **Tier 3a** | **AVX2 SIMD Kernel Profile** | `compiler/experimental/simd-x64` & `runellec-simd.runelle` | 4 checked leaf AVX2 kernels (`checked_add_i32_avx2`, `checked_sum_i32_avx2`, `checked_dot_i32_avx2`, `bytes_scan_json_avx2`), `vzeroupper`, sequential overflow/fuel parity | Direct zero-reloc ELF64 `.o` (`2,114 B`, 4 global `STT_FUNC` symbols) | **Frozen & Hardware-Verified** (Linux x64 AVX2) |
| **Tier 3b** | **CUDA Checked Kernel Profile** | `compiler/cuda-add/` (untouched), `compiler/cuda-kit/` | 7 checked `i32`/`f32` kernels (`add_i32`, `add_i32_vec4`, `row_sum_i32`, `dot_f32_batch`, `matmul_i32`, `matmul_i32_tiled`, `matmul_f32`), non-fused binary32, `LaneI32`/`LaneF32` 16 B structs | CUDA C++17 `.cu` + host oracle parity + `gpuVerified` attestation | **Host-Oracle Verified** (`gpuVerified: false` until GPU run) |
| **Tier 4** | **Pure JS Core & Verifier** | `runelle/pure.js`, `runelle/check.js`, `runelle/verify.js` | Full pure surface (`String`, `enum`/`element` + `match`, `collection`, bounded generics/traits, `requires`/`geis` + `ensures` formal prover, host-job linear ownership) | JS interpreter / detached `runResult` / provenance ledgers | **Frozen & Verified** |
| **Roadmap** | **Stage-4 Systems Profile** *(post-1.0 additive)* | Planned `runellec4` / `stdlib/stage4/` + DWARF v4 `--debug` + LSP 3.17 | `>= 1 MiB` source, `>= 4 MiB` `.text`, generation-checked managed heap, `while`/`break`/`continue`, `extern fn`/`art` C FFI, dynamic `Vec`/`String`/`HashMap`, POSIX file/TCP/WAV/PPM | Native SysV C FFI + optional `.debug_*` DWARF v4 sections | **Additive Roadmap** (non-breaking to v1.0) |

---

## 6. Versioning & Stability Policy (`v1.x` vs `v2.0`)

### 6.1 Patch Releases (`v1.0.x`)
- Permitted: bug fixes, codegen/optimizer improvements (e.g., `opt-v3`/`opt-v4`, `runellec` code-size/speed improvements), documentation clarifications, and additional conformance tests.
- Prohibited: any change to accepted v1.0 source grammar, Standard <-> Spell dialect bijection, checked arithmetic semantics, pre-order fuel counts, fault codes (`0..4` / `0x80000000..0x80000003`), Version-1 264-byte frame layout, or non-debug zero-relocation object layouts.

### 6.2 Minor Releases (`v1.x`, `x >= 1`)
- Permitted: strictly **additive, opt-in** capabilities that do not break existing v1.0 programs or binaries, such as:
  - Opt-in DWARF v4 debug sections (`--debug` / `-g`), while keeping non-debug `.o` emission 100% bit-identical with `0` relocations.
  - Opt-in Stage-4 systems profile (`runellec4`, `extern fn`/`art`, managed heap, `stdlib/stage4/`).
  - New target emitters (e.g., additional ISAs) conforming to the frozen `runelle_bytes` C ABI.
  - Editor/LSP 3.17 tooling and cross-OS CI hardware qualification.
- Prohibited: breaking changes to `runelle_bytes` C ABI, Version-1 264-byte frame layout, fault code values, existing `stdlib/*.runelle` semantics, or removal/deprecation of Spell dialect keywords (`system`, `domain`, `art`, `form`, `element`, `rune`, `bind`, `grant`, `access`, `geis`, `invoke`, `generate`).

### 6.3 Major Release (`v2.0`)
- Reserved exclusively for breaking changes that cannot be expressed as opt-in v1.x profiles (e.g., Version-2 `Bytes` snapshot frame header changes, native 64-bit `Int` source types, altered fault ABI discriminants, or incompatible grammar revisions). Any `v2.0` binary ABI MUST increment the snapshot frame `version` field (`offset 0`) from `1` to `2` and publish a new machine-readable manifest schema (`runelle.abi-manifest/v2`).
