# Runelle Stage-4 Pure-Runelle Native DWARF v4 Debug Info Compiler (`runellec4-dwarf.runelle`)

`bootstrap/linux/x64/stage4/runellec4-dwarf.runelle` is a **100% pure-Runelle** Linux x86-64 compiler compiled directly by Stage-4's `rc4_3` — with **zero JavaScript, zero Rust, zero LLVM, and zero GNU `as`** — that emits genuine **DWARF v4** debugging information and per-function ELF64 `.symtab` symbols directly into `.o` relocatable objects.

Linked against `runtime-stage4.o` (`cc -g -Wl,-z,noexecstack`), Stage-4 executables debug natively with GNU `readelf`, `objdump`, `addr2line`, and `gdb` — including live `bt` stack unwinding across Runelle modules and stdlib files, live `info args`, and live mutated `info locals` mid-loop.

---

## Pure-Add Deliverables

All deliverables live strictly as pure-add files under `bootstrap/linux/x64/stage4/` (`runellec4.runelle`, `runtime-stage4.c`, `stage4-build.sh`, `stdlib/*.runelle`, `compiler/experimental/module-bytes/*`, and `tools/macos/SHA256SUMS` remain untouched):

- **`bootstrap/linux/x64/stage4/runellec4-dwarf.runelle`**: Full Stage-4 systems language compiler (standard + spell-like syntax) with 1-indexed file/line tracking, parameter/local `DW_OP_fbreg` metadata, lexical block scoping, multi-file `--lib`/`--src` loading, and direct ELF64 + DWARF v4 emission. Self-hosts cleanly to a bit-identical DWARF `.o` fixed point (`rc4_dwarf_2.o === rc4_dwarf_3.o`).
- **`bootstrap/linux/x64/stage4/stage4-dwarf.test.js`**: Real end-to-end verification suite running under poisoned `PATH` (blocking `node`, `rustc`, and GNU `as`) and verifying every emitted `.o` and linked executable against real host `readelf`, `objdump`, `addr2line`, and `gdb --batch -nx`.
- **`bootstrap/linux/x64/stage4/STAGE4_DWARF.md`**: Architecture, ELF64/DWARF v4 contract, CLI reference, and debugging guide.

---

## ELF64 Section & Relocation Layout

`rc4_dwarf` emits a 13-section (or 14-section when `.rela.text` is needed) ELF64 relocatable object (`ET_REL`, `EM_X86_64`, little-endian):

| Index | Section | Type | Flags | `sh_link` | `sh_info` | Align | EntSize | Purpose |
|------:|---------|------|-------|-----------|-----------|------:|--------:|---------|
| 0 | *(null)* | `SHT_NULL` | 0 | 0 | 0 | 0 | 0 | Required null header |
| 1 | `.text` | `PROGBITS` | `AX` (6) | 0 | 0 | 16 | 0 | x86-64 machine code |
| 2 | `.rodata` | `PROGBITS` | `A` (2) | 0 | 0 | 8 | 0 | String literal payload bytes |
| 3 | `.debug_info` | `PROGBITS` | 0 | 0 | 0 | 1 | 0 | DWARF v4 compilation unit & DIE tree |
| 4 | `.rela.debug_info` | `RELA` | `I` (`0x40`) | `.symtab` (10) | `.debug_info` (3) | 8 | 24 | `R_X86_64_64` -> `.text`, `R_X86_64_32` -> `.debug_abbrev`/`.debug_line`/`.debug_str` |
| 5 | `.debug_abbrev` | `PROGBITS` | 0 | 0 | 0 | 1 | 0 | DWARF v4 abbreviation table (codes 1..7) |
| 6 | `.debug_line` | `PROGBITS` | 0 | 0 | 0 | 1 | 0 | DWARF v4 line-number program |
| 7 | `.rela.debug_line` | `RELA` | `I` (`0x40`) | `.symtab` (10) | `.debug_line` (6) | 8 | 24 | `R_X86_64_64` -> `.text` for `DW_LNE_set_address` |
| 8 | `.debug_str` | `PROGBITS` | `MS` (`0x30`) | 0 | 0 | 1 | 1 | NUL-terminated DWARF string table |
| 9 | `.note.GNU-stack` | `PROGBITS` | 0 | 0 | 0 | 1 | 0 | Non-executable stack marker (`GNU_STACK RW`) |
| 10 | `.symtab` | `SYMTAB` | 0 | `.strtab` (11) | `first_global` | 8 | 24 | Section + local `STT_FUNC` + global symbols |
| 11 | `.strtab` | `STRTAB` | 0 | 0 | 0 | 1 | 0 | ELF symbol string table |
| 12 | `.shstrtab` | `STRTAB` | 0 | 0 | 0 | 1 | 0 | Section header string table |
| 13 *(opt)* | `.rela.text` | `RELA` | `I` (`0x40`) | `.symtab` (10) | `.text` (1) | 8 | 24 | `R_X86_64_PC32` (`.rodata`) / `R_X86_64_PLT32` (C externs) |

