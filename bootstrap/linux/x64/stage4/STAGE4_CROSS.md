# Runelle Stage-4 Cross-Platform Native Backends & Portable Runtime

Runelle Stage-4 extends its self-hosted pure-Runelle native compiler architecture across **four native platforms** — **Linux x86-64**, **Windows x64 (MSVC PE/COFF)**, **macOS Apple Silicon (ARM64 Mach-O)**, and **Linux ARM64 (ELF64 AArch64)** — with **zero JavaScript, zero Rust, zero LLVM, and zero GNU `as`** during cross-compiler compilation and object emission.

All cross-platform deliverables are strictly **pure-add** files. Existing `bootstrap/linux/x64/stage4/runellec4.runelle`, `bootstrap/linux/x64/stage4/runtime-stage4.c`, `bootstrap/linux/x64/runellec.runelle`, `stdlib/**/*.runelle`, `tools/macos/SHA256SUMS` (`73/73` verified), and `compiler/cuda-add/` remain completely untouched.

## Pure-Add Deliverables

| File | Bytes | Role |
| --- | ---: | --- |
| `bootstrap/linux/x64/stage4/runellec4-win64.runelle` | `66,477` | Pure-Runelle Stage-4 Windows x64 PE/COFF `.obj` compiler (compiled natively by `rc4_3`) |
| `bootstrap/linux/x64/stage4/runellec4-arm64.runelle` | `78,505` | Pure-Runelle Stage-4 ARM64 compiler emitting **both** Linux ELF64 AArch64 `.o` and macOS Apple Silicon Mach-O `.o` (compiled natively by `rc4_3`) |
| `bootstrap/linux/x64/stage4/runtime-stage4-portable.c` | `31,936` | Pure C11 portable runtime implementing all 45 `r4_*` + `runelle_*` FFI symbols across Linux x64, Linux ARM64, macOS ARM64, and Windows x64 MSVC |
| `tools/ci/stage4-cross-verify.js` | `52,248` | Cross-OS CI & local verifier supporting `--target`, `--compile-only`, `--emit-bundle <dir>`, and `--verify-bundle <dir>` |
| `bootstrap/linux/x64/stage4/stage4-cross.test.js` | — | End-to-end verification suite (poison-shim compilation, `objdump` MS-ABI + offline MS-ABI execution, `readelf` + Mach-O + `arm64-decode.js` emulator, portable runtime, CI bundle round-trip, `SHA256SUMS`) |

## Language & ABI Architecture

Both `runellec4-win64.runelle` and `runellec4-arm64.runelle` compile the complete Stage-4 systems language (up to `~2 MiB` source, `5 MiB` `.text`, `4,096` functions, `128` locals/function, up to `8` parameters, full `stdlib/stage4/{mem,vec,str,hashmap,io,net,media}` compatibility, and bit-identical standard/spell syntax equivalence: `program`/`system`, `module`/`domain`, `fn`/`art`, `struct`/`form`, `enum`/`aspect`, `const`/`rune`, `let`/`bind`, `set`, `export`/`grant`, `import`/`access`, `extern fn`/`extern art`, `geis`, `invoke`).

### 1. Windows x64 PE/COFF (`runellec4-win64.runelle`)

- **Object format**: `IMAGE_FILE_MACHINE_AMD64` (`0x8664`), `.text` (`0x60500020`, 16-byte aligned), optional `.rdata` (`0x40400040`, 8-byte aligned) for string literals, COFF symbol table (inline 8-byte short names for symbols `<= 8` bytes, string-table offsets for symbols `> 8` bytes), and `IMAGE_REL_AMD64_REL32` (type `4`) relocations ONLY for external C calls and `.rdata` RIP-relative addresses.
- **Calling convention**: Strict Microsoft x64 ABI:
  - Parameters `0..3` in `ecx`, `edx`, `r8d`, `r9d`; parameters `4..7` on the stack at `[rsp+0x20..0x38]` (`[rbp+0x30..0x48]` inside callee).
  - Mandatory `32`-byte shadow space and dynamic `16`-byte stack alignment at every call site (`mov rbx, rsp; and rsp, -16; sub rsp, 32|48|64`).
  - Callee-saved register contract: saves and restores `rbp`, `rbx`, `r14` (call-depth budget `4096`), and `r15` (unwind anchor); never touches `rdi`, `rsi`, `r12`, or `r13`.
- **Zero-relocation pure programs**: Pure programs emit 1 section (`.text`), `0` relocations, and unwind traps (`geis` -> exit `2`, signed `Int32` overflow/div0/`INT_MIN/-1` -> exit `3`, `abort`) cleanly through `runelle_stage4_entry`.

### 2. ARM64 / AArch64 (`runellec4-arm64.runelle`)

