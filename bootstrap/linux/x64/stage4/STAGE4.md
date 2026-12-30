# Runelle Stage-4 Self-Hosted Native Compiler, Safe Runtime & Pure-Runelle Standard Library

Runelle Stage-4 lifts `#219`'s `65,536`-byte source cap and unlocks general native systems programming in **100% pure Runelle** — with **zero JavaScript, zero Rust, zero LLVM, and zero GNU `as`** during Stage-4 bootstrapping, compilation, and linking.

## Architecture & Pure-Add Files

All Stage-4 deliverables are strictly pure-add files (existing `bootstrap/linux/x64/runellec.runelle`, `bootstrap/darwin/runtime.c`, `stdlib/*.runelle`, `tools/macos/SHA256SUMS`, and `compiler/cuda-add/` remain completely untouched):

- **`bootstrap/linux/x64/stage4/runellec4.runelle`** (`67,191 B`, `<= 131,072 B` `runellec3` Mode A cap):
  - Unified self-hosted native Linux x86-64 compiler written 100% in pure Runelle.
  - Compiles both its own Mode A self-hosting subset and the full Stage-4 systems language.
  - Emits standard Linux x86-64 ELF64 `.o` relocatable objects directly (`.text`, `.rodata`, `.symtab`, `.strtab`, `.shstrtab`, `.note.GNU-stack` RW, and `.rela.text` ONLY when external C symbols or `.rodata` string literals are used — **zero relocations** for pure programs).
- **`bootstrap/linux/x64/stage4/runtime-stage4.c`** (`26,152 B`, pure C11 + POSIX, compiles cleanly with `-std=c11 -O2 -Wall -Wextra -Werror`, links with `libc.so.6` only):
  - Generation-checked safe managed heap (up to `128 MiB`, `>= 64 MiB`, `131,071` live handle slots, 14-bit generation counter) deterministically trapping invalid handles, OOB accesses, use-after-free (including after slot reuse), and double-free with **exit `2`**.
  - Lazily zero-allocated `16,777,216`-cell (`64 MiB`) backing exporting `runelle_read`, `runelle_write`, `runelle_get`, `runelle_put`, `runelle_abort` so `rc4_1` (compiled by `runellec3`) links seamlessly against `runtime-stage4.o`.
  - OS / File / Env / CLI Args / Monotonic Clock FFI (`r4_argc`, `r4_argv`, `r4_env`, `r4_file_read`, `r4_file_write`, `r4_file_exists`, `r4_mkdir`, `r4_clock_ms`, `r4_sleep_ms`, `r4_print_h`, `r4_eprint_h`).
  - POSIX loopback TCP FFI (`r4_tcp_listen` with ephemeral port `0` + `r4_tcp_local_port`, `r4_tcp_accept`, `r4_tcp_connect_loopback`, `r4_tcp_send`, `r4_tcp_recv`, `r4_tcp_close`).
  - Media FFI: 44-byte RIFF/WAVE PCM16 mono writer (`r4_wav_write_pcm16`, matching `runtime/wav/index.js`), RGBA framebuffer & P6 PPM image exporter (`r4_fb_create`, `r4_fb_set_pixel`, `r4_fb_get_pixel`, `r4_fb_fill_rect`, `r4_fb_write_ppm`), and optional `dlopen("libSDL2-2.0.so.0", RTLD_LAZY)` probe (`r4_sdl_available`).
- **`bootstrap/linux/x64/stage4/stage4-build.sh`**: Pure POSIX `/bin/sh` bootstrap and multi-file build driver (`PATH=/usr/bin:/bin`, bounded execution via `timeout 20s /usr/bin/setpriv --no-new-privs /usr/bin/prlimit --cpu=10`).
- **`stdlib/stage4/`** (7 pure-Runelle Stage-4 standard library modules):
  - `mem.runelle`: safe managed heap wrappers (`alloc`, `realloc`, `free`, `len`, `get8`, `set8`, `get32`, `set32`, `copy`).
  - `vec.runelle`: growable checked `Int32` vector (`vec_new`, `vec_with_cap`, `vec_push`, `vec_pop`, `vec_get`, `vec_set`, `vec_len`, `vec_cap`, `vec_clear`, `vec_free`).
  - `str.runelle`: dynamic byte strings (`str_from_lit`, `str_len`, `str_byte`, `str_concat`, `str_eq`, `str_slice`, `str_find`, `str_from_i32`, `str_to_i32`, `str_free`).
  - `hashmap.runelle`: open-addressing checked `Int->Int` (`map_*`) and owned-key `Str->Int` (`smap_*`) hash maps with overflow-free hashing, tombstones, and dynamic 2× resizing.
  - `io.runelle`: file I/O, directory creation, CLI args, environment variables, stdout/stderr printing, and monotonic clock/sleep.
  - `net.runelle`: POSIX loopback TCP server/client primitives.
  - `media.runelle`: pure-Runelle overflow-free integer WAV PCM16 tone synthesis (`wav_synth_tone`, `wav_write_pcm16`), RGBA color packing & framebuffer drawing (`fb_*`), P6 PPM export, and `sdl_available()`.
- **`bootstrap/linux/x64/stage4/stage4-selfhost.test.js`**: End-to-end verification suite.

## Lifted Compiler Limits (vs `#219` / `runellec3`)

