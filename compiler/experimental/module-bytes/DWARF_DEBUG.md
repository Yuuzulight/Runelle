# Native DWARF v4 Debug Info for Runelle Linux x86-64

Runelle's native Linux x86-64 `module-bytes` compiler (`base` and `opt-v3` / `opt-v4`) supports emitting genuine **DWARF v4** debugging information and per-function ELF64 `.symtab` symbols, enabling source-level native debugging with `gdb`, `readelf`, `objdump`, and `addr2line`.

## Design Invariants

1. **Non-debug output is 100% bit-identical:** When `--debug` / `-g` is not passed, `packElf` emits the exact 5-section, zero-relocation ELF64 object validated by `validateElf` (unchanged from `linux-x64.js` and `linux-x64-opt-v3.js`).
2. **Debug `.text` machine code is 100% bit-identical:** Passing `--debug` / `-g` does not alter emitted x86-64 instructions, fuel accounting, fault ordering, or the strict read-only `r13` invariant (`assertReadOnlyR13`). `.text` retains **zero relocations**.
3. **Non-executable stack preserved:** `.note.GNU-stack` (`SHT_PROGBITS`, `sh_flags = 0`) is always emitted so linked executables pass `cc -Wl,-z,noexecstack,--fatal-warnings` with `GNU_STACK RW`.
4. **Full dialect & multi-module support:** Works identically across standard syntax (`program`, `module`, `fn`, `struct`, `const`, `import`, `export`) and spell syntax (`system`, `domain`, `art`, `form`, `rune`, `access`, `invoke`, `generate`, contextual `geis`), including `--extended` flat-struct SROA and all 9 `stdlib/*.runelle` modules. Unlowered contract clauses (`geis`/`requires`/`ensures`) remain strictly fail-closed (`ModuleProfile`) in `module-bytes`.
5. **Zero external dependencies:** Implemented purely in Node.js (`compiler/experimental/module-bytes/dwarf-x64.js` and `tools/debugger/dwarf.js`).

---

## ELF64 Section & Relocation Contract

`buildElf64WithDwarf` emits a 12-section ELF64 relocatable object (`ET_REL`, `EM_X86_64`, little-endian):

| Index | Section | Type | Flags | `sh_link` | `sh_info` | Align | EntSize | Purpose |
|------:|---------|------|-------|-----------|-----------|------:|--------:|---------|
| 0 | *(null)* | `SHT_NULL` | 0 | 0 | 0 | 0 | 0 | Required null header |
| 1 | `.text` | `PROGBITS` | `AX` (6) | 0 | 0 | 16 | 0 | Machine code (0 relocations) |
| 2 | `.debug_info` | `PROGBITS` | 0 | 0 | 0 | 1 | 0 | DWARF v4 compilation unit & DIE tree |
| 3 | `.rela.debug_info` | `RELA` | `I` (`0x40`) | `.symtab` (9) | `.debug_info` (2) | 8 | 24 | Relocations for `.debug_info` |
| 4 | `.debug_abbrev` | `PROGBITS` | 0 | 0 | 0 | 1 | 0 | DWARF v4 abbreviation table |
| 5 | `.debug_line` | `PROGBITS` | 0 | 0 | 0 | 1 | 0 | DWARF v4 line-number program |
| 6 | `.rela.debug_line` | `RELA` | `I` (`0x40`) | `.symtab` (9) | `.debug_line` (5) | 8 | 24 | Relocation for `DW_LNE_set_address` |
| 7 | `.debug_str` | `PROGBITS` | `MS` (`0x30`) | 0 | 0 | 1 | 1 | Deduplicated NUL-terminated string pool |
| 8 | `.note.GNU-stack` | `PROGBITS` | 0 | 0 | 0 | 1 | 0 | Marks stack non-executable (`RW`) |
| 9 | `.symtab` | `SYMTAB` | 0 | `.strtab` (10) | `firstGlobalIdx` | 8 | 24 | Section + local/global `STT_FUNC` symbols |
| 10 | `.strtab` | `STRTAB` | 0 | 0 | 0 | 1 | 0 | Symbol string table |
| 11 | `.shstrtab` | `STRTAB` | 0 | 0 | 0 | 1 | 0 | Section header string table |

### `.symtab` Layout

All `STB_LOCAL` entries strictly precede `STB_GLOBAL` entries, with `.symtab.sh_info` set to the exact index of the first `STB_GLOBAL` symbol:

- `[0]` `STN_UNDEF`
- `[1..4]` `STT_SECTION` (`STB_LOCAL`) for `.text`, `.debug_abbrev`, `.debug_line`, `.debug_str`
- `[5..N-1]` `STT_FUNC` (`STB_LOCAL`) for every emitted Runelle function and `runelle_entry` with exact `st_value` (offset in `.text`) and `st_size` (frame byte size). Local binding ensures Runelle function names never collide with C runtime or `libc` symbols (`main`, `pow`, `div`, etc.) while remaining fully visible to `gdb`, `objdump`, `readelf`, and `addr2line`.
- `[N]` `STT_FUNC` (`STB_GLOBAL`) for `runelle_bytes` (`st_value = 0`, `st_size = trampolineSize`).

### Relocations (`.rela.debug_info` & `.rela.debug_line`)

Every cross-section reference uses explicit `Elf64_Rela` addends so GNU `ld` cleanly relocates and merges Runelle's DWARF v4 CU alongside GCC/Clang C objects (including `-g` drivers):

- **`R_X86_64_64` (type `1`) against `.text`:**
  - `DW_AT_low_pc` (`DW_FORM_addr`) on `DW_TAG_compile_unit`, `DW_TAG_subprogram`, and `DW_TAG_inlined_subroutine`.
  - 8-byte address payload of `DW_LNE_set_address` in `.debug_line`.
- **`R_X86_64_32` (type `10`) against `.debug_abbrev`, `.debug_line`, `.debug_str`:**
  - Compilation unit header `debug_abbrev_offset` -> `.debug_abbrev + 0`.
  - `DW_AT_stmt_list` (`DW_FORM_sec_offset`) -> `.debug_line + 0`.
  - Every `DW_FORM_strp` string attribute -> `.debug_str + strOffset`.

---

## DWARF v4 Layout

### `.debug_abbrev` & `.debug_info`

32-bit DWARF v4 compilation unit header (`unit_length: u32`, `version: u16 = 4`, `debug_abbrev_offset: u32`, `address_size: u8 = 8`), followed by the DIE tree:

- **`DW_TAG_compile_unit`:**
  - `DW_AT_producer`: `"Runelle native x64"` (`DW_FORM_strp`)
  - `DW_AT_language`: `DW_LANG_C99` (`0x000c`, `DW_FORM_data2`)
  - `DW_AT_name`: entry `.runelle` basename (`DW_FORM_strp`)
  - `DW_AT_comp_dir`: compilation directory (`DW_FORM_strp`)
  - `DW_AT_low_pc`: `.text + 0` (`DW_FORM_addr`)
  - `DW_AT_high_pc`: `text.length` (`DW_FORM_data4`, DWARF v4 offset from `low_pc`)
  - `DW_AT_stmt_list`: `.debug_line + 0` (`DW_FORM_sec_offset`)
- **`DW_TAG_base_type`:**
  - `Int`: `DW_ATE_signed` (5), `byte_size = 4`
  - `Bool`: `DW_ATE_boolean` (2), `byte_size = 4`
- **`DW_TAG_subprogram`:**
  - Emitted for `runelle_bytes` (`DW_AT_external = 1`) and every Runelle `fn`/`art` plus `runelle_entry` (`DW_AT_external = 0`) with exact `DW_AT_decl_file`, `DW_AT_decl_line`, `DW_AT_decl_column`, `DW_AT_type`, `DW_AT_low_pc`, `DW_AT_high_pc` (offset), and `DW_AT_frame_base` (`DW_OP_breg6 0` = `rbp + 0`).
  - Functions inlined away by `--opt v3` are recorded as abstract `DW_TAG_subprogram` DIEs (`DW_AT_inline = DW_INL_inlined`), while their inlined instructions retain exact original `.runelle` file/line/column rows in `.debug_line`.
- **`DW_TAG_formal_parameter`:**
  - Child DIEs for every parameter (including scalarized flat-struct fields `param_field` under `--extended` SROA) with exact `DW_AT_location`:
    - `--opt base` stack ABI: `DW_OP_fbreg (16 + 8 * idx)` (`[rbp + 16 + 8*idx]`).
    - `--opt v3` register ABI: `DW_OP_regN` (e.g., `esi` = `reg4`, `edx` = `reg1`, `r8d` = `reg8`, `r9d` = `reg9`, `r10d` = `reg10`) or `DW_OP_fbreg disp` when spilled.

### `.debug_line`

Standard DWARF v4 line-number program header (`version = 4`, `minimum_instruction_length = 1`, `maximum_operations_per_instruction = 1`, `default_is_stmt = 1`, `line_base = -5`, `line_range = 14`, `opcode_base = 13`, 12 standard opcode lengths), `include_directories`, 1-indexed `file_names` (covering entry and every imported library `.runelle` file), and state-machine opcodes:

- `DW_LNE_set_address` (relocated `.text + 0`)
- `DW_LNS_set_file`, `DW_LNS_set_column`, `DW_LNS_advance_line`, `DW_LNS_advance_pc`
- `DW_LNS_set_prologue_end` (marks the first body instruction immediately after `push rbp; mov rbp, rsp; sub rsp, fsize` so `gdb` skips prologues cleanly and unwinds full call stacks with live arguments)
- `DW_LNS_copy`
- `DW_LNE_end_sequence` (at `text.length`)

---

## CLI Usage (`tools/runelle-native.js`)

Pass `--debug` or `-g` to `build` (supports `--opt base` and `--opt v3`, with or without `--extended`):

```bash
# Build a DWARF-annotated ELF64 relocatable object (.o)
node tools/runelle-native.js build entry.runelle --lib stdlib/json.runelle --debug -o json.dbg.o

# Build and link a standalone Linux x86-64 native executable with DWARF v4 debug info
node tools/runelle-native.js build entry.runelle --lib stdlib/json.runelle -g -o json-dbg

# Build with opt-v3/v4 optimizer + DWARF v4 line/symbol info
node tools/runelle-native.js build entry.runelle --lib stdlib/json.runelle --opt v3 --debug -o json-v3-dbg

# Build a spell-syntax system/domain with flat forms
node tools/runelle-native.js build spell_main.runelle --lib arcane.runelle --extended --debug -o spell-dbg
```

---

## Native Debugging Workflow (`readelf`, `objdump`, `addr2line`, `gdb`)

### 1. Validate DWARF Sections (`readelf`)

```bash
readelf --debug-dump=info,abbrev,line json-dbg
readelf -Ws json-dbg | grep FUNC
readelf -W -l json-dbg | grep GNU_STACK   # confirms RW (non-executable)
```

### 2. Source-Interleaved Disassembly (`objdump`)

```bash
objdump -d -l -M intel json-dbg
```

### 3. Resolve Native PCs (`addr2line`)

```bash
addr2line -e json-dbg -f -p 0x740c
# step_byte at /path/to/stdlib/json.runelle:139
```

### 4. Interactive / Batch `gdb` Debugging

```bash
gdb --batch -nx \
  -ex "set pagination off" \
  -ex "break json_entry.runelle:6" \
  -ex "break step_byte" \
  -ex "run --input-text '{\"a\":1}' --fuel 10000" \
  -ex "bt" \
  -ex "info args" \
  -ex "continue" \
  -ex "bt" \
  -ex "info args" \
  -ex "delete breakpoints" \
  -ex "continue" \
  ./json-dbg
```

Example backtrace captured inside `stdlib/json.runelle`:

```text
Breakpoint 2, step_byte (state=1, b=123) at stdlib/json.runelle:139
#0  step_byte (state=1, b=123) at stdlib/json.runelle:139
#1  0x000055555555b9b6 in step (state=1, i=0) at json_entry.runelle:6
#2  0x000055555555ba6d in runelle_entry () at json_entry.runelle:8
#3  0x0000555555555280 in runelle_bytes (fuel=9985) at json_entry.runelle:8
#4  0x00005555555551fa in main ()
```

---

## Programmatic API

### `compiler/experimental/module-bytes/dwarf-x64.js`

- `encodeULEB128(n)` / `encodeSLEB128(n)` / `decodeULEB128(buf, off)` / `decodeSLEB128(buf, off)`
- `buildDebugAbbrev()`, `buildDebugLine(...)`, `buildDebugInfo(...)`, `buildDwarfSections(...)`
- `buildElf64WithDwarf({ text, symbols, dwarf, maxText })`
- `extractSourceMetadata(entrySource, libSources, fileOpts)`
- `attachSourceSpans(plan, entrySource, libSources, fileOpts)`
- `createLineCollector(sourceMeta, frames)`
- `compileLinuxModuleBytesWithDwarf(entrySource, libSources, options)`

### `tools/debugger/dwarf.js`

Pure-add bridge under `tools/debugger/` for inspecting native DWARF binaries and driving `gdb`:

- `inspectDwarfObject(target, options)` — parses ELF64 + DWARF v4 (from a `Buffer` or file path) and optionally verifies with `readelf --debug-dump=info,abbrev,line`.
- `resolveNativeAddress(target, address, options)` — resolves native PCs via `addr2line -e <bin> -f -p -i` (with pure-JS DWARF fallback for `.o` objects and in-memory buffers).
- `runGdbBatchSummary(binaryPath, { breakpoints, args, maxHits, timeoutMs })` — runs `gdb --batch`, sets file:line and/or symbol breakpoints, captures backtraces and `info args`, continues to completion, and returns structured stop records, program output, and exit code.