- **Dual object format selection** (precedence: CLI > env > source directive > default `elf`):
  - `--format elf` / `--elf` / `RUNELLE_ARM64_FORMAT=elf` / `// target: arm64-elf` (default): **Linux ARM64 ELF64 AArch64 `.o`** (`EM_AARCH64 = 183`, `R_AARCH64_CALL26 = 283`, `R_AARCH64_ADR_PREL_PG_HI21 = 275`, `R_AARCH64_ADD_ABS_LO12_NC = 277`, `.note.GNU-stack` RW).
  - `--format macho` / `--macho` / `RUNELLE_ARM64_FORMAT=macho` / `// target: arm64-macho`: **macOS Apple Silicon Mach-O arm64 `.o`** (`MH_MAGIC_64`, `CPU_TYPE_ARM64`, `LC_SEGMENT_64`, `LC_BUILD_VERSION` macOS 11.0+, `LC_SYMTAB`, `LC_DYSYMTAB`, `_`-prefixed C symbols `_runelle_stage4_entry` / `_r4_*`, private local `l_.s<k>` string symbols in `__TEXT,__const`, `ARM64_RELOC_BRANCH26 = 2`, `ARM64_RELOC_PAGE21 = 3`, `ARM64_RELOC_PAGEOFF12 = 4`).
- **Bit-identical codegen**: Emits identical AArch64 `.text` instruction words for both ELF64 and Mach-O.
- **Calling convention**: Strict AAPCS64:
  - Parameters `0..7` in `w0..w7`, `16`-byte aligned `sp` across every push/pop/prologue (`stp x29, x30, [sp, #-16]!`), callee-saved `x19` (call-depth budget `4096`), `x20` (unwind anchor), `x29`, and `x30` preserved; `x21..x28` untouched.
  - Checked signed `Int32` arithmetic (`adds`/`subs` + `b.vc`, `smull` + `sxtw` + `cmp`, `sdiv` with zero and `INT_MIN/-1` guards) trapping with exit `3`; `geis` / non-exhaustive `match` / recursion depth trapping with exit `2`; **0 relocations** for pure programs.

### 3. Portable C11 Runtime (`runtime-stage4-portable.c`)

- Exact `45/45` global FFI symbol parity with `runtime-stage4.c`.
- Compiles warning-free under `gcc` and `clang` with `-std=c11 -O2 -Wall -Wextra -Werror` and clean `#ifdef _WIN32` / `#ifdef __APPLE__` guards for MSVC `cl.exe` and Apple `clang`.
- Portable abstractions:
  - **I/O & Files**: `_open`/`_read`/`_write`/`_fstat64`/`_stat64`/`_mkdir` + `_O_BINARY` stdin/stdout/stderr on Windows vs POSIX descriptors on Linux/macOS.
  - **Monotonic Clock & Sleep**: `QueryPerformanceCounter`/`Sleep` on Windows vs `clock_gettime(CLOCK_MONOTONIC)`/`nanosleep` on POSIX.
  - **Loopback TCP**: Winsock2 (`winsock2.h`, `ws2tcpip.h`, `ws2_32.lib`, lazy `WSAStartup`) on Windows vs POSIX sockets (`MSG_NOSIGNAL` / `SO_NOSIGPIPE` / `SIG_IGN`) on Linux/macOS.
  - **Optional SDL2 probe**: `LoadLibraryA("SDL2.dll")` (Windows), `dlopen("libSDL2.dylib")` (macOS), `dlopen("libSDL2-2.0.so.0")` (Linux).

## Usage & Cross-OS CI Workflow

```sh
# 1. Run full Stage-4 cross-platform test suite on Linux x64:
node --test bootstrap/linux/x64/stage4/stage4-cross.test.js

# 2. Run native Linux x64 + offline cross-target verifications:
node tools/ci/stage4-cross-verify.js --target linux-x64
node tools/ci/stage4-cross-verify.js --target win64-coff --compile-only
node tools/ci/stage4-cross-verify.js --target arm64-macho --compile-only
node tools/ci/stage4-cross-verify.js --target arm64-elf --compile-only

# 3. Cross-OS CI artifact flow (Linux emits -> Windows/macOS/Linux-ARM64 link & execute natively):
#    On Linux x64 (linux-x64-unified):
node tools/ci/stage4-cross-verify.js --emit-bundle ./stage4-cross-objects

#    On Windows x64 MSVC (windows-x64-native):
node tools/ci/stage4-cross-verify.js --target win64-coff --verify-bundle ./stage4-cross-objects

#    On macOS 15 Apple Silicon (macos-arm64-native):
node tools/ci/stage4-cross-verify.js --target arm64-macho --verify-bundle ./stage4-cross-objects

#    On Linux ARM64 (linux-arm64-native):
node tools/ci/stage4-cross-verify.js --target arm64-elf --verify-bundle ./stage4-cross-objects
```