| Metric | `#219` (`stage3`) | `runellec3` Mode A | **`runellec4` (`rc4_3`)** |
| --- | ---: | ---: | ---: |
| Max source input | `65,536 B` | `131,072 B` | **`2,093,056 B` (~2 MiB)** |
| Max emitted `.text` | `256 KiB` | `524,288 B` | **`5,242,880 B` (5 MiB)** |
| Max functions | `256` | `1,024` | **`4,096`** |
| Max locals per function | `0` (params only) | `0` (params only) | **`128`** |
| Max `.rodata` string data | `0` | `0` | **`524,288 B` (512 KiB)** |
| Runtime cell backing | `1,048,576` cells | `1,048,576` cells | **`16,777,216` cells (64 MiB)** |
| Managed dynamic heap | none | none | **`128 MiB` (`131,071` handles, gen-checked)** |

## Bootstrap Chain & Verified Fixed-Point Pins

Bootstrap stages run under strict `PATH=/usr/bin:/bin` with poison `node`, `rustc`, and `as` shims:

1. `runellec3 < runellec4.runelle > rc4_1.o` -> link with `runtime-stage4.o` + `entry.o` -> `rc4_1`.
2. `rc4_1 < runellec4.runelle > rc4_2.o` -> link with `runtime-stage4.o` -> `rc4_2`.
3. `rc4_2 < runellec4.runelle > rc4_3.o` -> link with `runtime-stage4.o` -> `rc4_3`.
4. Verify **`rc4_2.o === rc4_3.o`**, **`rc4_2 === rc4_3`**, and **`runA === runB`** across two independent clean builds.

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| `bootstrap/linux/x64/stage4/runellec4.runelle` | `67,191` | `02a2a31ee69d527eb3805a7ff1c91acfc27fd652d1eaaab4010b34635fb6fa18` |
| `bootstrap/linux/x64/stage4/runtime-stage4.c` | `26,152` | `c59cd5da3b3f3e22832dd0ca3beeca43e6f51c52d9242e54e68e8448a6f7835d` |
| `rc4_1.o` (from `runellec3`) | `81,933` | `6a92b20f5a7c8d2c2ce91256a8363bfca95380357cb6942fea04819b195463ec` |
| `rc4_2.o` === `rc4_3.o` (`runA` === `runB`) | `156,024` | `9494b4559a9dcc8b119f3b9be66ddfd727aeb71d736f66aae945b3751e496a4a` |
| `rc4_2` === `rc4_3` (`runA` === `runB`, gcc 13.3 / ld 2.42) | `142,784` | `01ee9119284cd28095bfa5aee369c5a4f5547a631bb239ecbe418dd2f48bffad` |

## Stage-4 Language Features & Deterministic Safety Model

- **Dual Syntax Equivalence**: Standard (`program`, `module`, `fn`, `struct`, `enum`, `const`, `let [mut]`, `export`, `import`, `extern fn`) and spell-like (`system`, `domain`, `art`, `form`, `aspect`, `rune`, `bind [mut]`, `set`, `grant`, `access`, `extern art`, `geis`, `invoke`) syntax compile identically.
- **Control Flow & Expressions**: `if` / `else if` / `else` (statement & expression), `while` / `break` / `continue` (nested loops), `match` dispatch (enum variants with payloads, integer/const patterns, wildcard `_`, block arms), `//` and `/* ... */` comments, decimal/hex (`0x...`)/char/string literals, unary `-`/`!`/`~`, short-circuit `&&`/`||`, bitwise `&`/`|`/`^`/`<<`/`>>`, and comparisons.
- **SysV x86-64 ABI & FFI**: Up to 8 parameters (`edi, esi, edx, ecx, r8d, r9d` + stack), dynamically 16-byte stack-aligned calls (`mov rbx, rsp; and rsp, -16; call; mov rsp, rbx`), `R_X86_64_PLT32` for C extern calls and `R_X86_64_PC32` for `.rodata` string literals.
- **Deterministic Traps**:
  - **Exit `2`**: `geis` contract failure, non-exhaustive `match`, call-depth overflow (`> 4096`), invalid/null handle, OOB `get8`/`set8`/`get32`/`set32`/`copy`/`fb_*`/`vec_*`/`str_slice`/`argv`, use-after-free (generation mismatch), double-free.
  - **Exit `3`**: Signed `Int32` `+`/`-`/`*`/unary `-` overflow, division or modulo by `0`, `INT_MIN / -1`, `INT_MIN % -1`, heap capacity exhaustion.
- **Memory Word Indexing**: `r4_get32(h, idx)` and `r4_set32(h, idx, v)` index little-endian 32-bit words (`byte_off = idx * 4`, checking `idx >= 0 && (idx + 1) * 4 <= len`).

## Usage

```sh
# 1. Bootstrap rc4_1 -> rc4_2 === rc4_3 (zero JS, zero Rust, zero GNU as):
PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/stage4/stage4-build.sh bootstrap \
  --runellec3 /path/to/runellec3 \
  --entry-obj /path/to/entry.o \
  --runtime-obj /path/to/runtime-stage4.o \
  --out-dir /path/to/stage4-out

# 2. Build a Stage-4 native executable with pure-Runelle stdlib modules:
PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/stage4/stage4-build.sh build \
  --rc4 /path/to/stage4-out/rc4_3 \
  --runtime-obj /path/to/stage4-out/runtime-stage4.o \
  --lib stdlib/stage4/mem.runelle \
  --lib stdlib/stage4/vec.runelle \
  --lib stdlib/stage4/str.runelle \
  --lib stdlib/stage4/hashmap.runelle \
  --lib stdlib/stage4/io.runelle \
  --lib stdlib/stage4/net.runelle \
  --lib stdlib/stage4/media.runelle \
  my_app.runelle -o my_app

# 3. Run full Stage-4 verification suite:
node --test bootstrap/linux/x64/stage4/stage4-selfhost.test.js
```
