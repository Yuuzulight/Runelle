# Runelle Stage-4 Package Manager, Unified Developer CLI & Expanded Stdlib

All deliverables in this package are **strictly pure-add** Stage-4 files: existing `bootstrap/linux/x64/stage4/runellec4.runelle`, `runtime-stage4.c`, the 9 existing `stdlib/*.runelle` modules, the 7 existing `stdlib/stage4/*.runelle` modules, `tools/macos/SHA256SUMS` (73/73), and `compiler/cuda-add/` remain completely untouched.

Compilation, package resolution, SHA-256 lockfile hashing/verification, building, running, and testing all execute with **zero JavaScript, zero Rust, and zero GNU `as`** (verified under `PATH=<poison_node_rustc_as>:/usr/bin:/bin`).

## 1. Expanded Pure-Runelle Stage-4 Standard Library (`stdlib/stage4/`, 11 Modules Total)

Building on the 7 core Stage-4 modules (`mem`, `vec`, `str`, `hashmap`, `io`, `net`, `media`), 4 new pure-Runelle modules add string building, POSIX path manipulation, cryptographic hashing, and dynamic JSON DOM support:

### `stdlib/stage4/buf.runelle` — Growable Byte Buffer / String Builder
- **Lifecycle**: `buf_new()`, `buf_with_cap(init_cap)`, `buf_len(b)`, `buf_cap(b)`, `buf_byte(b, idx)`, `buf_clear(b)`, `buf_reserve(b, extra)`, `buf_to_str(b)`, `buf_free(b)`.
- **Appending**: `buf_push_byte(b, byte)`, `buf_push_str(b, s)`, `buf_push_slice(b, s, start, end)`, `buf_push_i32(b, n)`.
- **Safety**: `buf_push_i32` negates positive inputs and accumulates negative magnitudes so `INT_MIN` (`-2147483648`) formats cleanly without signed `Int32` overflow traps; out-of-bounds `buf_byte`/`buf_push_slice` deterministically trap with exit `2`.

### `stdlib/stage4/path.runelle` — Safe POSIX Path Utilities
- **API**: `path_is_abs(p)`, `path_normalize(p)`, `path_join(a, b)`, `path_dirname(p)`, `path_basename(p)`, `path_extname(p)`.
- **Semantics & Edge Cases**:
  - Zero out-of-bounds accesses across `""`, `"/"`, `"///"`, `"."`, `".."`, `"/.."`, repeated slashes, and trailing slashes.
  - `path_normalize("")` returns `"."`; `path_normalize("/..")` returns `"/"`; `path_join(a, abs)` returns `path_normalize(abs)`.
  - `path_basename("/")` follows POSIX `basename(3)` (`"/"`); `path_extname(".gitignore")` returns `""` while `path_extname(".env.local")` returns `".local"`.

### `stdlib/stage4/hash.runelle` — Overflow-Free FNV-1a32 & Full FIPS 180-4 SHA-256
- **Wrapping Unsigned 32-Bit Helpers**:
  - `u32_add(a, b)`: 16-bit split addition using logical `shr(x, 16)` so wrapping 32-bit sums never trigger Stage-4 checked signed `Int32` overflow traps (exit `3`).
  - `u32_mul(a, b)`: 8-bit limb multiplication modulo 2³², overflow-free for all 32-bit operands.
  - `u32_rotr(x, n)`: logical 32-bit right rotation (`shr(x, n) | (x << (32 - n))`).
- **Hashing API**:
  - `hash_fnv1a32(str_h) -> Int`: standard 32-bit FNV-1a (`0x811c9dc5` basis, `0x01000193` prime).
  - `sha256_bytes(str_h) -> Int`: raw 32-byte FIPS 180-4 SHA-256 digest handle (streaming 64-byte block compression, O(1) working memory).
  - `sha256_hex(str_h) -> Int`: 64-character lowercase hex SHA-256 digest string handle, verified bit-for-bit against NIST FIPS 180-4 test vectors (`""`, `"abc"`, 55/56/63/64/65/127/128/129/1000/4096-byte inputs, and all 256 raw byte values).

### `stdlib/stage4/json_dom.runelle` — Dynamic JSON Parser, DOM & Canonical Serializer
- Built directly on `stdlib/stage4/{buf,vec,str,hashmap}`.
- **Value Kinds**: `JSON_ERR (0)`, `JSON_NULL (1)`, `JSON_BOOL (2)`, `JSON_INT (3)`, `JSON_STR (4)`, `JSON_ARR (5)`, `JSON_OBJ (6)`.
- **Parser & Diagnostics**: `json_parse(src_h)`, `json_is_err(v)`, `json_err_pos(v)`, `json_err_msg(v)`.
  - Parses full RFC 8259 JSON values (`null`, `true`/`false`, signed `Int32` integers with overflow/underflow rejection, escaped strings `\" \\ \/ \b \f \n \r \t \uXXXX`, nested arrays, nested objects).
  - Malformed inputs, trailing garbage, leading zeros, `Int32` overflows, unescaped control chars, and excessive nesting (`> 64`) return structured `JSON_ERR` nodes instead of trapping.
