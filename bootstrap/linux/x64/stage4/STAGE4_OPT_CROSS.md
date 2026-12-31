# Runelle Stage-4 Optimizing Cross-Platform Backends (`runellec4-win64-opt` & `runellec4-arm64-opt`)

These pure Stage-4 Runelle compilers port the full AST optimizer pipeline from `runellec4-opt.runelle` to **Windows x64 PE/COFF (`.obj`)**, **Linux ARM64 ELF64 AArch64 (`.o`)**, and **macOS Apple Silicon Mach-O arm64 (`.o`)** — with **zero JavaScript, zero Rust, zero LLVM, and zero GNU `as`** during compilation or object emission.

The unoptimized baseline compilers (`runellec4-win64.runelle` and `runellec4-arm64.runelle`) and `runtime-stage4.c` remain strictly untouched.

## Deliverables

| File | Role |
| --- | --- |
| `bootstrap/linux/x64/stage4/runellec4-win64-opt.runelle` | Optimizing Stage-4 MS x64 PE/COFF `.obj` compiler (compiled natively by `rc4_3` and `rc4opt_3` with bit-identical `.obj` output) |
| `bootstrap/linux/x64/stage4/runellec4-arm64-opt.runelle` | Optimizing Stage-4 ARM64 compiler emitting both Linux ELF64 AArch64 `.o` and macOS Apple Silicon Mach-O arm64 `.o` with bit-identical `.text` words |
| `tools/ci/stage4-cross-opt-verify.js` | Cross-OS CI & local verifier supporting `--compile-only`, `--emit-bundle <dir>`, and `--verify-bundle <dir> --target <t>` (native link, trap checks, and paired baseline-vs-opt benchmark on Windows x64, macOS ARM64, and Linux ARM64 runners) |
| `tests/stage4-opt-cross.test.js` | Offline verification suite (poison-shim compilation via `rc4_3` & `rc4opt_3`, `objdump` MS-ABI audit + 7-register canary trampoline execution, `readelf` + Mach-O audit + independent AArch64 decoder execution, Standard === Spell identity, `>= 25%` `.text` reduction, CI bundle round-trip, and `73/73` `SHA256SUMS`) |

## Shared Optimization Pipeline

Both optimizing cross-backends reuse the exact target-independent AST frontend and sound optimization passes from `runellec4-opt.runelle`:

1. **Overflow-safe constant folding, copy/const propagation & dead-branch pruning** (`can_add_i32`, `can_sub_i32`, `can_mul_i32`, `can_div_i32`, `is_total_pure`, immutable `let y = x` copy propagation).
2. **Loop-aware AST inlining** (pure leaves `<= 20` nodes anywhere / `<= 44` in `while` loops; extern-only wrappers `<= 28` nodes & `<= 3` extern calls inside loops only; exact trap ordering preserved).
3. **Loop-weighted callee-saved register allocation** (loop nesting weight `8^d`), compact stack slots, and frameless pure leaf functions.
4. **Direct operand & in-place compound assignment**, zero-push register argument calls, and **sound induction-variable overflow-check elision** (strict `<` / `>` with trailing `v = v + 1` / `v = v - 1` only).
5. **Inverted single-branch `while` loops**, cached `match` tags, **self-tail-call elimination (self-TCO)**, **general Hacker's Delight signed constant-divisor magic multiply**, peephole reload/push-pop collapse, and **whole-function jump threading**.

## Target ABI Contracts

### 1. Windows x64 PE/COFF (`runellec4-win64-opt.runelle`)

- **Object format**: `IMAGE_FILE_MACHINE_AMD64` (`0x8664`), `.text` (`0x60500020`), optional `.rdata` (`0x40400040`), `IMAGE_REL_AMD64_REL32` (type `4`), `runelle_stage4_entry` exported at `.text+0`, **0 relocations** for pure programs.
- **Calling convention**: Args `0..3` in `ecx`, `edx`, `r8d`, `r9d`; args `4..7` on `[rsp+0x20..0x38]` (`[rbp+0x30..0x48]` in callee); mandatory `32`-byte shadow space and static `16`-byte stack alignment at every call site (tracked via `sdep` with `pad = (sdep & 1) ? 8 : 0`).
- **Non-volatile registers**: `runelle_stage4_entry` and `__r4_unwind` save and restore **all 7 Win64 non-volatile registers** (`rbx`, `rsi`, `rdi`, `r12`, `r13`, `r14`, `r15`). `r15` is permanently reserved as the entry-frame unwind anchor (never modified in user functions). `r14d` holds the `4096` call-depth budget in user-calling functions and is promoted as a 6th callee-saved local register when `has_user_call == 0`. Pure leaf functions additionally allocate `r10d`, `r11d` (and `r8d`, `r9d` when `pcnt <= 2`).
- **Traps & parity**: `geis` / non-exhaustive `match` / recursion depth `> 4096` -> exit `2`; signed `Int32` overflow / div0 / `INT_MIN / -1` / `INT_MIN % -1` -> exit `3`; `abort(code)` -> `code ? code : 1`. All unwind cleanly through `__r4_unwind` with 0 relocations.