### `.symtab` Layout

All `STB_LOCAL` symbols strictly precede `STB_GLOBAL` symbols (`.symtab.sh_info = first_global`):

- `[0]` `STN_UNDEF`
- `[1..5]` `STT_SECTION` (`STB_LOCAL`) for `.text`, `.rodata`, `.debug_abbrev`, `.debug_line`, `.debug_str`
- `[6..first_global-1]` `STB_LOCAL | STT_FUNC` for `__r4_trap2`, `__r4_trap3`, and every defined Stage-4 function with exact `st_value` and `st_size` (local binding avoids colliding with C runtime `main` or `libc` symbols while remaining visible to `gdb`, `objdump`, `readelf`, and `addr2line`)
- `[first_global]` `STB_GLOBAL | STT_FUNC` for `runelle_stage4_entry` (`st_value = 0`, `st_size = entry_stub_end`)
- `[first_global+1..]` `STB_GLOBAL | STT_NOTYPE` (`SHN_UNDEF`) for used C runtime externs

---

## DWARF v4 Encoding Details

### `.debug_abbrev` & `.debug_info`

32-bit DWARF v4 compilation unit header (`unit_length: u32`, `version: u16 = 4`, `debug_abbrev_offset: u32`, `address_size: u8 = 8`):

1. **`DW_TAG_compile_unit`** (`abbrev 1`):
   - `DW_AT_producer`: `"Runelle Stage-4 native x64"` (`DW_FORM_strp`)
   - `DW_AT_language`: `DW_LANG_C99` (`0x000c`, `DW_FORM_data2`)
   - `DW_AT_name`, `DW_AT_comp_dir` (`DW_FORM_strp`)
   - `DW_AT_low_pc` (`DW_FORM_addr`, relocated `.text + 0`), `DW_AT_high_pc` (`DW_FORM_data4`, length offset)
   - `DW_AT_stmt_list` (`DW_FORM_sec_offset`, relocated `.debug_line + 0`)
2. **`DW_TAG_base_type`** (`abbrev 2`):
   - `Int` (`DW_ATE_signed = 5`, `byte_size = 4`)
3. **`DW_TAG_subprogram`** (`abbrev 3` with children, `abbrev 4` leaf):
   - Emitted for `runelle_stage4_entry` (`external = 1`) and every defined Stage-4 `fn`/`art` (`external = 0`)
   - `DW_AT_decl_file`, `DW_AT_decl_line`, `DW_AT_type` (`ref4` -> `Int`), `DW_AT_low_pc`, `DW_AT_high_pc`, and `DW_AT_frame_base = DW_OP_reg6` (`0x56`, `rbp`)
   - Every Stage-4 function emits a canonical frame-pointer prologue (`push rbp; mov rbp, rsp; push rbx; sub rsp, frame_size`) before the call-depth guard and parameter stores so `gdb` unwinds arbitrary multi-frame call stacks cleanly
