# `runellec-arm64.runelle` — Self-Hosted Runelle -> AArch64 (ARM64) Native Cross-Compiler

`bootstrap/linux/x64/runellec-arm64.runelle` is a standalone, 100% self-hosted Runelle -> AArch64 (ARM64) native cross-compiler written in `#219`-compatible Runelle (`42,297` bytes, well under `#219`'s `65,536`-byte cap and strictly `<= 5`-letter lowercase identifiers).

It compiles cleanly on `stage3` (`#219`) under `PATH=/usr/bin:/bin` (zero Node.js, zero Rust), reaches a **bit-identical self-hosting fixed point** directly emitting zero-relocation host ELF64 `.o` without GNU `as` (`rc_arm64_2.o === rc_arm64_3.o`, `rc_arm64_2 === rc_arm64_3`, `runA === runB`), and cross-compiles multi-module Runelle `Bytes` programs directly to BOTH:

- **Mach-O 64-bit arm64 `.o`** (`MH_MAGIC_64 = 0xfeedfacf`, `CPU_TYPE_ARM64 = 0x0100000c`, `__TEXT,__text`, symbol `_runelle_bytes`, **0 relocations**) — default target, or explicit `// target: arm64-macho`.
- **ELF64 AArch64 `.o`** (`EM_AARCH64 = 183`, `.text`, `.symtab`, `.strtab`, `.note.GNU-stack`, symbol `runelle_bytes`, **0 relocations**) — selected via leading comment directive `// target: arm64-elf`.

Both output formats wrap **bit-identical 32-bit fixed-width AArch64 machine code**.

## Bootstrap & Self-Hosting Fixed-Point Pins

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| `bootstrap/linux/x64/runellec-arm64.runelle` | `42,297` | `e16725b19c7415e9d957687c0eb59e119478116834823c356728a10d05da80fc` |
| `rc_arm64_1.raw` (`stage3` `#219` output) | `93,991` | `93006c35b58e0709a2d37f39f9a6abc5ef2d2b3e0924cf68de7dbe90a949164c` |
| `rc_arm64_2.o` === `rc_arm64_3.o` (`runA` === `runB`, zero GNU `as`) | `95,651` | `5561f3cf1375b8caf57f3b03c07c4070e5a1354a97f81ce0b1c60704b22e1bdf` |
| `rc_arm64_2` === `rc_arm64_3` (`runA` === `runB`, `GNU_STACK RW`) | `110,944` | `1b2287b428020469dfa344e09c4f426d6735421becec8c8dc7ea551ae8486581` |

Bootstrap chain (stages `1 -> 2 -> 3` run under `PATH=/usr/bin:/bin` with `setpriv --no-new-privs prlimit --cpu=5`, zero Node.js, zero Rust):
1. `stage3` (`#219`) `< runellec-arm64.runelle` -> `rc_arm64_1.raw` -> wrap/link `rc_arm64_1`.
2. `rc_arm64_1 < runellec-arm64.runelle > rc_arm64_2.o` (direct ELF64, zero GNU `as`) -> link `rc_arm64_2`.
3. `rc_arm64_2 < runellec-arm64.runelle > rc_arm64_3.o` (direct ELF64, zero GNU `as`) -> link `rc_arm64_3` (`rc_arm64_2.o === rc_arm64_3.o`, `rc_arm64_2 === rc_arm64_3`).
4. Both `rc_arm64_1` and `rc_arm64_3` emit bit-identical Mach-O arm64 `.o` and ELF64 AArch64 `.o` artifacts.

## AAPCS64 `runelle_bytes` ABI & Code Generation

Public C prototype (16-byte struct returned directly in `x0:x1`):

```c
typedef struct { int64_t result; uint64_t remaining; } observation;
observation runelle_bytes(uint32_t fuel, const uint8_t *frame);
```

- **Entry**: `w0` = initial fuel (`0..10000`; unsigned `> 10000` faults immediately with `Limit = 0x80000002` and `remaining = 0`), `x1` = immutable read-only 264-byte Version-1 snapshot frame pointer.
- **Return**: `x0` = sign-extended 32-bit `Int`/`Bool` result (`sxtw x0, w0`) or unsigned fault code (`0x80000000` Overflow, `0x80000001` Division, `0x80000002` Limit, `0x80000003` Bounds); `x1` = zero-extended remaining fuel (`w19`).
- **Register & Stack Invariants**:
  - Saves/restores `x19` (fuel), `x20` (immutable read-only frame pointer), `x29` (FP), and `x30` (LR); `x21..x28` are never modified.
  - `x20` is read-only (`ldr w*, [x20, #4]` for length, `add x9, x20, #8; ldrb w0, [x9, x0]` for checked byte reads).
  - `sp` remains strictly 16-byte aligned across every push (`stp x0, xzr, [sp, #-16]!`), call, `repeat` loop frame, and fault unwind (`mov sp, x29; ldp x29, x30, [sp], #16; ret`).
  - Internal fault flag `w2` (`0 = ok`, `1 = fault`) propagates cleanly up arbitrary call chains and `repeat` loops without leaking stack space.
- **Built-in Mode B optimizations**:
  - Reachable-function BFS dead-code elimination (`reach()`).
  - Straight-line infallible fuel coalescing (`flsh()`) flushed strictly before every trapping operation, branch, call, `geis` check, `repeat`, and return — preserving exact 1-visit-per-AST-node remaining fuel on every success and fault (including `preserveFuel` on invalid `repeat` counts and `geis` traps).
  - Compare-to-branch fusion (`if eq/lt`, `if not(...)`) with `cmp #imm12` fast path and direct constant/parameter RHS loads.
  - Constant folding for pure non-overflowing `add`/`sub`/`mul`, positive-constant `div` fast path (`div(x, 1)` elision + unchecked `sdiv` for `c > 0`), and `input()` elision inside `length`/`byte`.

## Emitted AArch64 Object Sizes & Verification Counts

Verified by `node --test bootstrap/linux/x64/runellec-arm64.test.js` (`timeout: 15000`, `prlimit --cpu=5`):

| Workload | AArch64 `.text` | Mach-O `.o` (`_runelle_bytes`) | ELF64 `.o` (`runelle_bytes`) | Relocs | Emulator Parity |
| --- | ---: | ---: | ---: | ---: | --- |
| `stdlib/json.runelle` + `STREAMING_JSON_ENTRY` | `10,316 B` | `10,560 B` | `10,812 B` | `0` | `614 / 614` (vs Wasm & `profilePure`) |
| `FAULT_PROGRAMS` (all 11 programs) | `200..392 B` | `440..632 B` | `696..888 B` | `0` | `66 / 66` (vs Wasm & `profilePure`) |
| `SYNTHETIC_PARCEL` (4 units, 5 frames) | `676 B` | `920 B` | `1,172 B` | `0` | `1,043 / 1,043` (vs Wasm & `profilePure`) |
| **Core parity subtotal** | — | — | — | **`0`** | **`1,723 / 1,723` (100% exact value + fuel)** |
| `stdlib/csv.runelle` | `1,516 B` | `1,760 B` | `2,012 B` | `0` | `30 / 30` |
| `stdlib/utf8.runelle` | `1,472 B` | `1,712 B` | `1,968 B` | `0` | `30 / 30` |
| `stdlib/bounds.runelle` | `668 B` | `912 B` | `1,164 B` | `0` | `15 / 15` |
| `stdlib/scalar.runelle` | `960 B` | `1,200 B` | `1,456 B` | `0` | `15 / 15` |
| `stdlib/ascii.runelle` (+ `bounds`) | `1,152 B` | `1,392 B` | `1,648 B` | `0` | `35 / 35` |
| `stdlib/decimal.runelle` (+ `ascii`, `bounds`, `scalar`) | `1,020 B` | `1,264 B` | `1,516 B` | `0` | `20 / 20` |
| Mode B spell-syntax `geis` (pass + trap) | `292 B` | `536 B` | `788 B` | `0` | `2 / 2` (exact value + fuel) |
| 8-param ABI + signed `div`/`mul`/`not`/large-imm edge suite | `1,032 B` | `1,272 B` | `1,528 B` | `0` | `20 / 20` (exact value + fuel) |
| **Total AArch64 emulator observations** | — | — | — | **`0`** | **`1,890 / 1,890` (100% exact value + fuel)** |

Additional structural checks passing in `runellec-arm64.test.js`:
- `validateArm64MachO` (`MH_MAGIC_64`, `CPU_TYPE_ARM64`, `MH_OBJECT`, `__TEXT,__text`, `_runelle_bytes`, `nreloc == 0`) + negative magic/CPU mutation tests.
- `validateArm64Elf` (`EM_AARCH64 = 183`, `ET_REL`, `runelle_bytes`, `0` relocations) + negative machine mutation test.
- Real GNU `readelf -h -S -s -rW` verification on emitted ELF64 AArch64 `.o` files confirming `Machine: AArch64`, `Type: REL`, `.note.GNU-stack`, `GLOBAL FUNC runelle_bytes`, and `There are no relocations in this file.`

## Usage

```sh
# Emit Mach-O 64-bit arm64 .o (_runelle_bytes, default target):
cat stdlib/json.runelle entry.runelle | ./rc_arm64_3 > json.macho.o

# Emit ELF64 AArch64 .o (runelle_bytes):
{ printf '// target: arm64-elf\n'; cat stdlib/json.runelle entry.runelle; } | ./rc_arm64_3 > json.arm64.o
```

## Honest Offline Verification Boundary

This host runs Linux x86-64 (`linux-x64`); **native Apple Silicon (macOS arm64) and Linux ARM64 (`aarch64-linux-gnu`) hardware linking and hardware execution were NOT performed on this machine.**

All emitted AArch64 machine code and object containers are verified **offline** on Linux x64 via:
1. The independent raw-binary AArch64 instruction decoder and emulator (`arm64-decode.js`), which decodes only raw 32-bit little-endian instruction words without reading any AST or compiler state and strictly enforces read-only frame memory, 16-byte `sp` alignment, and AAPCS64 callee-saved register preservation (`x19`, `x20`, `x29`, `sp`).
2. Structural Mach-O 64-bit arm64 (`validateArm64MachO`) and ELF64 AArch64 (`validateArm64Elf` + GNU `readelf -h -S -s -rW`) validators.
