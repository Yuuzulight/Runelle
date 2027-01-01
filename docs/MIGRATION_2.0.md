# Migrating from Runelle 1.x to Runelle 2.0 (Stage-6c/d)

This guide covers upgrading Runelle `1.x` (Stage-4/5) codebases, manifests, runtime bindings, and Standard/Spell sources to **Runelle 2.0** (Stage-6c/d).

> **Additive Compatibility:** Runelle 2.0's Stage-6 toolchain (`rc6_3`, `runtime-stage6-vheap.c`, `stdlib/stage6/`, `tools/stage6/`) lives strictly alongside the frozen Stage-4/5 `1.2`/`1.3` contracts so existing projects can migrate incrementally without breaking builds.

---

## 1. What Changed Between 1.x and 2.0

| Area | Runelle 1.x (Stage-4 / Stage-5) | Runelle 2.0 (Stage-6c / Stage-6d) |
| --- | --- | --- |
| **Scalar & Vector Types** | Single `Int` (`i32`) core; `i64`/`f64` via handle slots | Native 64-bit typed core (`i32`, `i64`, `u64`, `f32`, `f64`, `Bool`, `Handle`, `str`/`String`), 128-bit SIMD (`v2f64`, `v4f32`) |
| **Aggregates & Sum Types** | Manual 32-bit handle layouts (`r4_get32`/`r4_set32`) | Unboxed SROA `struct`/`form` (1–2 fields in regs, 3–8 fields via hidden `sret` ABI), `enum`/`element` + exhaustive `match` + postfix `?` |
| **Memory Model** | 31-bit handle (`131,071` max handles, `128 MiB` cap) | 64-bit generational handle (`67,108,864` demand-paged slots, 64-shard MT vheap, zero `128 MiB` cap), scope `tether`/`anchor` + inline `ptr_*`, scratch regions, escape-to-region optimization |
| **Effects & DI** | Manual callback threading | Zero-alloc lexical `service`/`provide` (Spell `foundation`/`channel`) with LIFO unwinding across early `return` and `?` |
| **Generics, Traits & Closures** | Stage-4 front-end lowering | Native Stage-6c monomorphized generics (`struct<T>`, `fn<T: Trait>`), zero-vtable `trait`/`impl`/`grant`, function pointers `fn(...) -> R` & closures `Fn(...) -> R` |
| **Compilation Model** | Single whole-program concatenated translation unit | True separate compilation: relocatable `.o`/`.obj` + content-hashed `RMI1` interfaces (`.rmi`) via `--lib --emit-rmi` / `--import-rmi` |
| **Compiler & Runtime** | `rc4opt_3` / `rc5opt_3` + `runtime-stage4*.c` | Pure self-hosted `rc6_3` (`< 384 KiB`, `rc6_2.o === rc6_3.o`) + single C11 `runtime-stage6-vheap.c` (`NEEDED: [libc.so.6]` only on Linux, `GNU_STACK RW`) |
| **Cross-OS Backends** | Separate compiler binaries (`rc4-win64`, `rc4-arm64`) | Unified `--target x64-elf \| win64-coff \| arm64-elf \| arm64-macho` (bit-identical AArch64 `.text` across ELF & Mach-O) + zero-linker `--emit-exe` |

---

## 2. Syntax & Type-System Upgrades

### 2.1 Explicit Native Integer & Float Types

Replace Stage-4 untyped `Int` (`i32`) with explicit native widths (`i64` for signed counts/indices, `u64` for byte lengths/bitmasks/hashes, `f64`/`f32` for unboxed IEEE-754 math):

```runelle
// Runelle 1.x
fn add_scaled(a: Int, b: Int) -> Int {
  return a + b * 2
}

// Runelle 2.0 (Stage-6c)
export fn add_scaled(a: i64, b: i64) -> i64 {
  return a + b * 2i64
}
```

- Checked signed integers (`i32`, `i64`) deterministically trap with `exit 3` on overflow, division by zero, or `INT_MIN / -1` (refinement elides proven-safe checks automatically).
- Unsigned `u64` wraps modularly (`+`, `-`, `*`, `&`, `|`, `^`, `shl`, `shr`), trapping `exit 3` only on division by zero.
- Use explicit casts `i32(x)`, `i64(x)`, `u64(x)`, `f32(x)`, `f64(x)`, `Handle(x)`, `f64_from_f32(x)`, `f32_from_f64(x)`, `i64_from_f64(x)`.

### 2.2 Loops, Indexing & Explicit Returns

