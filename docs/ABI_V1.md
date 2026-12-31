# Runelle Native Binary ABI v1.0 Specification

- **Document ID:** `RUNELLE-ABI-1.0-FROZEN`
- **ABI Version:** `1.0.0`
- **Machine-Readable Lockfile:** [`docs/abi-v1-manifest.json`](abi-v1-manifest.json)
- **Language Spec Companion:** [`docs/SPEC_V1_FREEZE.md`](SPEC_V1_FREEZE.md)
- **Conformance Suite:** [`tests/spec-abi-v1.test.js`](../tests/spec-abi-v1.test.js)

This specification freezes the exact binary interfaces emitted and consumed by Runelle's verified standalone native compilers, cross-platform emitters, runtime shims, SIMD kernels, and CUDA host-oracle harnesses. Every register assignment, byte offset, fault discriminant, and object-file header field below matches the repository's verified implementations directly.

---

## 1. Mode B Owned Version-1 `Bytes` Snapshot Frame Layout

All Mode B native targets (`linux-x64`, `win64-coff`, `arm64-macho`, `arm64-elf`) and direct WebAssembly (`wasm32-unknown-unknown`) read byte input exclusively from an immutable, caller-owned **264-byte Version-1 snapshot frame** (`compiler/experimental/module-bytes/frame.js`):

| Byte Range | Offset | Size (B) | Type (Little-Endian) | Field | Normative Constraint |
| --- | ---: | ---: | --- | --- | --- |
| `[0..4)` | `+0x00` | `4` | `uint32_t` | `version` | MUST equal `1` (`0x00000001`). Any other value is rejected (`InvalidBytesFrame`). |
| `[4..8)` | `+0x04` | `4` | `int32_t` | `length` | `-1` = missing input (host validation rejects `MissingInput` before calling native code); `0..256` = valid payload length. |
| `[8..264)` | `+0x08` | `256` | `uint8_t[256]` | `data` | Payload bytes in `[8 .. 8 + length)`. Trailing padding bytes `[8 + max(0, length) .. 264)` MUST be `0x00`. |

- **Total Size:** `FRAME_BYTES = 8 + 256 = 264` bytes (`HEADER = 8`, `MAX_BYTES = 256`).
- **Hardware Read-Only Enforcement:** Native host drivers (`tools/runelle-native.js`, `bootstrap/linux/x64/modeb-entry.c`, verification harnesses) allocate a dedicated 4096-byte page via `mmap`, populate the 264-byte frame, and call `mprotect(page, 4096, PROT_READ)` prior to invoking `runelle_bytes`. Any accidental write by compiled code triggers hardware `SIGSEGV`.

---

## 2. Mode B Public C ABI & Result/Fault Envelope

All three native architectures implement the exact same C prototype:

```c
#include <stdint.h>

typedef struct {
  int64_t  result;    /* sign-extended i32/bool (0 or 1), OR fault code 0x80000000..0x80000003 */
  uint64_t remaining; /* remaining fuel in 0..10000 */
} runelle_observation;

runelle_observation runelle_bytes(uint32_t fuel, const uint8_t *frame);
```

### 2.1 `result` Value & Fault Discrimination

Because every valid `Int` result is sign-extended from 32-bit signed `[-2147483648, 2147483647]` into 64-bit `int64_t`, and every valid `Bool` is `0` (`false`) or `1` (`true`), all positive 64-bit integers `>= 0x80000000` (`2147483648`) are strictly disjoint from valid return values and encode faults unambiguously:

| Condition | Canonical Fault Code | `observation.result` (Hex) | `observation.result` (Dec) | `observation.remaining` |
| --- | ---: | --- | ---: | --- |
| Success (`Int`) | `0` (`Ok`) | `0xffffffff80000000..0x000000007fffffff` | `-2147483648..2147483647` | Exact remaining fuel (`0..10000`) |
| Success (`Bool`) | `0` (`Ok`) | `0x0000000000000000` or `0x0000000000000001` | `0` or `1` | Exact remaining fuel (`0..10000`) |
| Arithmetic overflow | `1` (`Overflow`) | `0x0000000080000000` | `2147483648` | Preserved after faulting op charge |
| Division by zero | `2` (`Division`) | `0x0000000080000001` | `2147483649` | Preserved after faulting op charge |
| Fuel exhaustion / `fuel > 10000` | `3` (`Limit`) | `0x0000000080000002` | `2147483650` | `0` |
| Invalid `repeat` count (`< 0` or `> 10000`) or Mode B `geis` trap | `3` (`Limit`) | `0x0000000080000002` | `2147483650` | **Preserved** (`preserveFuel`) |
| Out-of-bounds byte read (`idx < 0` or `idx >= len`) | `4` (`Bounds`) | `0x0000000080000003` | `2147483651` | Preserved after `byte` node & index eval |

- **Outer Fuel Bound Guard:** If entry receives unsigned `fuel > 10000u`, the outer trampoline MUST immediately set remaining fuel to `0` and return `{ result = 0x80000002, remaining = 0 }` without executing any user frame.