4. **`DW_TAG_formal_parameter`** (`abbrev 5`) & **`DW_TAG_variable`** (`abbrev 6`):
   - Emitted for every function parameter, `let`/`bind` local variable, and `match` enum-payload binding with exact `DW_AT_decl_file`, `DW_AT_decl_line`, `DW_AT_type`, and `DW_AT_location = DW_OP_fbreg <sleb128 disp>` matching Stage-4's `[rbp - 16 - slot * 8]` stack frame slots
5. **`DW_TAG_lexical_block`** (`abbrev 7`):
   - Emitted for nested blocks (`while`, `if`/`else`, `match` arms) that introduce local variables so inner-scope locals (and shadowed names) resolve cleanly at their exact `[low_pc, high_pc)` PC ranges

### `.debug_line`

Standard DWARF v4 line-number program (`version = 4`, `min_instr_len = 1`, `max_ops_per_instr = 1`, `default_is_stmt = 1`, `line_base = -5`, `line_range = 14`, `opcode_base = 13`), `include_directories`, 1-indexed `file_names`, and state-machine opcodes:

- `DW_LNE_set_address` (relocated `.text + 0`)
- `DW_LNS_set_file`, `DW_LNS_advance_line` (SLEB128), `DW_LNS_advance_pc` (ULEB128)
- `DW_LNS_set_prologue_end` (placed right after prologue + parameter stores and coalesced onto the first body statement so `break <fn>` lands with live `info args` and clean `bt`)
- `DW_LNS_copy`, `DW_LNE_end_sequence`

---

## CLI Usage

### Build `rc4_dwarf` from `rc4_3` (Zero JS, Zero Rust, Zero GNU `as`)

```sh
# 1. Bootstrap rc4_3 via stage4-build.sh
# 2. Compile runellec4-dwarf.runelle with rc4_3:
timeout 20s /usr/bin/setpriv --no-new-privs /usr/bin/prlimit --cpu=10 \
  ./rc4_3 < bootstrap/linux/x64/stage4/runellec4-dwarf.runelle > rc4_dwarf.o
cc -g runtime-stage4.o rc4_dwarf.o -Wl,-z,noexecstack -o rc4_dwarf
```

### Compile Stage-4 Programs with Native DWARF v4

```sh
# Default stdin mode (DW_AT_name = "input.runelle", DW_AT_comp_dir = ".")
./rc4_dwarf < app.runelle > app.o

# Stdin mode with explicit path (auto-splits comp_dir and basename)
./rc4_dwarf /path/to/app.runelle < /path/to/app.runelle > app.o

# Stdin mode with explicit file name and comp_dir
./rc4_dwarf app.runelle /path/to < /path/to/app.runelle > app.o

# Multi-file direct loading (distinct DWARF file_names & 1-indexed lines per file!)
./rc4_dwarf \
  --lib stdlib/stage4/vec.runelle \
  --lib stdlib/stage4/str.runelle \
  --lib stdlib/stage4/io.runelle \
  --src /path/to/app.runelle > app.o

# Link with runtime-stage4.o (-g preserves full DWARF v4 + C runtime symbols)
cc -g runtime-stage4.o app.o -Wl,-z,noexecstack -o app
```

---

## Verification & Debugging Commands

```sh
# Run the full real-tool Stage-4 DWARF verification suite
node --test bootstrap/linux/x64/stage4/stage4-dwarf.test.js

# Validate DWARF sections (0 warnings/errors on stderr)
readelf --debug-dump=info,abbrev,line app.o
readelf --debug-dump=info,abbrev,line app

# Disassembly interleaved with .runelle:<line> source locations
objdump -d -l app

# Resolve native PCs back to Stage-4 function + file:line
addr2line -e app -f -p 0x<pc>

# Batch GDB debugging with breakpoints, backtraces, info args, and info locals
gdb --batch -nx \
  -ex "set pagination off" \
  -ex "break vec_push" \
  -ex "break app.runelle:13" \
  -ex "run" \
  -ex "bt" \
  -ex "info args" \
  -ex "continue" \
  -ex "info locals" \
  ./app
```
