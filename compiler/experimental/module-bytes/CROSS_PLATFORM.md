# `module-bytes` Extended Profile, Stdlib Coverage, Standalone CLI & Cross-Platform Targets

This document summarizes the opt-in extended capacity profile, full `stdlib/*.runelle` compilation proof, standalone native build/run CLI, and cross-platform direct machine-code emitters layered onto `compiler/experimental/module-bytes/` without modifying any file pinned in `tools/macos/SHA256SUMS`.

## 1. Opt-In Extended Profile (`profile: 'extended'`)

Strict default `module-bytes` limits (`LIMITS` in [plan.js](file:///home/antigravity/runelle-worktrees/p3-breadth/compiler/experimental/module-bytes/plan.js)) are unchanged:

| Limit | Default (`LIMITS`) | Extended (`EXTENDED_LIMITS`) |
| --- | ---: | ---: |
| `maxFunctions` | 36 | 128 |
| `maxCallDepth` | 16 | 32 |
| `maxBranchDepth` | 16 | 32 (note: upstream `ir/validator.js` starts block depth at 1, so 31 nested `if` blocks pass validation) |
| `maxInstructions` / frame | 256 | 512 |
| `maxSlots` / frame | 128 | 256 |
| `maxParams` / function | 8 | 16 |
| `maxRepeats` | 1 (entry only) | 64 (entry & library functions) |
| Flat `struct` / `form` (`Int`/`Bool` fields) | Fail-closed (`UnsupportedData`) | Opt-in SROA (`struct-sroa.js`) |
| `MAX_TEXT` / `MAX_WASM` | 65,536 B | 262,144 B |

Codegen fixes verified end-to-end for extended frames:
- `linux-x64.js`, `win64-x64.js`, & `linux-x64-opt-v3.js`: `param >= 14` (`disp >= 128`) uses `disp32` (`8b 85 <imm32>`); `call` cleanup for `15..16` args (`128` bytes) uses `imm32` (`48 81 c4 <imm32>`).
- `arm64-target.js`: slots `0..63` use `LDUR`/`STUR` (`simm9`); slots `64..255` use `SUB x9, x29, #disp; LDR/STR w0, [x9]`.
- Multi-output flat-struct SROA (`struct-sroa.js`): `linux-x64.js`, `win64-x64.js`, `linux-x64-opt-v3.js`, and `arm64-target.js` use a hidden stack `sret` pointer; `wasm.js` uses native Wasm multi-value function returns with zero mutable globals and zero memory stores.

## 2. Full `stdlib/*.runelle` Native Compilation & Parity (9/9)

Verified by `node compiler/experimental/module-bytes/stdlib-proof.js` (`profilePure` === Linux x64 `PROT_READ` native === direct import-free Wasm, matching both value and remaining fuel; `math.runelle` and `signed.runelle` also verified against the AArch64 emulator `arm64-decode.js`). No `stdlib/*.runelle` file was modified.

| Module | Profile | Status | Frames | x64 `.text` | ELF `.o` | `.wasm` | ARM64 `.text` | Obs | Notes |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `stdlib/json.runelle` | `default` | PASS | 31 | 26,693 B | 27,189 B | 46,650 B | — | 180 | Streaming JSON (`init_state`, `step_byte`, `finish_state`) |
| `stdlib/csv.runelle` | `default` | PASS | 12 | 5,686 B | 6,182 B | 10,583 B | — | 48 | Streaming CSV + field/record break counters |
| `stdlib/utf8.runelle` | `default` | PASS | 6 | 3,617 B | 4,113 B | 5,986 B | — | 72 | Streaming UTF-8 validator |
| `stdlib/bounds.runelle` | `default` | PASS | 5 | 1,791 B | 2,287 B | 3,472 B | — | 42 | `inRange`, `validIndex`, `validSpan` |
| `stdlib/scalar.runelle` | `default` | PASS | 7 | 1,760 B | 2,256 B | 3,636 B | — | 36 | `minimum`, `maximum`, `absolute`, `multiplyAdd`, `remainder` |
| `stdlib/ascii.runelle` | `default` | PASS | 8 | 2,406 B | 2,902 B | 4,664 B | — | 42 | Imports `bounds.inRange` |
| `stdlib/decimal.runelle` | `default` | PASS | 8 | 1,629 B | 2,125 B | 3,208 B | — | 36 | Imports `ascii.isDigit`, `bounds.inRange`, `scalar.multiplyAdd` |
| `stdlib/math.runelle` | `extended` | PASS | 37 | 17,074 B | 17,570 B | 32,555 B | 17,300 B | 246 | All 22 exports; SROA for `Pair`, `PowCheckedState`, `PowState`, `SqrtState` |
| `stdlib/signed.runelle` | `extended` | PASS | 17 | 4,631 B | 5,127 B | 9,184 B | 5,108 B | 108 | All 4 exports; SROA for `Width` + dynamic `repeat` in `decimalByte` |

**Total:** **9/9 (100%)** `stdlib/*.runelle` modules verified (**810** 3-way observations; `math` & `signed` also verified on ARM64 emulator). Under `profile: 'default'`, `stdlib/math.runelle` and `stdlib/signed.runelle` continue to fail closed with `UnsupportedData`.

## 3. Standalone Native Build & Run CLI (`tools/runelle-native.js`)

Does not modify pinned `cli.js`.

```bash
# Build standalone Linux x64 executable (libc.so.6 only, GNU_STACK RW, mprotect PROT_READ frame)
node tools/runelle-native.js build entry.runelle --lib stdlib/json.runelle --opt base --target linux-x64 -o app

# Emit relocatable object files or direct Wasm
node tools/runelle-native.js build entry.runelle --lib stdlib/json.runelle --target linux-x64 -o app.o
node tools/runelle-native.js build entry.runelle --lib stdlib/json.runelle --target win64-coff -o app.obj
node tools/runelle-native.js build entry.runelle --lib stdlib/json.runelle --target arm64-macho -o app.macho.o
node tools/runelle-native.js build entry.runelle --lib stdlib/json.runelle --target arm64-elf -o app.arm64.o
node tools/runelle-native.js build entry.runelle --lib stdlib/json.runelle --target wasm -o app.wasm

# Opt-in extended profile (supports flat structs, multi-repeat, 128 fns, 512 instrs, 256 slots, 16 params, depth 32)
node tools/runelle-native.js build entry.runelle --lib stdlib/math.runelle --opt v3 --extended --target linux-x64 -o app

# Emit zero-relocation AVX2 SIMD kernel object (checked_add_i32_avx2, checked_sum_i32_avx2, checked_dot_i32_avx2, bytes_scan_json_avx2)
node tools/runelle-native.js simd-build -o simd.o

# Build + run directly (prints value + remaining fuel; distinct fault exit codes: Overflow=2, Division=3, Limit=4, Bounds=5)
node tools/runelle-native.js run entry.runelle --lib stdlib/json.runelle --input-text '{"a":1}' --fuel 10000
node tools/runelle-native.js run entry.runelle --lib stdlib/json.runelle --input-hex '5b 31 2c 32 5d' --fuel 10000
```

`--opt v1`, `--opt v2`, and `--opt v3` are wired to `linux-x64-opt.js`, `linux-x64-opt-v2.js`, and `linux-x64-opt-v3.js` respectively. `--opt v3 --extended` supports `EXTENDED_LIMITS`, `MAX_TEXT_EXTENDED` (262,144 B), `disp32` param / `imm32` stack cleanup for 15..16 args, multi-`repeat` / library `repeat`, and flat-struct SROA frames (interoperating cleanly with `regArgs` scalar frames). `--opt v1` and `--opt v2` remain default-profile only.

## 4. Cross-Platform Direct Emitters & AVX2 SIMD

### Windows x64 PE/COFF (`win64-x64.js`)
- ABI: MS x64 ABI for `observation runelle_bytes(uint32_t fuel, const uint8_t *frame)`:
  - `rcx` = hidden 16-byte `sret` pointer (returned in `rax`)
  - `edx` = fuel (`0..10000`)
  - `r8` = immutable read-only 264-byte frame pointer (copied into `r13`)
  - 64-byte trampoline frame reserves 32-byte shadow space and preserves 16-byte stack alignment
  - Saves/restores `rbp`, `rdi`, `r13`; never modifies `rbx`, `rsi`, `r12`, `r14`, `r15`
- Format: PE/COFF relocatable `.obj` (`IMAGE_FILE_MACHINE_AMD64 = 0x8664`), 1 `.text` section, **0 relocations**, global function symbol `runelle_bytes`.
- Verification on Linux x64: structural validation (`validateCoff`) + real GNU binutils 2.42 `objdump -f -h -t -r -d -M intel` (`pe-x86-64`) + `assertReadOnlyR13Win64` across `json`, `parcel`, all 11 fault programs, `math.runelle`, and `signed.runelle`.

### AArch64 Mach-O & ELF64 (`arm64-target.js` + `arm64-decode.js`)
- ABI: AAPCS64 for `observation runelle_bytes(uint32_t fuel, const uint8_t *frame)`:
  - `w0` = fuel, `x1` = read-only 264-byte frame pointer
  - Returns 16-byte struct directly in `x0` (sign-extended result or fault code `0x80000000..0x80000003`) and `x1` (remaining fuel)
  - Saves/restores `x19` (fuel), `x20` (read-only frame pointer), `x29` (FP), `x30` (LR); `sp` stays 16-byte aligned
- Formats (identical `.text` machine code):
  - **Mach-O 64-bit arm64 `.o`**: `MH_MAGIC_64` (`0xfeedfacf`), `CPU_TYPE_ARM64` (`0x0100000c`), `__TEXT,__text`, symbol `_runelle_bytes`, **0 relocations**.
  - **ELF64 AArch64 `.o`**: `EM_AARCH64` (`183`), `.text`, `.symtab`, `.strtab`, `.note.GNU-stack`, symbol `runelle_bytes`, **0 relocations**.
- Verification on Linux x64: independent raw-binary AArch64 instruction decoder and emulator (`executeArm64`) verifying **1,723 / 1,723** exact parity (`json`: 614 obs, `faults`: 66 obs, `parcel`: 1,043 obs) plus `math.runelle` (246 obs) and `signed.runelle` (108 obs) against direct Wasm & interpreter, matching both value and remaining fuel, enforcing read-only frame memory, 16-byte SP alignment, and callee-saved register preservation.

### Direct AVX2 SIMD Kernels (`compiler/experimental/simd-x64/`)
- Exposed via `node tools/runelle-native.js simd-build -o <out.o>`.
- Emits a single zero-relocation ELF64 `.o` (`GNU_STACK RW`) with 4 global leaf symbols (`checked_add_i32_avx2`, `checked_sum_i32_avx2`, `checked_dot_i32_avx2`, `bytes_scan_json_avx2`) using 256-bit YMM instructions and `vzeroupper` on every AVX2 exit path.

## 5. Honest Offline Platform Boundaries

On this Linux x64 host:
- **Executed on native hardware:** Linux x64 ELF64 objects and standalone executables (`mprotect(PROT_READ)` frame, `GNU_STACK RW`, `libc.so.6` only), AVX2 SIMD ELF64 kernels, and direct WebAssembly (`wasm32-unknown-unknown` in Node.js V8).
- **Verified offline only (not hardware-executed here):**
  - Windows x64 MSVC linking (`link.exe`) and execution of `win64-coff` `.obj` files (verified structurally and via GNU `objdump` `pe-x86-64` disassembly).
  - Apple Silicon (`arm64-macho`) linking (`ld`/Xcode) and hardware execution, and Linux ARM64 (`arm64-elf`) linking and hardware execution (verified structurally and via the independent AArch64 decoder/emulator `arm64-decode.js`).