---

## 3. Architecture 1: Linux x86-64 System V ABI (`linux-x64`)

Authoritative sources: `compiler/experimental/module-bytes/linux-x64.js`, `linux-x64-opt-v3.js`, `linux-object-check.js`, and `bootstrap/linux/x64/runellec.runelle`.

### 3.1 Register & Stack Contract

| ABI Property | Specification |
| --- | --- |
| Calling convention | System V AMD64 LP64 |
| Entry arguments | `edi` (`rdi` low 32) = `uint32_t fuel`; `rsi` = `const uint8_t *frame` |
| Return registers | `rax` = `observation.result` (`cdqe` on success, zero-extended `0x80000000..0x80000003` on fault); `rdx` = `observation.remaining` (`mov edx, edi`) |
| Internal fuel register | `edi` (remaining fuel `0..10000`, decremented with unsigned borrow check `sub edi, k; jb limit`) |
| Immutable frame register | `r13` (callee-saved, initialized once from `rsi` in outer trampoline) |
| Callee-saved preservation | `rbp` and `r13` always saved/restored (`[rbp-0x8]` for `r13`); base emitter never touches `rbx`, `r12`, `r14`, `r15`; optimizing emitters (`opt-v3`, `runellec3`) save/restore only the subset of `{rbx, r12, r14, r15}` actually used |
| Internal fault channel | x86 Carry Flag `CF`: `clc; leave; ret` (`f8 c9 c3`) on ok, `stc; leave; ret` (`f9 c9 c3`) on fault; callers check `jc` / `jb` (`0f 82`) |
| Internal argument passing | Base (`linux-x64.js`): stack args at `[rbp + 16 + 8*k]` (`disp8` for `k <= 13`, `disp32` for `k >= 14`). `opt-v3` `regArgs`: params `0..4` in `esi, edx, r8d, r9d, r10d`, params `5+` on stack |
| Stack alignment & red zone | Strictly 16-byte aligned before every `call` (`rsp % 16 == 8` at callee entry); frame sizes rounded up to multiples of 16 bytes; red zone NOT relied upon across calls or traps |

### 3.2 Mandatory Read-Only `r13` Invariant (`assertReadOnlyR13`)

Verified statically on Intel disassembly (`objdump -d -M intel`) by `compiler/experimental/module-bytes/linux-object-check.js`:

1. **Prologue save (exactly 1):** `mov QWORD PTR [rbp-0x8],r13` (`4c 89 6d f8`)
2. **Frame bind (exactly 1):** `mov r13,rsi` (`49 89 f5`)
3. **Epilogue restore (exactly 1):** `mov r13,QWORD PTR [rbp-0x8]` (`4c 8b 6d f8`)
4. **Permitted frame reads (read-only source operand ONLY):**
   - `mov eax,DWORD PTR [r13+0x4]` (`41 8b 45 04`) — load `frame.length`
   - `cmp eax,DWORD PTR [r13+0x4]` (`41 3b 45 04`) — bounds check against `frame.length`
   - `movzx eax,BYTE PTR [r13+rax*1+0x8]` (`41 0f b6 44 05 08`) — zero-extended byte read `frame.data[eax]`
5. **Zero writes** to `[r13...]` and zero arithmetic mutations of `r13` anywhere in `.text`.

### 3.3 Non-Debug Linux x86-64 ELF64 `.o` Container (`validateElf`)

Non-debug `.o` objects emitted by `linux-x64.js`, `linux-x64-opt-v3.js`, and `runellec3` Mode B follow an exact, deterministic 5-section zero-relocation ELF64 layout:

| Structure / Field | Exact Value | Notes |
| --- | --- | --- |
| ELF Header (`0..64`) | `\x7fELF`, `ELFCLASS64 (2)`, `ELFDATA2LSB (1)`, `EV_CURRENT (1)`, `ET_REL (1)`, `EM_X86_64 (62)` | `e_shoff = 64`, `e_ehsize = 64`, `e_shentsize = 64`, `e_shnum = 5`, `e_shstrndx = 3` |
| Section `[0]` | `SHT_NULL` (`0`) | 64 zero bytes |
| Section `[1]` `.text` | `SHT_PROGBITS (1)`, `SHF_ALLOC \| SHF_EXECINSTR (6)` | `sh_offset = 496`, `sh_addralign = 16`, `sh_size <= 65,536` (default) or `<= 262,144` (extended) |
| Section `[2]` `.symtab` | `SHT_SYMTAB (2)`, `sh_flags = 0` | `sh_offset = 384`, `sh_size = 48` (2 × 24 B), `sh_link = 3`, `sh_info = 1`, `sh_addralign = 8`, `sh_entsize = 24` |
| Section `[3]` `.strtab` | `SHT_STRTAB (3)`, `sh_flags = 0` | `sh_offset = 432`, content `\0.text\0.symtab\0.strtab\0.note.GNU-stack\0runelle_bytes\0` (`53` B, zero-padded to `496`) |
| Section `[4]` `.note.GNU-stack` | `SHT_PROGBITS (1)`, `sh_flags = 0` | `sh_offset = 496`, `sh_size = 0`, `sh_addralign = 1` -> enforces non-executable `GNU_STACK RW` |
| Symbol `[1]` | `runelle_bytes` | `st_info = 0x12` (`STB_GLOBAL \| STT_FUNC`), `st_shndx = 1`, `st_value = 0`, `st_size = text.length` |
| Relocations | **`0`** (zero `.rela.*` sections) | PIC jump tables (in `opt-v3` and `runellec3`) reside after `codeEnd` inside `.text` using RIP-relative `lea`/`sub rcx, rax; jmp rcx` |