- **Query API**: `jval_kind`, `jval_as_int`, `jval_as_bool`, `jval_as_str`, `jarr_len`, `jarr_get`, `jobj_len`, `jobj_has`, `jobj_get`, `jobj_keys` (owned key vector of the object; freed by `jval_free`).
- **Builder & Memory API**: `jval_null`, `jval_bool`, `jval_int`, `jval_str`, `jarr_new`, `jarr_push`, `jobj_new`, `jobj_set`, `jval_free`.
- **Canonical Serializer**: `json_stringify(val) -> str_h` sorts object keys lexicographically by byte order and emits compact canonical JSON with round-trip parity.

## 2. Pure-Runelle Stage-4 Package Manager (`bootstrap/linux/x64/stage4/runelle-pkg.runelle`)

Compiled natively by `rc4_3` + `stdlib/stage4/{mem,vec,str,hashmap,io,buf,path,hash}` into a standalone Linux x86-64 ELF binary (`NEEDED: [libc.so.6]` only, `GNU_STACK RW`).

### Manifest Format (`runelle.pkg`)
Clean line-oriented entries (`#` and `//` comments ignored):
```text
# Runelle Stage-4 Package Manifest
name = my_app
version = 0.1.0
entry = src/main.runelle
lib src/helpers.runelle
dep lib_a ../lib_a
test tests/main_test.runelle
```
Both `lib <path>` / `lib = <path>`, `test <path>` / `test = <path>`, and `dep <name> <path>` / `dep <name> = <path>` are accepted.

### Lockfile Format (`runelle.lock`)
Deterministic topological order of every resolved manifest and `.runelle` file with genuine pure-Runelle SHA-256 digests:
```text
# runelle.lock v1
manifest <64-hex-sha256> <normalized-path>
lib <64-hex-sha256> <normalized-path>
entry <64-hex-sha256> <normalized-path>
test <64-hex-sha256> <normalized-path>
```

### Subcommands
- `runelle-pkg init <dir> <name> [--spell]`: Scaffolds `runelle.pkg`, `src/main.runelle` (standard or spell-like syntax), and `tests/main_test.runelle`.
- `runelle-pkg resolve <dir>`: Walks dependency DAG recursively, detects cycles and missing manifests/files (exiting `2` with clear stderr diagnostic), deduplicates shared libraries, and emits topological `LIB <path>` lines followed by `ENTRY <path>`.
- `runelle-pkg resolve-tests <dir>`: Emits topological `LIB <path>` lines followed by `TEST <path>` lines.
- `runelle-pkg lock <dir>`: Computes FIPS 180-4 SHA-256 digests of every resolved file and writes `<dir>/runelle.lock`.
- `runelle-pkg verify-lock <dir>`: Recomputes the full dependency graph and every SHA-256 digest, verifying bit-exact parity against `<dir>/runelle.lock` and exiting `2` on any 1-byte modification, file deletion, or graph drift.

## 3. Unified Standalone Stage-4 CLI (`bootstrap/linux/x64/stage4/runelle-stage4.sh`)

Pure POSIX `/bin/sh` driver wrapping `runelle-pkg`, `rc4_3`, and `runtime-stage4.o` with bounded execution (`timeout 20s /usr/bin/setpriv --no-new-privs /usr/bin/prlimit --cpu=10`):

```sh
# Scaffold a project (standard or --spell syntax)
PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/stage4/runelle-stage4.sh \
  --rc4 /path/to/rc4_3 --runtime-obj /path/to/runtime-stage4.o \
  init ./my_app my_app

# Generate & verify cryptographic SHA-256 lockfile
PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/stage4/runelle-stage4.sh \
  --rc4 /path/to/rc4_3 --runtime-obj /path/to/runtime-stage4.o \
  lock ./my_app
PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/stage4/runelle-stage4.sh \
  --rc4 /path/to/rc4_3 --runtime-obj /path/to/runtime-stage4.o \
  verify-lock ./my_app

# Build, run (with forwarded args), and run package tests
PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/stage4/runelle-stage4.sh \
  --rc4 /path/to/rc4_3 --runtime-obj /path/to/runtime-stage4.o \
  build ./my_app -o ./my_app_bin
PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/stage4/runelle-stage4.sh \
  --rc4 /path/to/rc4_3 --runtime-obj /path/to/runtime-stage4.o \
  run ./my_app -- arg1 arg2
PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/stage4/runelle-stage4.sh \
  --rc4 /path/to/rc4_3 --runtime-obj /path/to/runtime-stage4.o \
  test ./my_app
```

## 4. Verification Suite

```sh
node --test bootstrap/linux/x64/stage4/stage4-pkg-stdlib.test.js
node --test bootstrap/linux/x64/stage4/stage4-selfhost.test.js
sha256sum --quiet -c tools/macos/SHA256SUMS
```