### 2. ARM64 / AArch64 (`runellec4-arm64-opt.runelle`)

- **Dual format selection** (precedence: CLI > env > source directive > default `elf`):
  - `--format elf` / `--elf` / `RUNELLE_ARM64_FORMAT=elf` / `// target: arm64-elf` (default): **Linux ARM64 ELF64 AArch64 `.o`** (`EM_AARCH64 = 183`, `R_AARCH64_CALL26`, `R_AARCH64_ADR_PREL_PG_HI21`, `R_AARCH64_ADD_ABS_LO12_NC`, `.note.GNU-stack` RW).
  - `--format macho` / `--macho` / `RUNELLE_ARM64_FORMAT=macho` / `// target: arm64-macho`: **macOS Apple Silicon Mach-O arm64 `.o`** (`MH_MAGIC_64`, `CPU_TYPE_ARM64`, `LC_BUILD_VERSION` macOS 11.0+, `LC_SYMTAB`, `LC_DYSYMTAB`, `_runelle_stage4_entry`, `_r4_*`, local `l_.s<k>` string symbols, `ARM64_RELOC_BRANCH26`, `PAGE21`, `PAGEOFF12`).
- **Calling convention**: Strict AAPCS64 (`w0..w7` args, `16`-byte aligned `sp` across all `stp`/`ldp`). `runelle_stage4_entry` and `__r4_unwind` save and restore `x19..x28`, `x29`, and `x30`. `x20` holds the permanent unwind anchor; `w19` holds the `4096` call-depth budget in user-calling functions and is promoted when `has_user_call == 0` (`w21..w28` always allocatable; pure leaves additionally use `w11..w15`).
- **AArch64 codegen**: Direct checked `adds`/`subs` + `b.vc`, `smull`/`sxtw`/`cmp`, `sdiv` + `msub` with zero/`INT_MIN/-1` guards, `movz`/`movn`/`movk`, bitmask logical immediates, **`cbz`/`cbnz`/`tbz`/`tbnz` branch fusion** (with far-target `skip1 + b` fallback past 32 KiB / 1 MiB for `geis`), `tst`/`cmp`/`cmn` fusion, inverted `while` loops, and self-TCO.

## Measured `.text` Size Reduction vs Unoptimized Baselines

| Workload | Win64 Base (`.text` B) | Win64 Opt (`.text` B) | Win64 Reduction | ARM64 Base (`.text` B) | ARM64 Opt (`.text` B) | ARM64 Reduction |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `sieve_arith` | `11,283` | `4,711` | **-58.25%** | `10,828` | `5,888` | **-45.62%** |
| `hashmap_ops` | `24,295` | `10,272` | **-57.72%** | `22,804` | `11,848` | **-48.04%** |
| `packet_framer` | `16,024` | `6,856` | **-57.21%** | `14,552` | `7,796` | **-46.43%** |

All outputs are verified bit-identical between compilers built by `rc4_3` and `rc4opt_3`, between Standard and Spell dialects, and between ARM64 ELF64 and Mach-O `.text` sections.

## Usage

```sh
# 1. Run full offline verification suite on Linux x64:
node --test tests/stage4-opt-cross.test.js

# 2. Emit cross-OS baseline + optimized object bundle on Linux x64:
node tools/ci/stage4-cross-opt-verify.js --emit-bundle ./stage4-cross-opt-objects

# 3. Verify & benchmark natively on Windows x64 MSVC, macOS ARM64, or Linux ARM64:
node tools/ci/stage4-cross-opt-verify.js --verify-bundle ./stage4-cross-opt-objects --target win64-coff --trials 7
node tools/ci/stage4-cross-opt-verify.js --verify-bundle ./stage4-cross-opt-objects --target arm64-macho --trials 7
node tools/ci/stage4-cross-opt-verify.js --verify-bundle ./stage4-cross-opt-objects --target arm64-elf --trials 7
```