Linked standalone Linux executables MUST satisfy: `NEEDED: [libc.so.6]` only, `GNU_STACK` permission `RW` (never `RWE`), zero `TEXTREL`/`RPATH`/`RUNPATH`, and zero `RWE` `LOAD` segments.

*(Note: Optional additive `--debug` DWARF v4 builds may append `.debug_*` and `.rela.debug_*` sections; non-debug emission MUST remain strictly zero-relocation and bit-identical.)*

---

## 4. Architecture 2: Windows x64 Microsoft x64 ABI (`win64-coff`)

Authoritative sources: `compiler/experimental/module-bytes/win64-x64.js` and `bootstrap/linux/x64/runellec-win64.runelle` (`WIN64_SELFHOST.md`).

### 4.1 Register, `sret`, & Shadow-Space Contract

Under the Microsoft x64 ABI, the 16-byte `runelle_observation` struct exceeds 8 bytes and is returned via a hidden first pointer argument (`sret`) in `rcx`:

| ABI Property | Specification |
| --- | --- |
| Calling convention | Microsoft x64 (`pe-x86-64`) |
| Entry arguments | `rcx` = hidden `runelle_observation *out` (`sret`); `edx` = `uint32_t fuel`; `r8` = `const uint8_t *frame` (`r9` unused at public entry) |
| Return protocol | Writes `[rcx + 0] = rax` (`result`), `[rcx + 8] = rdx` (`remaining`), and returns `rax = rcx` (`sret` pointer) |
| Outer trampoline frame | `push rbp; mov rbp, rsp; sub rsp, 0x40` (`48 83 ec 40`): 64-byte 16-byte-aligned frame reserving `[rbp-0x08]` (`r13`), `[rbp-0x10]` (`rdi`), `[rbp-0x18]` (`rcx`), and `32`-byte MS x64 shadow space (`[rsp+0..31]`) |
| Internal fuel & frame regs | `edi` = remaining fuel (copied from `edx`); `r13` = immutable read-only frame pointer (copied once via `mov r13, r8`) |
| Non-volatile preservation | Unconditionally saves/restores `rbp`, `r13`, `rdi` (and `rcx`). **NEVER emits or clobbers** MS x64 non-volatile registers `rbx`, `rsi`, `r12`, `r14`, `r15` (verified by `assertReadOnlyR13Win64`) |
| Internal arg passing | `win64-x64.js`: stack args at `[rbp + 16 + 8*k]` (`disp8` for `k <= 13`, `disp32` for `k >= 14`). `runellec-win64.runelle`: volatile `r8d, r9d, r10d, r11d` for params `0..3` and stack `[rbp + 16 + 8*(n-1-k)]` for params `4..7` |
| Read-only `r13` invariant | Verified by `assertReadOnlyR13Win64`: `1` `sub rsp, 0x40`, `1` save/restore each for `r13`/`rdi`/`rcx`, `1` `mov r13, r8`, zero references to `rbx`/`rsi`/`r12`/`r14`/`r15`, and all other `r13` instructions strictly match `mov eax, [r13+0x4]`, `cmp eax, [r13+0x4]`, or `movzx eax, BYTE PTR [r13+rax*1+0x8]` |

### 4.2 Windows x64 PE/COFF `.obj` Container (`validateCoff`)

