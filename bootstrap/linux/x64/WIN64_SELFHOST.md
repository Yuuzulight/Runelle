# `runellec-win64.runelle` — Self-Hosted Runelle -> Windows x64 PE/COFF `.obj` Cross-Compiler

`bootstrap/linux/x64/runellec-win64.runelle` is a 100% self-hosted native cross-compiler written in `#219`-compatible Runelle (`41,659` bytes, `99` arts, all identifiers `<= 5` lowercase ASCII letters, strictly under `#219`'s `65,536`-byte cap). It compiles multi-module standard and spell-syntax Runelle `Bytes` programs directly into deterministic, zero-relocation **Windows x64 PE/COFF `.obj`** object files exporting `runelle_bytes` under the Microsoft x64 ABI — with **zero Node.js, zero Rust, and zero GNU `as`** at compilation time.

> [!NOTE]
> **Verification Boundary (Offline on Linux x64):** Live Windows MSVC (`cl.exe` / `link.exe`) linking and native Windows OS execution are **not** run in this environment and remain **offline-verified on Linux x64**. Every emitted `.obj` is structurally verified with `validateCoff` and `assertReadOnlyR13Win64` (from `compiler/experimental/module-bytes/win64-x64.js`), disassembled and inspected with real GNU binutils 2.42 `objdump -f -h -t -r -d -M intel` (`pe-x86-64`), and semantically checked via an offline Linux x64 MS-ABI harness that extracts `.text` from the `.obj` into W^X `mmap(PROT_READ|PROT_EXEC)`, enforces `mprotect(PROT_READ)` on the 264-byte frame, and checks exact `sret` return + bit-exact preservation of all 7 MS x64 non-volatile registers across `1,245` vectors.

## Bootstrap Provenance & Pins

Both zero-JS/zero-Rust build paths run under `PATH=/usr/bin:/bin` with `setpriv --no-new-privs prlimit --cpu=5` and produce **bit-for-bit identical** PE/COFF `.obj` outputs on every target:

| Artifact | Bytes | SHA-256 | Notes |
| --- | ---: | --- | --- |
| `bootstrap/linux/x64/runellec-win64.runelle` | `41,659` | `90ab2c4135a4e86a21b957250890839eab0918f41692870f8f788ce4edfac3a6` | `<= 65,536 B`, `99` arts (`#219`-clean) |
| `stage3` (`#219`) raw x64 output | `94,391` | `69b9145e36c0956997a6a023dfdb24385b0ee6612d28adde3413cf55ffaf033c` | Zero Node, zero Rust |
| `runellec3` direct ELF64 `.o` (`rc_win64.o`) | `95,975` | `b161037b1dd06500eaff5053265c2e67c103bdfd7b612f1898cabdc92999e34c` | Zero Node, zero Rust, **zero GNU `as`**, 0 relocations |
| Linked `rc_win64` Linux x64 binary | `110,944` | — | `NEEDED: [libc.so.6]`, `GNU_STACK RW` |

## Microsoft x64 ABI & PE/COFF Contract

### Public MSVC C Prototype

```c
typedef struct {
  int64_t  result;    /* sign-extended i32/bool, or fault 0x80000000..0x80000003 */
  uint64_t remaining; /* remaining fuel 0..10000 */
} observation;

observation runelle_bytes(uint32_t fuel, const uint8_t *frame);
```

### Register & Stack Discipline

- **Entry mapping (MS x64 16-byte struct sret):**
  - `rcx` = hidden `observation *out` sret pointer (saved to `[rbp-0x18]`, populated `[rcx]=rax` and `[rcx+8]=rdx`, returned in `rax`).
  - `edx` = initial fuel budget (`0..10000`, copied to `edi`; `> 10000` traps immediately with `Limit = 0x80000002` and `remaining = 0`).
  - `r8` = immutable pointer to 264-byte Version-1 snapshot frame (copied once into read-only `r13`).
- **Outer trampoline (`88` bytes at `.text+0`):**
  - `push rbp; mov rbp, rsp; sub rsp, 0x40` (64-byte frame with 32-byte MS x64 shadow space, 16-byte aligned).
  - Unconditionally saves and restores `r13` (`[rbp-0x8]`), `rdi` (`[rbp-0x10]`), and `rcx` (`[rbp-0x18]`).
- **Zero clobbers of MS x64 non-volatile registers:**
  - Internal parameters (`0..3`) use volatile registers `r8d`, `r9d`, `r10d`, `r11d` (parameters `4..7` pass on the stack at `[rbp+16+8*(n-1-k)]`).
  - `repeat(count, seed, step)` keeps `[rsp]=i` and `[rsp+8]=count` on the stack, preserving nesting and zero callee-saved register pressure.
  - `rbx`, `rsi`, `r12`, `r14`, `r15` (and all of their 32/16/8-bit sub-registers) are **never emitted anywhere** in `.text`.
  - Every internal frame establishes `push rbp; mov rbp, rsp` and exits via `clc; leave; ret` (or shared `stc; leave; ret` fault stubs), guaranteeing clean stack unwinding on faults at any expression or loop depth.
- **Read-only `r13`:** Inside compiled frames, `r13` appears exclusively in `mov eax, DWORD PTR [r13+0x4]`, `cmp eax, DWORD PTR [r13+0x4]`, and `movzx eax, BYTE PTR [r13+rax*1+0x8]`.
- **Optimizations preserved:** Straight-line fuel coalescing, hoisted arm-entry fuel on `if eq/lt(atom, atom)`, compare-to-branch fusion, dead function elimination, atom-arg leaf inlining, 1-arg call-free helper inlining, `repeat` step inlining, and constant-divisor strength reduction (`div(x, 1)`, exact signed shift-bias `div(x, 2^k)`, and signed multiply-high magic `0x66666667` for `div(x, 10)` -> **zero `idiv` on both JSON and Parcel**).

### PE/COFF `.obj` Layout

- **COFF File Header (`20` bytes):** `Machine = 0x8664` (`IMAGE_FILE_MACHINE_AMD64`), `NumberOfSections = 1`, `TimeDateStamp = 0` (deterministic), `PointerToSymbolTable = align4(60 + textSize)`, `NumberOfSymbols = 2`, `SizeOfOptionalHeader = 0`, `Characteristics = 0`.
- **Section Header `.text` (`40` bytes):** `PointerToRawData = 60`, `SizeOfRawData = textSize`, `PointerToRelocations = 0`, `NumberOfRelocations = 0`, `Characteristics = 0x60500020` (`CNT_CODE | ALIGN_16BYTES | MEM_EXECUTE | MEM_READ`).
- **Symbol Table (`36` bytes):** static section symbol `.text` + external function symbol `runelle_bytes` (`Type = 0x20`, `StorageClass = 2`, string table offset `4`).
- **String Table (`18` bytes):** `uint32(18)` + `"runelle_bytes\0"`.

## Emitted PE/COFF `.obj` Sizes & Verification Matrix

Verified by `node --test bootstrap/linux/x64/runellec-win64.test.js` (`7/7` tests pass: `22` PE/COFF `.obj` targets verified by `validateCoff`, `assertReadOnlyR13Win64`, GNU binutils 2.42 `objdump -f -h -t -r -d -M intel`, and `1,245` vectors executed through the offline MS-ABI canary harness with 100% exact value + exact remaining fuel parity against `profilePure`):

| Target | `.obj` (B) | `.text` (B) | JS Ref `.text` (B) | `idiv` | `r13` reads | Relocs | Vectors | `.obj` SHA-256 (prefix) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `json` (`stdlib/json.runelle`) | `11,338` | `11,222` | `26,721` | `0` | `5` | `0` | `152/152` | `e5be1bc7401e` |
| `parcel` (`SYNTHETIC_PARCEL`) | `898` | `783` | `1,062` | `0` | `9` | `0` | `1,045/1,045` | `92490377f8d5` |
| `csv` (`stdlib/csv.runelle`) | `1,702` | `1,588` | `3,324` | `0` | `5` | `0` | `6/6` | `fcb2f4ca7d73` |
| `utf8` (`stdlib/utf8.runelle`) | `1,630` | `1,516` | `3,645` | `0` | `5` | `0` | `6/6` | `57e79d0d6002` |
| `bounds` (`stdlib/bounds.runelle`) | `650` | `535` | `1,255` | `0` | `4` | `0` | `3/3` | `1cea9d1652c3` |
| `scalar` (`stdlib/scalar.runelle`) | `870` | `753` | `1,550` | `1` | `14` | `0` | `3/3` | `a36499b180d7` |
| `ascii` (`stdlib/ascii.runelle`) | `1,306` | `1,189` | `2,008` | `0` | `8` | `0` | `7/7` | `0db37f2f6e04` |
| `decimal` (`stdlib/decimal.runelle`) | `994` | `879` | `1,593` | `0` | `7` | `0` | `4/4` | `a8b505a2dc92` |
| `geis` (spell-syntax guard) | `354` | `239` | — | `0` | `2` | `0` | `2/2` | `356b90b94d7d` |
| `fault-bounds-neg` | `290` | `173` | `218` | `0` | `2` | `0` | `1/1` | `b7a1b9b75878` |
| `fault-bounds-at-len` | `286` | `172` | `234` | `0` | `3` | `0` | `1/1` | `6d3a152c31a7` |
| `fault-bounds-empty` | `286` | `170` | `218` | `0` | `2` | `0` | `1/1` | `6b8a9462c98b` |
| `fault-bounds-before-div0` | `442` | `327` | `501` | `1` | `4` | `0` | `1/1` | `14eb9ee53cb8` |
| `fault-div0-before-bounds` | `442` | `327` | `501` | `1` | `4` | `0` | `1/1` | `e915628babca` |
| `fault-overflow-before-bounds` | `394` | `279` | `435` | `0` | `4` | `0` | `1/1` | `e33a7d3ca387` |
| `fault-div-intmin-neg1` | `346` | `232` | `327` | `1` | `2` | `0` | `1/1` | `5d076ff39ca7` |
| `fault-selected-arm-no-bounds` | `326` | `211` | `345` | `0` | `3` | `0` | `1/1` | `09429401e2de` |
| `fault-repeat-bad-count-neg` | `422` | `308` | `382` | `0` | `4` | `0` | `1/1` | `738108b8ced9` |
| `fault-repeat-bad-count-over` | `422` | `308` | `382` | `0` | `4` | `0` | `1/1` | `1eeb5bbaadfa` |
| `fault-unsigned-byte-255` | `334` | `220` | `317` | `0` | `4` | `0` | `1/1` | `c270ae65310b` |

Plus `2` ABI stress targets (`extra-abi` covering 5-parameter stack passing, nested `repeat`, signed negative `emdiv`, and RHS fault unwinding; `mindiv` covering `INT32_MIN` constant division with zero `idiv`; `6/6` vectors), `3` COFF tamper-rejection tests, and `2` malformed-source rejection tests (exit `2`).

## Running Verification

```sh
node --test bootstrap/linux/x64/runellec-win64.test.js
```
