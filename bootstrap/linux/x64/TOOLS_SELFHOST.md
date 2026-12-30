# Self-Hosted Native Runelle Developer Tools (`fmt`, `check`, `build`)

Runelle's core everyday developer toolchain (`fmt`, `check`, and `build`) runs natively on Linux x86-64 with **zero Node.js, zero Rust, and zero GNU `as`** (verified strictly under `PATH=/usr/bin:/bin` and with poison `node`/`rustc`/`as` shims). Both developer tools are written 100% in `#219`-compatible Runelle (`<= 65,536` bytes, `<= 5`-letter lowercase identifiers, zero `//` comments in their own source) so they compile cleanly with **both** `stage3` (`#219`) and the self-hosted `runellec3` compiler directly into zero-relocation ELF64 `.o` objects and `libc.so.6`-only `GNU_STACK RW` standalone executables.

## Artifacts & Measured Sizes (Linux `x86_64`)

| Artifact | Size (bytes) | SHA-256 | Notes |
| --- | ---: | --- | --- |
| `bootstrap/linux/x64/runelle-fmt.runelle` | `7,873` | `c45bce5040ab0528291599e0cd5fa721840013a1481ac3da1312c4a28e71be1e` | `#219`-compatible canonical formatter source (`<= 65,536 B`) |
| `bootstrap/linux/x64/runelle-check.runelle` | `26,071` | `ce265c53ae933b6ce90b96885cf1bb468921749b2dac8209916716165f56f156` | `#219`-compatible static checker source (`<= 65,536 B`) |
| `runelle-fmt.o` (from `runellec3`, zero GNU `as`) | `16,299` | `13ad3482241acbb6be9ed1a81faf58ddfb8f6676baa65f24de18674d0cca2d81` | Zero `R_X86_64_` relocations, deterministic |
| `runelle-check.o` (from `runellec3`, zero GNU `as`) | `46,985` | `33156086d3b8f555e1dd83a1737a4f4c4b786d0d71f6247e911716c9a5dd8e72` | Zero `R_X86_64_` relocations, deterministic |
| `runelle-fmt` (linked standalone executable) | `33,120` | *(host-linked)* | `NEEDED: [libc.so.6]` only, `GNU_STACK RW` |
| `runelle-check` (linked standalone executable) | `61,792` | *(host-linked)* | `NEEDED: [libc.so.6]` only, `GNU_STACK RW` |
| `runelle-fmt` raw blob (from `stage3` `#219`) | `15,513` | `48f1fb8f2625fb2b8a0bca2dd2ae69173c8ce446fa8e3ec89ab783e8a18836a7` | Identical runtime behavior to `runellec3` build |
| `runelle-check` raw blob (from `stage3` `#219`) | `46,427` | `536eb872804f5415f2e8142adb6737acbb405c7cf2926ebff9d6186a3e9a156f` | Identical runtime behavior to `runellec3` build |

## Tool 1: `bootstrap/linux/x64/runelle-fmt.runelle`

Canonical, strictly idempotent (`fmt(fmt(x)) === fmt(x)`) Runelle source formatter reading from `stdin` (up to `131,072` bytes) and writing formatted source to `stdout`:

- **Line & blank-line canonicalization**: normalizes `\r\n` and `\r` to `\n`, strips leading/trailing blank lines, collapses consecutive blank lines to at most one, and emits a single trailing `\n` on non-empty files.
- **Comments & strings**: preserves `//` full-line and inline comments (trimming trailing horizontal whitespace) and `"..."` string literals (escapes, `\u{...}`, `${ident}` interpolations, and UTF-8) verbatim without perturbing delimiter depth.
- **Brace & delimiter indentation**: 2-space indentation derived purely from `{}` and `()`/`[]` nesting depth (plus `+1` indent for top-level `requires`/`ensures` contract clauses), clamped non-negative.
- **Canonical spacing**: single spaces around `->` and `=`, single space after `,` and `:`, `{ ... }` inline brace spacing (`{}` kept compact), no space before `,`/`:`/`;`/`.`/`)`/`]`/`?`/`<`/`>`, unary negative literals (`-1`, `-2147483648`) kept intact, and never fuses `-` + `>` or `/` + `/`.
- **Full dialect preservation**: preserves all spell-like syntax (`system`, `domain`, `art`, `form`, `element`, `rune`, `bind`, `grant`, `geis`, `generate`) and standard syntax (`program`, `module`, `fn`, `struct`, `enum`, `const`, `let`, `impl`, `trait`, `collection`, `match`, `requires`, `ensures`, `job`).
- **Compilability preservation**: formatted `runellec.runelle` (`79,163 B`, idempotent and accepted by `runelle-check`), `runelle-fmt.runelle`, `runelle-check.runelle`, `runellec-arm64.runelle`, `runellec-win64.runelle`, `runellec-simd.runelle`, all 9/9 `stdlib/*.runelle` modules, and spell-syntax `geis` programs all compile to **bit-identical** ELF64 objects under `runellec3`.

### `runelle-fmt.runelle` Cell Layout (`runtime.c`)

| Cell Range | Purpose |
| --- | --- |
| `0..39` | Scalar state (`n`, `pos`, `bdep`, `pdep`, `hout`, `pbl`, `ntok`, line bounds, scratch) |
| `4096..135167` | Source input buffer (`131,072` bytes) |
| `140000..336607` | Current-line token table (`65,536` tokens × stride `3`: `kind`, `off`, `len`) |

## Tool 2: `bootstrap/linux/x64/runelle-check.runelle`

Fast standalone static checker reading from `stdin` (up to `131,072` bytes), printing `OK\n` and exiting `0` on valid files, or printing `ERR <category> line <N>\n` and exiting `2` on invalid files:

1. **Size & ASCII/UTF-8 cleanliness (`size`, `utf8`)**: rejects empty or `> 131,072` B inputs, NUL, DEL, raw C0 controls, non-ASCII bytes in code tokens, and invalid RFC 3629 UTF-8 (overlong encodings, UTF-16 surrogates, `> U+10FFFF`, bare continuations, truncated tails) anywhere including inside `//` comments and `"..."` strings.
2. **Lexer & string validation (`token`)**: validates Runelle identifiers, punctuation, `->`, string escapes (`\n`, `\t`, `\r`, `\"`, `\\`, `\$`, `\u{1..6 hex}`), `${ident}` interpolations, and rejects illegal characters, lone `-`/`/`, unclosed strings, and malformed numeric suffixes (`123abc`).
3. **Numeric literal bounds (`number`)**: enforces exact signed 32-bit `Int` bounds `-2147483648..2147483647` without overflowing.
4. **Balanced delimiters (`balance`)**: explicit `4,096`-deep delimiter stack enforcing exact pairing of `()`, `{}`, `[]`, and `<>`.
5. **Unit header validation (`header`)**: requires `program`, `system`, `module <name>`, or `domain <name>` with valid modifiers (`input Bytes` entry-only, optional `budget`, optional `strings`).
6. **Function signatures (`sig`)**: validates `[export] (fn|art)` name, optional generic `<T[: Trait]>`, typed parameter list `(name: Type, ...)`, `-> ReturnType`, optional contract/`geis` clauses, `{ ... }` body, and presence of a `return` expression.
7. **Contract & `geis` clauses (`geis`, `syntax`)**: validates `geis <expr>` in function pre-body, function body, and entry top-level positions; rejects empty `geis`, module top-level `geis`, `authority`, and `requires` inside themed `system`/`domain` units.

### `runelle-check.runelle` Cell Layout (`runtime.c`)

| Cell Range | Purpose |
| --- | --- |
| `0..59` | Lexer/parser scalars (`n`, `pos`, `tk`, `val`, `kw`, `line`, `dsp`, `islib`, `theme`, `rdep`, scratch) |
| `4096..135167` | Source input buffer (`131,072` bytes) |
| `140000..144095` | Delimiter balance stack (`4,096` entries) |
| `150000..152999` | Recursion-depth-indexed parser loop flags (`match`, postfix, call-arg loops up to depth `160`) |