| Structure | Offset | Size (B) | Exact Fields |
| --- | ---: | ---: | --- |
| COFF File Header | `0` | `20` | `Machine = 0x8664` (`IMAGE_FILE_MACHINE_AMD64`), `NumberOfSections = 1`, `TimeDateStamp = 0` (deterministic), `PointerToSymbolTable = align4(60 + textSize)`, `NumberOfSymbols = 2`, `SizeOfOptionalHeader = 0`, `Characteristics = 0` |
| Section Header `.text` | `20` | `40` | `Name = ".text\0\0\0"`, `SizeOfRawData = textSize`, `PointerToRawData = 60`, `PointerToRelocations = 0`, `NumberOfRelocations = 0`, `Characteristics = 0x60500020` (`CNT_CODE \| ALIGN_16BYTES \| MEM_EXECUTE \| MEM_READ`) |
| Raw `.text` bytes | `60` | `textSize` | Zero-padded to 4-byte boundary before symbol table |
| Symbol `[0]` (`.text`) | `symOffset` | `18` | `Name = ".text"`, `Value = 0`, `SectionNumber = 1`, `Type = 0`, `StorageClass = 3` (`STATIC`), `NumberOfAuxSymbols = 0` |
| Symbol `[1]` (`runelle_bytes`) | `symOffset + 18` | `18` | `Zeroes = 0`, `Offset = 4`, `Value = 0`, `SectionNumber = 1`, `Type = 0x20` (`DTYPE_FUNCTION`), `StorageClass = 2` (`EXTERNAL`), `NumberOfAuxSymbols = 0` |
| String Table | `symOffset + 36` | `18` | `uint32(18)` followed by `"runelle_bytes\0"` |
| Relocations | — | **`0`** | Zero relocation records |

---

## 5. Architecture 3: ARM64 / AArch64 AAPCS64 & Darwin (`arm64-macho`, `arm64-elf`)

Authoritative sources: `compiler/experimental/module-bytes/arm64-target.js`, `arm64-decode.js`, and `bootstrap/linux/x64/runellec-arm64.runelle` (`ARM64_SELFHOST.md`).

### 5.1 Register & Stack Contract

| ABI Property | Specification |
| --- | --- |
| Calling convention | AAPCS64 / Apple AAPCS64 LP64 |
| Entry arguments | `w0` (`x0` low 32) = `uint32_t fuel`; `x1` = `const uint8_t *frame` |
| Return registers | 16-byte `runelle_observation` returned directly in `x0:x1`: `x0` = sign-extended `Int`/`Bool` (`sxtw x0, w0`) or zero-extended fault `0x80000000..0x80000003`; `x1` = zero-extended remaining fuel (`mov w1, w19`) |
| Internal fuel register | `w19` (`x19`, callee-saved) — initialized from `w0`; decremented via `subs w19, w19, #cost; b.lo limit` |
| Immutable frame register | `x20` (callee-saved) — initialized once from `x1`, NEVER modified, NEVER written to. Length read via `ldr w*, [x20, #4]`; byte read via `add x9, x20, #8; ldrb w0, [x9, x0]` |
| Internal fault flag | `w2` (`0` = ok, `1` = fault), checked after `bl` via `cbnz w2, fault_done` |
| Callee-saved & reserved regs | Outer trampoline saves/restores `x29` (`FP`), `x30` (`LR`), `x19`, `x20` (`stp x29, x30, [sp, #-32]!; mov x29, sp; stp x19, x20, [x29, #16]`). **`x18` (Darwin platform-reserved) and `x21..x28` are NEVER touched** |
| Stack alignment & slots | `sp` strictly 16-byte aligned at every memory access, push, `bl`, and unwind (`mov sp, x29; ldp x29, x30, [sp], #16; ret`). Local slots at `[x29 - 4*(slot+1)]` (`LDUR`/`STUR` for slots `0..63`; `SUB x9, x29, #disp; LDR/STR` for slots `64..255`). Internal stack params at `[x29 + 16 + 8*k]` |

### 5.2 Mach-O 64-Bit `arm64` `.o` Container (`validateArm64MachO`)

| Structure | Offset | Size (B) | Exact Fields |
| --- | ---: | ---: | --- |
| `mach_header_64` | `0` | `32` | `magic = 0xfeedfacf` (`MH_MAGIC_64`), `cputype = 0x0100000c` (`CPU_TYPE_ARM64`), `cpusubtype = 0` (`CPU_SUBTYPE_ARM64_ALL`), `filetype = 1` (`MH_OBJECT`), `ncmds = 2`, `sizeofcmds = 176`, `flags = 0x00002000` (`MH_SUBSECTIONS_VIA_SYMBOLS`) |
| `LC_SEGMENT_64` | `32` | `72` | `cmd = 0x19`, `cmdsize = 152`, `segname = ""`, `fileoff = 208`, `filesize = textSize`, `maxprot = 7 (rwx)`, `initprot = 5 (rx)`, `nsects = 1` |
| `section_64` (`__TEXT,__text`) | `104` | `80` | `sectname = "__text"`, `segname = "__TEXT"`, `size = textSize`, `offset = 208`, `align = 2` (`2^2 = 4`), `reloff = 0`, `nreloc = 0`, `flags = 0x80000400` (`S_ATTR_PURE_INSTRUCTIONS \| S_ATTR_SOME_INSTRUCTIONS`) |
| `LC_SYMTAB` | `184` | `24` | `cmd = 0x02`, `cmdsize = 24`, `symoff = align8(208 + textSize)`, `nsyms = 1`, `stroff = symoff + 16`, `strsize = align8(16)` |
| Raw `__text` bytes | `208` | `textSize` | 32-bit LE AArch64 instructions (`textSize % 4 == 0`), **bit-identical** to `arm64-elf` `.text` |
| `nlist_64` + string table | `symoff` | `16 + strsize` | Symbol `_runelle_bytes` (Darwin leading underscore): `n_strx = 1`, `n_type = 0x0f` (`N_SECT \| N_EXT`), `n_sect = 1`, `n_value = 0` |
| Relocations | — | **`0`** | `nreloc == 0` |