Stage-6c compiles directly from flat block-parameter SSA IR with minimal surface syntax:

- Use `while` or [integer ranges](STAGE6_RANGES.md) such as `for i in 0..n` and `for i in 0..=last`.
- Mutable integer locals and fields support `+=`, `-=`, `*=`, `/=` and `%=` with an exact-type right operand.
- Use `h[i]` and `h[i] = value` for checked byte access on a `Handle`. Keep `r6_get*`/`r6_set*` for wider elements and `tether` for scoped pointer access.
- Private structs can contain previously declared structs, up to four levels and eight scalar leaves in total. Keep exported, imported and SIMD layouts flat. See [nested records and byte indexing](#nested-records-and-byte-indexing).
- Always write an explicit `return` statement in every function.
- Use [scoped cleanup and interpolation](STAGE6_SCOPES.md) for owned buffers and scalar reports.
- For runtime method selection see [bound trait methods and closure limits](STAGE6_BOUND_METHODS.md).

### 2.3 Enums, Exhaustive `match`, and Postfix `?`

Replace manual integer error codes and tag fields with `enum` (Spell `element`):

```runelle
export enum ParseResult {
  Ok(i64),       // Variant 0 is unwrapped by postfix '?'
  Err(i64),      // Non-zero variants trigger LIFO unwind & early return
}

export fn parse_and_double(x: i64) -> ParseResult {
  let v: i64 = check_positive(x)?
  return ParseResult::Ok(v * 2i64)
}
```

- `match` expressions are verified for compile-time exhaustiveness across all enum variants.
- Postfix `?` automatically unwinds all enclosing `tether`/`anchor` pins and `provide`/`channel` lexical service bindings in reverse (LIFO) order before returning the error variant.

### 2.4 Zero-Copy Scope Tethering (`tether`/`anchor`) & Strings

- String literals `"hello"` materialize as generational `Handle` (`str` / `String` alias `Handle`). Free owned string handles with `r6_free(s)` to keep `r6_vheap_live_handles() == 0`.
- Pin any `Handle` once outside hot loops with `tether h as p, n { ... }` (Spell: `anchor h as p, n { ... }`) and access elements inline via bounds-checked `ptr_get8`, `ptr_set8`, `ptr_get64`, `ptr_set64`, `ptr_getf64`, `ptr_setf64`. Freeing or reallocating a tethered handle deterministically traps with `exit 2`.

---

## 3. Runtime API Mapping (Stage-4 -> Stage-6c/d)

| Stage-4 Runtime (`runtime-stage4*.c`) | Stage-6 Runtime (`runtime-stage6-vheap.c`) | Notes |
| --- | --- | --- |
| `r4_alloc(n)` | `r6_alloc(n: u64) -> Handle` | 64-bit generational handle, demand-paged, no `128 MiB` cap |
| `r4_realloc(h, n)` | `r6_realloc(h: Handle, n: u64) -> Handle` | Traps `exit 2` if `h` is tethered |
| `r4_free(h)` | `r6_free(h: Handle) -> i64` | Increments 24-bit generation; UAF/double-free traps `exit 2` |
| `r4_len(h)` | `r6_len(h: Handle) -> u64` | Exact 64-bit byte length |
| `r4_get8` / `r4_set8` | `r6_get8` / `r6_set8` or `tether` + `ptr_get8` / `ptr_set8` | Prefer `tether`/`ptr_*` in loops (inline bounds check + refinement elision) |
| `r4_get32` / `r4_set32` | `r6_get32` / `r6_set32`, `r6_get64` / `r6_set64`, `r6_getf32`/`setf32`, `r6_getf64`/`setf64` | Native 64-bit & IEEE-754 element accessors |
| `r4_copy` | `r6_copy(dst, dst_off, src, src_off, n) -> i64` | Overlap-safe `memmove` with bounds traps (`exit 2`) |
| `r4_print_h(s)` | `r6_print_str(s: str) -> i64` (`r6_eprint_str` for stderr) | Plus `r6_print_i64`, `r6_print_u64`, `r6_write_handle`, `r6_write_byte` |
| `r4_str_eq` / concat | `r6_str_eq(a, b) -> i64`, `r6_str_concat(a, b) -> String` | Built into core runtime |
| `r4_file_read` / `r4_file_write` | `r6_file_read(path) -> Handle`, `r6_file_write(path, data) -> i64` | Plus `r6_file_exists`, `r6_mkdir`, `r6_file_mtime_ns` |
| `r4_argc` / `r4_argv` / `r4_env` | `r6_argc() -> i64`, `r6_argv(i) -> Handle`, `r6_env(name) -> Handle` | Returns `Handle(0u64)` if env var unset |
| `r4_clock_ms()` | `r6_clock_ns() -> u64` | Monotonic nanosecond clock (`ns / 1000000u64` for ms) |
| `r4_get` / `r4_put` (`g_cells`) | `r6_root_set` / `r6_root_get` / `r6_sget` / `r6_sput` (or explicit `Handle`) | Zero fixed global arrays! |
| `r4_live_handles()` | `r6_vheap_live_handles() -> u64`, `r6_vheap_alloc_count() -> u64` | Assert `== 0u64` in tests to prove zero leaks |
| *(new in Stage-6c/d)* | `r6_region_enter` / `r6_region_alloc_u64` / `r6_region_exit` | Thread-local 1 MiB bump-pointer scratch regions |
| *(new in Stage-6d MT)* | `r6_thread_spawn` / `r6_thread_join` / `r6_atomic_*` / `r6_mutex_*` / `r6_chan_*` | 64-shard MT vheap, thread-local regions & services, zero `libpthread` NEEDED on Linux |

---

## 4. Migrate source with `runelle2-migrate`

The native Stage-6 installer includes this tool. To build just the migrator
on Linux with a C++17 compiler, run the following from the checkout root.
Neither the build nor the migration requires Node.

```sh
c++ -std=c++17 -O2 tools/stage6/native/migrate.cpp -o runelle2-migrate
./runelle2-migrate --dry-run src/
./runelle2-migrate --check --json src/
./runelle2-migrate --write src/
./runelle2-migrate --check src/
```

The default is a read-only preview. `--check` exits 1 when edits are needed,
0 when none are needed and 2 on usage or file errors. The `--to-stage6` flag
is optional. The JavaScript reference `node tools/stage6/migrate-v2.js`
uses the same flags, including the required `--write` or `-w` for edits.

The migrator rewrites bare `Int` tokens to `i64`, changes `aspect` declarations
to `element`, removes the assignment prefix in `set x = expr`, and maps
known `r4_*` bindings to Stage-6 names. It preserves field projections,
comments, pragmas, quoted literals and original line endings. Review changes
before applying them. This is a token rewrite and does not type-check
signatures, convert packed layouts or validate new host bindings.

Review notes cover state roots, clock units, printing, process arguments
and unresolved runtime symbols. Unresolved symbols stay in the source and
can still produce notes after `--check` succeeds. `--no-review-comments`
suppresses insertion but keeps all reported notes. The native tool avoids
duplicating adjacent review comments and skips insertion inside multiline
comments or continued literals. JSON uses one-based UTF-16 columns.

Use a trusted, idle source directory. Directory traversal visits
`.runelle` files in deterministic path order, skips symlinks and ignores
`.git`, `.runelle`, `.runelle-cache`, `node_modules` and `target`. Explicit
file arguments can have any extension. The native tool rejects invalid UTF-8
and explicit symlink paths. POSIX writes require owned, single-link regular
files without special mode bits. On Linux and macOS the tool also refuses
files with extended attributes. It preserves permission bits and checks the
source again before an atomic rename per file. There is still a race between
that check and rename. A later failure does not roll back earlier files.
The full C++ migrator refuses Windows writes. See the core below for a restricted Windows option.

### Preview and migrate one file with the Stage-6 core

The optional `runelle2-migrate-core` is built from
`tools/stage6/runelle2-migrate-core.runelle` and requires the Stage-6 stream
ABI (`r6_file_open`, `r6_stream_read`, `r6_file_close`). It reads one trusted,
stable UTF-8 file up to 16 MiB. Preview and check follow normal host path
and symlink rules. Preview prints the transformed bytes without inserting review
comments. Review hints on stderr use `REVIEW [symbol] line:column message`.
Locations refer to the original input, with one-based lines and one-based
UTF-16 columns. A successful `--check` can still report calls that require
manual migration. Direct output to a **different file**
because a shell redirect to the input would truncate it before migration.

```sh
runelle2-migrate-core legacy.runelle > preview.runelle
runelle2-migrate-core --check preview.runelle

# After reviewing the preview and backing up the source
runelle2-migrate-core --write legacy.runelle
runelle2-migrate-core --check legacy.runelle
```

`--write` (alias `-w`) saves exactly the preview bytes, equivalent to the
full tool with `--no-review-comments`. Neither write nor check prints source.
Review hints stay on stderr. Status 1 under `--check` means edits remain.
Usage, input and replacement errors return 2. Use the full migrator for
directory traversal, inline review comments, JSON and diffs.

The core links a tool-only adapter (`tools/stage6/native/migrate-replace.c`)
for guarded replacement on Linux, macOS and Windows.
Use a trusted directory with no other writers. Write mode requires an
owned, single-link regular file. On POSIX the file must have no special mode bits, extended ACLs
or extended attributes. Paths must be shorter than 4096 bytes and contain
no symlinks or `..` components. The adapter checks identity, metadata and
original bytes again before renaming the temporary file. It preserves
ordinary permissions and leaves unchanged files in place. Migrated output
over 16 MiB is refused. The rename is atomic, but the final check and
rename can race and there is no crash-durability guarantee.

On Windows the core write mode is restricted to local fixed NTFS volumes,
ASCII arguments and ordinary Win32 paths shorter than MAX_PATH with room
for a temporary sibling. Reparse points, hard links, named streams,
read-only files and nonstandard attributes are refused. Owner, group
and discretionary ACL must match those of a new sibling before writing
any payload. The adapter verifies these permissions and attribute bits
again before replacement. Use ordinary files without extended metadata,
custom audit policies or concurrent access. Audit ACLs and arbitrary
NTFS extended attributes are outside this profile. The separate C++
migrator still supports preview and check only on Windows.

---

## 5. True Separate Compilation (`.rmi`), Native CLI & Incremental DAG

Instead of concatenating all stdlib and app files into one giant source buffer, Runelle 2.0 compiles each module once into an object file (`.o`/`.obj`) and a compact content-hashed `RMI1` interface (`.rmi`):

```bash
# 1. Compile reusable modules once (emits .o + RMI1 .rmi)
rc6_3 stdlib/stage6/grimoire.runelle --lib --emit-rmi build/grimoire.rmi -o build/grimoire.o
rc6_3 src/engine.runelle --lib --import-rmi build/grimoire.rmi --emit-rmi build/engine.rmi -o build/engine.o

# 2. Compile executable importing ONLY .rmi headers (zero reparsing of library source!)
rc6_3 src/main.runelle --import-rmi build/grimoire.rmi --import-rmi build/engine.rmi -o build/main.o

# 3. Link with runtime-stage6-vheap.o only
cc -no-pie build/main.o build/engine.o build/grimoire.o runtime-stage6-vheap.o -Wl,-z,noexecstack -o build/app
```

### Incremental DAG Builds & Native CLI

- **Native CLI (`tools/stage6/runelle2-cli.runelle`):** `runelle2 build`, `runelle2 run`, `runelle2 check`, `runelle2 rmi-hash <file.rmi>`.
- **[Native incremental builder](../tools/stage6/native/GRAPH.md) (`runelle2 build-graph`, JS reference in `tools/stage6/build-graph.js`):** Caches `(source_sha256, dep_rmi_hashes, emitted_rmi_hash)`. Body-only edits that leave `RMI1 HASH` unchanged recompile **only** the edited `.o` and skip all downstream compilations before relinking.
- **4-OS Cross-Compilation:** Pass `--target x64-elf`, `--target win64-coff`, `--target arm64-elf`, or `--target arm64-macho` to any `rc6_3` invocation (AArch64 ELF and Mach-O emit 100% bit-identical `.text` machine code).

---

## 6. Standard <-> Spell Dual Syntax (1:1 Bit-Identical Parity)

In Runelle 2.0 Stage-6c, Standard and Spell keywords lex to identical token IDs before parsing, guaranteeing **byte-for-byte identical `.o` and `.rmi` outputs**:

| Standard Keyword | Spell Keyword | Role |
| --- | --- | --- |
| `program` | `spell` / `system` | Executable program unit |
| `module` | `domain` | Module namespace declaration |
| `import` | `access` | Module import |
| `export` / `pub` | `grant` / `manifest` | Exported symbol (`STB_GLOBAL` + `.rmi` entry) |
| `const` | `rune` | Module-local typed constant |
| `fn` | `art` | Function declaration |
| `struct` | `form` | Unboxed SROA / `sret` aggregate type |
| `enum` | `element` | Tagged union with exhaustive `match` & `?` |
| `let` | `bind` | Local immutable or `mut` binding |
| `geis` | `ward` | Deterministic runtime safety guard (`exit 2` on breach) |
| `service` | `foundation` | Lexical handler interface contract |
| `provide` | `channel` | Scoped lexical handler binding (LIFO unwind on `return`/`?`) |
| `tether h as p, n` | `anchor h as p, n` | Scoped zero-copy pointer pinning (LIFO unwind on `return`/`?`) |
| `impl Trait for Type` | `grant Trait for Type` | Zero-vtable static-dispatch trait implementation |

### Side-by-Side Example (`stdlib/stage6/grimoire.runelle`)

**Spell Notation:**

```runelle
spell
access s6_grimoire

art run_ritual(pool: Handle, circle: Handle, payload: Handle) -> Omen {
  channel ManaBudget {
    spend: grimoire_budget_abundant_spend,
    remaining: grimoire_budget_abundant_rem
  } {
    channel AuditCircle { trace: grimoire_audit_mix } {
      bind digest: i64 = grimoire_invoke_ritual(pool, circle, payload, 1i64, 25i64)?
      ward digest >= 0i64
      return Omen::Blessing(digest)
    }
  }
  return Omen::Curse(403i64)
}
```

**Standard Notation (compiles to bit-identical `.o` and `.rmi`):**

```runelle
program
import s6_grimoire

fn run_ritual(pool: Handle, circle: Handle, payload: Handle) -> Omen {
  provide ManaBudget {
    spend: grimoire_budget_abundant_spend,
    remaining: grimoire_budget_abundant_rem
  } {
    provide AuditCircle { trace: grimoire_audit_mix } {
      let digest: i64 = grimoire_invoke_ritual(pool, circle, payload, 1i64, 25i64)?
      geis digest >= 0i64
      return Omen::Blessing(digest)
    }
  }
  return Omen::Curse(403i64)
}
```

---

## 7. Verification Checklist for Migrated Modules

Before completing a Runelle 2.0 port, verify every item below:

1. **Zero legacy Stage-4 symbols:** `nm <binary>` contains zero `r4_*` references and zero `g_cells` globals.
2. **Zero vheap leaks:** Assert `r6_vheap_live_handles() == 0u64` at the end of every test binary (remembering to `r6_free` every runtime string literal handle).
3. **Clean binary hygiene (Linux):** `readelf -d <binary>` lists `NEEDED: [libc.so.6]` only and `readelf -lW <binary>` reports `GNU_STACK RW`.
4. **Separate `.rmi` compilation:** Downstream tests import only `--import-rmi <mod.rmi>` without concatenating library sources.
5. **Cross-OS target parity:** Compile every library module with `--target win64-coff`, `--target arm64-elf`, and `--target arm64-macho`, verifying bit-identical AArch64 `.text` between `arm64-elf` and `arm64-macho`.


### Nested records and byte indexing

[The working example](../examples/stage6/ergonomics/records_and_bytes.runelle) uses a nested span and byte buffer. Compile it with the rebuilt Stage 6 compiler and link the matching vheap runtime.

* A private `struct` or `form` may contain already declared records. Count the outermost record as level one. Use four levels at most and one to eight leaves from `i32`, `i64`, `u64`, `f32`, `f64`, `Bool`, and `Handle`. Construct each named field exactly once. Expressions evaluate in written order, then the compiler places scalar lanes in declaration order. There are 128 constructor scratch frames.
* Direct private functions accept and return these records by value. Nested projections such as `item.bytes.start` copy values. For a mutable root, replace a child with a value of its exact declared type, as in `packet.item.bytes = span`, or update a scalar with `packet.item.bytes.start += 1i64`. The compiler resolves each field against its declaring type, checks the resulting lane range against the root, and evaluates the right side once before writing. Compound updates require matching integer types and follow the existing signed overflow and unsigned wrap rules. The existing register and hidden-return conventions count scalar leaves. Keep nested types out of foreign, module, trait, generic, closure and service signatures.
* Copying an ordinary `Handle` aliases its buffer without copying or freeing storage. [Scoped buffer records](STAGE6_SCOPES.md#scoped-buffer-records) prohibit that copy. Byte reads return an `i64` in 0–255. A store targets a local handle and writes the low eight bits, just like `r6_set8`. The handle binding can be immutable. Index and stored value accept `i32`, `i64` or `u64`. Receiver, index and value evaluate once in order before the checked access. Negative, past-end and stale accesses trap with exit 2. Existing arithmetic rules still apply when computing the index.
* Run `node tests/stage6-records.js <compiler> <runtime.o>` on Linux x64 for native examples, trap checks and compile-time rejections.