## Unified Zero-Node / Zero-Rust CLI: `bootstrap/linux/x64/runelle-standalone.sh`

Pure POSIX `/bin/sh` wrapper uniting `fmt`, `check`, and `build` using only `runelle-fmt`, `runelle-check`, `runellec3`, prebuilt runtime objects (`runtime.o`, `entry.o`, `modeb.o` compiled from `bootstrap/linux/x64/modeb-entry.c`), and `cc` (linker only — **zero `node`, zero `rustc`, zero GNU `as`**):

```sh
# Format a file to stdout (or pass -i / --in-place, --check):
PATH=/usr/bin:/bin RUNELLE_BIN_DIR=/path/to/bin \
  /bin/sh bootstrap/linux/x64/runelle-standalone.sh fmt program.runelle

# Static-check one or more files (exits 0 on OK, 2 on error):
PATH=/usr/bin:/bin RUNELLE_BIN_DIR=/path/to/bin \
  /bin/sh bootstrap/linux/x64/runelle-standalone.sh check program.runelle

# Build a Mode A standalone executable (zero Node, zero Rust, zero GNU as):
PATH=/usr/bin:/bin RUNELLE_BIN_DIR=/path/to/bin \
  /bin/sh bootstrap/linux/x64/runelle-standalone.sh build program.runelle -o program

# Build a Mode B multi-module standalone executable (hardware mprotect read-only input frame):
PATH=/usr/bin:/bin RUNELLE_BIN_DIR=/path/to/bin \
  /bin/sh bootstrap/linux/x64/runelle-standalone.sh build --lib stdlib/csv.runelle entry.runelle -o csv-cli

# Emit a direct zero-relocation ELF64 object (.o):
PATH=/usr/bin:/bin RUNELLE_BIN_DIR=/path/to/bin \
  /bin/sh bootstrap/linux/x64/runelle-standalone.sh build --lib stdlib/json.runelle entry.runelle -o json.o
```

## Verification

Run the automated test suite (enforcing `timeout: 15000` per test and `setpriv --no-new-privs prlimit --cpu=5` on every Runelle binary invocation):

```sh
node --test bootstrap/linux/x64/runelle-tools-selfhost.test.js
```

Verified invariants:
- `7/7` subtests in `bootstrap/linux/x64/runelle-tools-selfhost.test.js`:
  - `#219` source constraints (`<= 65,536 B`, `<= 5`-letter lowercase identifiers, zero `//` comments in tool sources).
  - Clean compilation via both `stage3` (`#219`) and `runellec3` (zero GNU `as`), zero `R_X86_64_` relocations, deterministic `.o` output, `libc.so.6`-only `NEEDED`, and `GNU_STACK RW`.
  - Strict `runelle-fmt` idempotency (`fmt(fmt(x)) === fmt(x)`) and `stage3 === runellec3` parity across all 9 `stdlib/*.runelle`, spell-syntax `examples/system/*.runelle`, spell-syntax `geis` files, `runellec.runelle`, and both tools themselves, preserving bit-identical `runellec3` ELF64 output and `runelle/pure.js` evaluation.
  - `runelle-check` accepts all 9 `stdlib/*.runelle`, spell-syntax `geis` files, `examples/system/*.runelle`, `contract.runelle`, `records.runelle`, `token.runelle`, `scan.runelle`, `runellec.runelle`, `runelle-fmt.runelle`, `runelle-check.runelle`, and `bootstrap/compiler.runelle`; rejects `37` negative fixtures across all failure categories with exit `2`.
  - End-to-end `runelle-standalone.sh` (`fmt`, `check`, `build` Mode A, Mode B `--lib` executables, and `.o` emission) strictly under `PATH=/usr/bin:/bin` and poison `node`/`rustc`/`as` shims.
- Frozen bridge pins untouched: `sha256sum --quiet -c tools/macos/SHA256SUMS` passes `42/42`.