### 5.3 ELF64 AArch64 `.o` Container (`validateArm64Elf`)

Identical 5-section zero-relocation ELF64 layout to Linux x86-64 (Section 3.3) with the exact AArch64 adjustments:
- `e_machine = 183` (`EM_AARCH64`).
- `.text` `sh_addralign = 4`, `sh_size % 4 == 0`, wrapping **bit-identical** AArch64 instructions to Mach-O.
- Exported global function symbol: `runelle_bytes` (no leading underscore), `st_info = 0x12`, `st_shndx = 1`.
- `.note.GNU-stack` (`sh_flags = 0`, non-executable stack), **0 relocations**.

---

## 6. Mode B Direct WebAssembly ABI (`wasm32-unknown-unknown`)

Authoritative source: `compiler/experimental/module-bytes/wasm.js`.

- **Zero imports**, zero mutable globals, zero memory store instructions, zero tables, zero indirect calls.
- **Exports:** exactly `memory` (1 linear page min=1, max=1 holding the 264-byte Version-1 snapshot frame at byte offset `0`) and `observe(fuel: i32) -> i64`.
- **Packed `i64` Return Envelope:** `packed = (raw << 16) | (remaining & 0xffff)`:
  - `raw = packed >> 16n` (signed arithmetic shift right: signed `Int32` on success, or `2147483648..2147483651` on fault).
  - `remaining = Number(packed & 65535n)` (`0..10000`).
- **Size Limits:** `MAX_WASM = 65,536` bytes (default), `MAX_WASM_EXTENDED = 262,144` bytes (extended).

---

## 7. Mode A `_blobcode` & Bootstrap Runtime ABI

Authoritative sources: `bootstrap/darwin/runtime.c`, `bootstrap/darwin/entry.S`, `bootstrap/linux/x64/repro-check.js`, and `bootstrap/linux/x64/runellec.runelle`.

### 7.1 Runtime C Service Symbols (`runtime.c`)

Static cell arena: `static int32_t cells[1048576]` (`4 MiB` zero-initialized BSS; `count = 1,048,576`).

| Symbol | C Signature | Semantics & Exit Codes |
| --- | --- | --- |
| `runelle_start` | `extern _Noreturn void runelle_start(void);` | Defined in `entry.S`. `main()` installs `signal(SIGPIPE, SIG_IGN)` (exits `3` on `SIG_ERR`), then calls `runelle_start()`. |
| `runelle_read` | `int32_t runelle_read(void);` | Reads 1 byte from `STDIN_FILENO` (retrying `EINTR`); returns `0..255`, `-1` on EOF, or `_exit(3)` on read error. |
| `runelle_write` | `int32_t runelle_write(uint32_t value);` | If `value > 255` -> `_exit(2)`. Writes 1 byte to `STDOUT_FILENO`; `_exit(3)` on write error; returns `0`. |
| `runelle_get` | `int32_t runelle_get(uint32_t index);` | If `index >= 1048576` -> `_exit(2)`. Returns `cells[index]`. |
| `runelle_put` | `int32_t runelle_put(uint32_t index, int32_t value);` | If `index >= 1048576` -> `_exit(2)`. Stores `cells[index] = value`; returns `0`. |
| `runelle_abort` | `_Noreturn void runelle_abort(int32_t status);` | Immediately invokes `_exit(status ? status : 1)` (`abort(0)` normalizes to exit `1`). |

### 7.2 Entry & Service-Table Dispatch (`entry.S` & `_blobcode`)

- **Blob Object Format (Mode A):** Zero-relocation ELF64 `.o` exporting global symbol `_blobcode` inside section `.runelle` (`SHT_PROGBITS`, `SHF_ALLOC | SHF_EXECINSTR`), plus `.note.GNU-stack` (`flags = 0`, `GNU_STACK RW`).
- **Service Table (`Lservices`):** 5 contiguous 8-byte function pointers in fixed index order:

| Offset | Index | Service Bridge | C Target |
| ---: | ---: | --- | --- |
| `+0x00` | `0` | `Lread` | `runelle_read` |
| `+0x08` | `1` | `Lwrite` | `runelle_write` |
| `+0x10` | `2` | `Lget` | `runelle_get` |
| `+0x18` | `3` | `Lput` | `runelle_put` |
| `+0x20` | `4` | `Labort` | `runelle_abort` |

