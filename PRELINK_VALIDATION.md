# Portable Offline Pre-Link Object Validation

`bootstrap/prelink-validate.js` statically validates relocatable object files
in pure Node before linking, without requiring Windows MSVC `link.exe`.

> **Verification scope:** Static COFF x64 structure validation and Darwin
> `arm64` Mach-O `.o` validation run offline on Apple Silicon `arm64`.
> **Windows x64 MSVC runtime execution remains UNVERIFIED on this host.**

## COFF x64 Object Invariants (`validateCoffX64`)

- **File header:** at least 20 bytes, `Machine == 0x8664` (`AMD64`),
  `NumberOfSections` in `1..65279`, and `SizeOfOptionalHeader == 0` for
  relocatable `.obj` files.
- **Section header table:** `20 + NumberOfSections * 40 <= fileSize`.
- **Section raw data and alignment:** valid alignment nibble (`0..14`; `0x0f`
  rejected), `PointerToRawData` in-bounds after the section header table
  (without falsely rejecting valid non-4-byte-aligned Clang-emitted `.obj`
  section offsets), and zero overlap across all sections, headers, relocations,
  symbol table, and string table.
- **Relocation tables:** bounds-checked (`10` bytes/entry, including strict
  `IMAGE_SCN_LNK_NRELOC_OVFL` overflow header validation), valid AMD64
  relocation type (`0x00..0x11`, rejecting orphaned `PAIR`), full relocation
  width (`rAddr + width <= SizeOfRawData`), and `SymbolTableIndex` pointing to
  a valid primary symbol record (never out-of-range or inside an auxiliary
  symbol slot).
- **Symbol & string tables:** `PointerToSymbolTable + NumberOfSymbols * 18`
  in bounds, valid `SectionNumber` (`-2`, `-1`, `0`, or `1..NumberOfSections`),
  auxiliary symbol count walk (`idx + 1 + auxCount <= NumberOfSymbols`),
  4-byte string table length `>= 4` within file bounds, NUL-terminated string
  table, and in-bounds NUL-terminated `/N` and long symbol name offsets.

## Mach-O `arm64` Object Invariants (`validateMachoArm64`)

- **Header:** at least 32 bytes, `magic == 0xfeedfacf` (`MH_MAGIC_64`),
  `cputype == 0x0100000c` (`CPU_TYPE_ARM64`), `filetype == 1` (`MH_OBJECT`),
  and `32 + sizeofcmds <= fileSize`.
- **Load commands:** every `cmdsize >= 8`, 8-byte aligned, within `sizeofcmds`,
  and exact sum of `cmdsize` across all `ncmds` equals `sizeofcmds`.
- **`LC_SEGMENT_64` & sections:** exact `cmdsize == 72 + nsects * 80`,
  segment `[fileoff, fileoff + filesize)` within file and `<= vmsize`, section
  `align <= 30`, `addr % (1 << align) == 0`, non-zerofill sections in parent
  segment and file bounds with matching `(offset - fileoff) == (addr - vmaddr)`,
  and zero overlap across all sections, headers, relocations, symbol table, and
  string table.
- **`LC_SYMTAB`, `LC_DYSYMTAB` & relocations:** single `LC_SYMTAB`
  (`cmdsize == 24`, required whenever `LC_DYSYMTAB` or external relocations
  exist), `nlist_64` array (`16` bytes/entry) and NUL-terminated string table
  in file bounds, every `n_strx < strsize`, `N_SECT` section indices in
  `1..nsects`, valid ARM64 relocation types (`0..11`, rejecting reserved types
  and orphaned `ADDEND`/`SUBTRACTOR`), full width
  (`r_address + (1 << r_length) <= section.size`), and relocation targets
  validated against `nsyms` or 1-based section indices.

## Bootstrap Packer Check

`prelink-validate.test.js` runs `bootstrap/seed.js` on `bootstrap/compiler.runelle`
and `bootstrap/pack.runelle`, executes `bootstrap/pack.runelle` faithfully over
the resulting raw x64 blobs in a temporary directory, validates the emitted
COFF `.obj` files with `validateCoffX64`, and cleans up all temporary files.
On Darwin `arm64`, it also validates a real `clang -c -arch arm64` `.o` object
emitted in a temporary directory.