- **Linux x86-64 `entry.S` Dispatch:**
  - `subq $8, %rsp` aligns stack; `leaq Lservices(%rip), %r15` binds service table pointer in `r15`; `callq _blobcode`; `movl %eax, %edi; callq _exit; ud2`.
  - Blob passes service arguments in `ecx` (arg 0) and `edx` (arg 1). The `bridge` trampoline establishes a frame (`push rbp; mov rbp, rsp; andq $-16, %rsp`), moves `ecx -> edi` and `edx -> esi`, calls the SysV C target, and returns via `leave; retq`.
  - Returning service calls preserve the call-depth guard register `r14` via `push r14; call [r15+off]; pop r14`.
- **Darwin ARM64 `entry.S` Dispatch:** Loads `Lservices` into `x28`, calls `bl _blobcode`, then `bl __exit`.
- **Mode A / `#219` Exit Codes:**
  - `0`: Normal termination (`return 0` from `main`).
  - `1`: `runelle_abort(0)` non-zero normalization (`status ? status : 1`).
  - `2`: Runtime cell OOB (`index >= 1048576`), `write(v > 255)`, `geis` guard failure, explicit `abort(2)`, or compiler static/syntax/limit rejection.
  - `3`: Checked signed `Int32` arithmetic overflow trap, I/O read/write error, or `SIGPIPE` setup error.
  - `5`: `#219` active call depth exceeded (`r14d = 512` calls, attempt `513` aborts with `5`).
  - `6`: Optional `#219` `while` loop iteration budget exhausted (`r13d` underflow).

---

## 8. AVX2 SIMD Kernel ABI (`x86-64` SysV)

Authoritative sources: `compiler/experimental/simd-x64/kernels.js`, `elf.js`, and `bootstrap/linux/x64/runellec-simd.runelle` (`SIMD_SELFHOST.md`).

Both the JS reference emitter (`buildSimdElf()`) and the 100% self-hosted Runelle assembler (`runellec-simd.runelle`) emit **bit-identical** zero-relocation Linux x86-64 ELF64 `.o` objects (`2,114` bytes total, `.text = 1,474` bytes, zero `.rodata`, `.note.GNU-stack` `RW`, SHA-256 `3900b11e40054fa5af3ab7189c95fcf62f73b81025e3bfddb41a6840bf4136e8`).

### 8.1 Canonical Exported Symbols & C Prototypes

All 4 kernels are pure leaf SysV AMD64 functions returning `runelle_observation { int64_t value; uint64_t fuel; }` directly in `rax:rdx`:

| Exported Symbol | `.text` Offset | Size (B) | `vzeroupper` Sites | SysV C Prototype & Argument Registers |
| --- | ---: | ---: | ---: | --- |
| `checked_add_i32_avx2` | `0` | `232` | `1` | `obs checked_add_i32_avx2(int32_t *out /*rdi*/, const int32_t *a /*rsi*/, const int32_t *b /*rdx*/, uint64_t n /*rcx*/, uint64_t fuel /*r8*/)` |
| `checked_sum_i32_avx2` | `240` | `378` | `3` | `obs checked_sum_i32_avx2(const int32_t *a /*rdi*/, uint64_t n /*rsi*/, uint64_t fuel /*rdx*/)` |
| `checked_dot_i32_avx2` | `624` | `530` | `3` | `obs checked_dot_i32_avx2(const int32_t *a /*rdi*/, const int32_t *b /*rsi*/, uint64_t n /*rdx*/, uint64_t fuel /*rcx*/)` |
| `bytes_scan_json_avx2` | `1168` | `306` | `2` | `obs bytes_scan_json_avx2(const uint8_t *buf /*rdi*/, uint64_t n /*rsi*/, uint64_t start /*rdx*/, uint64_t fuel /*rcx*/)` |
| **Total** | — | **`1,474`** | **`9`** | 16-byte symbol alignment, 5 ELF sections, `0` relocations |

### 8.2 Mandatory `vzeroupper`, Fault, & Exact Sequential Semantics

1. **Mandatory `vzeroupper` (`c5 f8 77`) Invariant:** Every control-flow path that executes any 256-bit `ymm` instruction MUST execute `vzeroupper` before `ret` or falling back to scalar/SSE execution (verified: exact total of **9** `vzeroupper` sites across the 4 kernels: `1 + 3 + 3 + 2`).
2. **Fault Codes (Identical to Mode B):**
   - `FAULT_OVERFLOW = 0x80000000` (`2147483648`): preserves remaining fuel after charging the failing element.
   - `FAULT_LIMIT = 0x80000002` (`2147483650`): zeroes remaining fuel (`rdx = 0`).
   - `FAULT_BOUNDS = 0x80000003` (`2147483651`): triggers on null pointer when `n > 0` (or `start > n` in `bytes_scan_json_avx2`), preserving remaining fuel.
3. **Exact Left-to-Right Overflow & Fuel Equivalence:**
   - `checked_add_i32_avx2`: 8-wide `vpaddd` + exact signed overflow predicate `((a ^ sum) & (b ^ sum)) < 0` tested via `vpmovmskb` & `0x88888888`; on any lane overflow, executes `vzeroupper` and scans the failing 8-lane chunk sequentially left-to-right so partial output writes and remaining fuel match scalar execution identically (`1` fuel/element).
   - `checked_sum_i32_avx2` & `checked_dot_i32_avx2`: widened `i64` SIMD accumulation (`vpmovsxdq`/`vpmuldq`/`vpaddq`) paired with exact unsigned `vpabsd`/`vpmaxud` prefix-overflow guard (`maxAbs * n <= INT32_MAX` for sum; `maxAbsA * maxAbsB * n <= INT32_MAX` for dot). Whenever the guard cannot prove zero intermediate overflow (e.g., canceling sequences like `[INT_MAX, 1, -1]`), the kernel executes `vzeroupper` and re-runs the exact left-to-right checked scalar loop (`1` fuel/element).
   - `bytes_scan_json_avx2`: 32-byte AVX2 scan matching `"` (`0x22`), `\` (`0x5c`), or signed `0x20 > b` (`b < 0x20 || b >= 0x80`) via `vpcmpeqb`/`vpcmpgtb`/`vpor`/`vpmovmskb`/`bsf`, charging `1` fuel per scanned byte up to and including the first match (returns `n` if no stop byte is found).

---

## 9. Flat-Struct SROA ABI (Mode B Extended & `runellec3`)

Authoritative sources: `compiler/experimental/module-bytes/struct-sroa.js`, `linux-x64.js`, `win64-x64.js`, `arm64-target.js`, `wasm.js`, `linux-x64-opt-v3.js`, and `bootstrap/linux/x64/runellec.runelle`.

1. **Eligibility:** Flat nominal `struct`/`form` types whose fields are exclusively scalar `Int` or `Bool` (`fields.length >= 1`). Nested aggregates, enums, collections, `Bytes`, and `String` fields fail closed (`UnsupportedData`).
2. **Declaration-Order Field Flattening:** A struct `S(f0: T0, ..., fk-1: Tk-1)` lowers to `k` contiguous scalar slots `[f0, ..., fk-1]` in exact source declaration order. Disjoint-set component analysis isolates unit-private structs that share a nominal name in unrelated modules.
3. **Parameter Flattening:** Each struct parameter at original index `p` expands in-place into `k` consecutive scalar parameter indices `[paramBases[p] .. paramBases[p] + k - 1]` (total flattened parameters capped at `maxParams = 16`).
4. **Multi-Output Internal Return ABI (`returnArity = k > 1`):**
   - Entry root MUST have `returnArity == 1` (`ScalarRoot`), so public `runelle_bytes` C ABI is unchanged.
   - **Linux x86-64 & Win64 Base (`linux-x64.js`, `win64-x64.js`):** Caller allocates `align16(4 * k)` bytes on stack for output fields, sets `r11 = rsp`, pushes `r11` as hidden `sret` pointer at stack argument slot `n` (`[rbp + 16 + 8*n]` inside callee), pushes flattened scalar args `n-1..0`, calls callee; callee stores `int32_t` field `j` to `[r11 + 4*j]` for `j = 0..k-1`.
   - **ARM64 (`arm64-target.js`):** Caller allocates `total = argsBytes + bufBytes` (16-byte aligned), computes `x9 = sp + argsBytes`, stores scalar args `0..n-1` at `[sp + 8*i]` and `sret` `x9` at `[sp + 8*n]` (`[x29 + 16 + 8*n]` inside callee); callee loads `x9` from `[x29 + 16 + 8*n]` and stores `w0` to `[x9 + 4*j]` for `j = 0..k-1`.
   - **Optimizing x86-64 (`opt-v3` `multiSroaOpt`, `runellec3`):** May inline multi-output callees and `repeat` loops directly into scalar registers/slots using parallel moves while preserving exact field order, fault precedence, and remaining fuel.
   - **Direct WebAssembly (`wasm.js`):** Emits native Wasm multi-value signatures `(i32...) -> (i64_packed_status_fuel, i32_f0, ..., i32_fk-1)` with zero memory stores.
5. **Exact SROA Fuel Mapping:**
   - `construct`: `1` visit before evaluating field expressions left-to-right.
   - `.field`: `1` visit before evaluating receiver.
   - Whole struct parameter read: `1` visit total (`charge(1)` + `k` zero-cost `param` loads).
   - Direct `param.field` projection: `2` visits (`charge(1)` + single `param` load with `cost = 1`).

---

## 10. CUDA Checked Kernel ABI & Host-Oracle Attestation

Authoritative sources: `compiler/cuda-add/` (frozen baseline), `compiler/cuda-kit/oracle.h`, `compiler/cuda-kit/index.js`, and `compiler/cuda-kit/bench-rtx5080.js`.

### 10.1 Per-Lane Output Structs & `Status` Enum (`oracle.h`)

Every CUDA kernel writes an explicit 16-byte aligned per-lane output struct (`static_assert(sizeof == 16)`) initialized to `STATUS_UNWRITTEN = 0` so unwritten threads can never masquerade as a valid `0` result:

```cpp
struct LaneI32 {
  int32_t value;       /* offset 0:  checked i32 output */
  int32_t status;      /* offset 4:  Status enum (0..9) */
  int32_t fault_index; /* offset 8:  first failing k/lane index (-1 if ok) */
  int32_t pad;         /* offset 12: zero padding */
};

struct LaneF32 {
  uint32_t bits;       /* offset 0:  IEEE 754 binary32 bits (+0.0 canonicalized) */
  int32_t  status;     /* offset 4:  Status enum (0..9) */
  int32_t  fault_index;/* offset 8:  first failing k/lane index (-1 if ok) */
  int32_t  pad;        /* offset 12: zero padding */
};

struct MatmulShape {
  int32_t batches;     /* offset 0 */
  int32_t m;           /* offset 4 */
  int32_t k;           /* offset 8 */
  int32_t n;           /* offset 12 */
};
```

| `Status` Enumerator | Value | Meaning |
| --- | ---: | --- |
| `STATUS_UNWRITTEN` | `0` | Sentinel detecting missing thread write |
| `STATUS_OK` | `1` | Lane succeeded with exact checked value |
| `STATUS_OVERFLOW` | `2` | Signed 32-bit integer overflow (zero wraparound) |
| `STATUS_FLOAT_NAN` | `3` | IEEE 754 NaN rejected (any sign/payload) |
| `STATUS_FLOAT_INF` | `4` | IEEE 754 ±Infinity rejected |
| `STATUS_SHAPE_MISMATCH` | `5` | Non-matching shapes or batch dims (no silent broadcast) |
| `STATUS_DIMENSION_ERROR` | `6` | Non-positive or malformed dimension |
| `STATUS_RANK_LIMIT` | `7` | Tensor rank `> 4` (`DEFAULT_MAX_RANK`) |
| `STATUS_ELEMENT_LIMIT` | `8` | Element count `> 4,096` (`DEFAULT_MAX_ELEMENTS` emitter cap) |
| `STATUS_FUEL_EXHAUSTED` | `9` | Operation count `> 1,000,000` (`DEFAULT_MAX_FUEL`) |

### 10.2 Canonical 8-Kernel Catalog & Mandatory `nvcc` Flags

1. `add_i32` (1D scalar checked `i32` add)
2. `add_i32_vec4` (128-bit `int4` vectorized checked `i32` add with warp-coalesced shared-memory transpose + scalar tail + unaligned fallback; bit-identical replay hash to `add_i32`)
3. `row_sum_i32` (strict left-to-right prefix-overflow checked `i32` row sum)
4. `dot_f32_batch` (ordered non-fused binary32 dot product: `__fmul_rn` / `__fadd_rn`, canonical `+0.0`, subnormals preserved, NaN/Inf rejected)
5. `matmul_i32` (strict non-broadcast batched `i32` matmul in deterministic `b-i-j-k` order)
6. `matmul_i32_tiled` (`16×16` shared-memory tiled `i32` matmul preserving strict `k=0..K-1` order & cross-tile canceling overflow traps; bit-identical replay hash to `matmul_i32`)
7. `matmul_f32` (strict non-broadcast ordered non-fused binary32 batched matmul)
8. `matmul_f32_tiled` (`16×16` shared-memory tiled ordered non-fused binary32 batched matmul preserving strict input NaN/Inf fault precedence over arithmetic overflow; bit-identical replay hash to `matmul_f32`)

Mandatory `nvcc` compilation flags for exact Runelle binary32 semantics:
```sh
nvcc -std=c++17 -O3 -arch=<sm_arch> --fmad=false --ftz=false --prec-div=true --prec-sqrt=true --ptxas-options=-v
```

### 10.3 Host Oracle Parity Contract & `gpuVerified` Attestation

- **Two Independent Check Implementations:** The host CPU oracle uses pre-op subtraction/division overflow checks (`checked_add_i32_sub`, `checked_mul_i32_sub`) without 64-bit widening, while device kernels use widened `int64_t` range checks (`checked_add_i32_wide`, `checked_mul_i32_wide`). Every checked implementation (`cpu-oracle`, `cpu-cpp` with `-ffp-contract=off`, `cpu-rust` with `-C overflow-checks=on`, and `cuda-checked`) MUST produce bit-identical 64-bit FNV-1a replay hashes.
- **Mandatory `gpuVerified` Boolean Attestation:** Every JSON benchmark/qualification report emitted by `compiler/cuda-kit/bench-rtx5080.js` MUST carry a boolean `gpuVerified` field:
  - `gpuVerified: false` on GPU-less hosts (where GPU runs fail closed with exit `2` and only `--host-only` CPU verification is permitted).
  - `gpuVerified: true` ONLY when real `nvcc` compilation, device allocation, H2D/D2H transfers, kernel launch, synchronization, and bit-exact device-vs-oracle parity verification actually execute and pass on NVIDIA GPU hardware.
