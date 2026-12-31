# Stage-5 Unified Native Compiler Driver & Batteries-Included Stdlib

Wave 15 Track 3 adds a zero-Node, zero-bash pure Stage-4 Runelle unified Stage-5 compiler driver plus six self-contained pure-Runelle Stage-4 standard library modules, leaving `runtime-stage4.c`, all existing compilers, and all frozen files strictly untouched.

## 1. Unified Stage-5 Native Compiler Driver (`runellec5-unified.runelle`)

`bootstrap/linux/x64/stage4/runellec5-unified.runelle` compiles natively via `rc4_3` or `rc4opt_3` linked with `runtime-stage4.o` and `runtime-stage4-cli.o` (`NEEDED: [libc.so.6]` only, `GNU_STACK RW`, zero Node.js or shell wrappers at runtime).

### Capabilities
- **Multi-file `import` / `access` dependency resolution**: Supports `import <mod>`, `import <mod> from "<path>"`, `import "<path>"`, and Spell `access` equivalents, with auto-discovery across `--stdlib-dir`, `$RUNELLE_STDLIB_DIR`, `./stdlib/stage4`, relative paths, and repeatable `--lib` files/directories. Performs DFS post-order topological sort with diamond deduplication.
- **Cycle detection**: 3-color DFS detects circular `import`/`access` cycles and exits `2` with a full chain diagnostic (`cyc_a -> cyc_b -> cyc_a`), source excerpt, and caret (`^`) pointer.
- **Automatic Stage-4.5 front-end lowering**: Scans resolved sources (ignoring comments, strings, and char literals) for generics (`<T>`, `::<T>`, `Option<Int>`), checked `?` propagation, `Fn(...)` types, and `|...|` / `cast |...|` closures; transparently lowers via `rc4_front` before invoking the backend (`--front` / `--no-front` to override).
- **Rich caret diagnostics**: Pre-flight validator reports `<file>:<line>:<col>: error: ...` with line gutter, source excerpt, and `^` pointer for unterminated strings/chars/block comments, mismatched or unclosed delimiters, trailing binary operators (allowing PTX `*const` pointer types), missing imports, and import cycles.
- **Unified backend dispatch & auto-linking**:
  - `--backend rc5` (default, links `runtime-stage4-fast.o` when available)
  - `--backend rc4opt` / `--backend rc4` (links `runtime-stage4.o`)
  - `--backend dwarf` (passes multi-file `--lib` / `--src` directly to `rc4_dwarf` when unlowered and links with `cc -g` so distinct DWARF v4 `file_names` survive)
  - `--backend win64` / `--backend win64-opt` (PE/COFF `.obj`)
  - `--backend arm64` / `--backend arm64-opt` (ELF64 or `--format macho` Mach-O `.o`)
  - `--backend ptx` (`--arch sm_75|sm_80|sm_89|sm_120`, emits PTX 8.0+)
  - Auto-links companion runtimes (`runtime-stage4-cli.o`, `runtime-stage4-eventloop.o`, `runtime-stage4-concurrency.o` + `-lpthread`, `runtime-stage4-agent-portable.o` + `-lm`) when referenced.

### Usage
```sh
# Compile runellec5-unified natively (zero Node/bash):
rc4opt_3 < bootstrap/linux/x64/stage4/runellec5-unified.runelle > runellec5-unified.o
cc runtime-stage4.o runtime-stage4-cli.o runellec5-unified.o -Wl,-z,noexecstack -o runellec5-unified

# Build multi-file Standard or Spell program (with automatic Stage-4.5 lowering):
runellec5-unified --bin-dir ./bin -o app app.runelle

# Inspect topo-sorted dependencies or run diagnostics only:
runellec5-unified --print-deps app.runelle
runellec5-unified --check app.runelle

# Emit DWARF v4 debug binary, Windows COFF, ARM64 Mach-O, or PTX 8.0+:
runellec5-unified --backend dwarf -o app_dbg app.runelle
runellec5-unified --backend win64-opt -o app.obj app.runelle
runellec5-unified --backend arm64-opt --format macho -o app.o app.runelle
runellec5-unified --backend ptx --arch sm_120 -o kernel.ptx kernel.runelle
```

## 2. Six Batteries-Included Pure-Runelle Stage-4 Stdlib Modules

All six modules under `stdlib/stage4/` are 100% self-contained (zero cross-module `import`s, zero export name collisions across all 28 `stdlib/stage4/*.runelle` modules), compile cleanly with both `rc4_3` and `rc4opt_3`, are Standard and Spell compatible, and pass `tools/verify/effect-check.js` with `0` violations and `0` parse errors.

| Module | Exports | Highlights |
| --- | --- | --- |
| `stdlib/stage4/regex.runelle` (`module regex`) | `12` fns | Linear-time Thompson NFA (`O(m*n)`, zero ReDoS): literals, `.`, `*`, `+`, `?`, `|`, `(...)`, `[...]`, `[^...]`, `^`, `$`, `\d`/`\w`/`\s`/`\D`/`\W`/`\S`, escapes. `a?^25 a^25` runs in `< 5 ms`. |
| `stdlib/stage4/crypto.runelle` (`module crypto`) | `10` fns | Pure-Runelle overflow-free RFC 4231 `hmac_sha256`/`hmac_sha256_hex`, RFC 6070 `pbkdf2_hmac_sha256` (midstate reuse), RFC 8439 `chacha20_xor`, `poly1305_mac` (17×8-bit limb mod `2^130-5`), `chacha20_poly1305_seal`/`open` (verifies tag before decrypting), constant-time `ct_eq`, hex codecs. |
| `stdlib/stage4/compress.runelle` (`module compress`) | `8` fns | IEEE 802.3 `crc32` (+ incremental `crc32_init`/`crc32_update`/`crc32_finish`), RFC 1951 LZ77 + fixed-Huffman `deflate_compress`, full `inflate_decompress` (`BTYPE=00/01/10` incl. code-length ops `16`/`17`/`18`), RFC 1952 `gzip_compress`/`gzip_decompress` (`FEXTRA`/`FNAME`/`FCOMMENT`/`FHCRC`). Byte-exact interop with Node `zlib` in both directions. |
| `stdlib/stage4/toml_csv.runelle` (`module toml_csv`) | `7` consts + `28` fns | RFC 4180 `csv_parse`/`csv_encode` (quoted fields, doubled `""`, embedded commas/newlines, CRLF/LF) and TOML v1.0 `toml_parse`/`toml_get`/`toml_encode` (comments, bare/quoted/dotted keys, `[table]`, `[[array_of_tables]]`, inline tables, basic/multiline/literal strings + escapes, decimal/`_`/`0x`/`0o`/`0b` ints, floats, bools, nested arrays, duplicate-key rejection). |
| `stdlib/stage4/btree_db.runelle` (`module btree_db`) | `1` const + `19` fns | Embedded transactional 4,096 B CRC32-paged B+Tree KV database (`"RBTP"` meta + slotted internal/leaf pages + doubly linked leaf chain) with `"RBTW"` WAL crash recovery, explicit tx (`begin`/`commit`/`rollback` w/ RYOW), ordered range scan, `compact`, `verify`, and fail-closed exit-`2` tamper detection. |
| `stdlib/stage4/args.runelle` (`module args`) | `4` consts + `24` fns | CLI parser supporting long/short/bundled flags (`-vv`, `--flag=false`), long/short options (`--opt v`, `--opt=v`, `-ov`), subcommands, positionals, `-`, `--` passthrough tail, typed integer getters, error diagnostics, and formatted help text. |

### Exact Export Catalog

- **`stdlib/stage4/regex.runelle`**: `regex_compile`, `regex_is_err`, `regex_err`, `regex_free`, `regex_match_compiled`, `regex_find_range_compiled`, `regex_match`, `regex_full_match`, `regex_find`, `regex_find_range`, `regex_find_end`, `regex_replace_all`
- **`stdlib/stage4/crypto.runelle`**: `ct_eq`, `crypto_hex_encode`, `crypto_hex_decode`, `hmac_sha256`, `hmac_sha256_hex`, `pbkdf2_hmac_sha256`, `chacha20_xor`, `poly1305_mac`, `chacha20_poly1305_seal`, `chacha20_poly1305_open`
- **`stdlib/stage4/compress.runelle`**: `crc32_init`, `crc32_update`, `crc32_finish`, `crc32`, `deflate_compress`, `inflate_decompress`, `gzip_compress`, `gzip_decompress`
- **`stdlib/stage4/toml_csv.runelle`**: `TOML_ERR`, `TOML_STR`, `TOML_INT`, `TOML_BOOL`, `TOML_FLOAT`, `TOML_ARRAY`, `TOML_TABLE`, `csv_table_new`, `csv_table_add_row`, `csv_table_push_cell`, `csv_is_err`, `csv_err_msg`, `csv_row_count`, `csv_col_count`, `csv_get`, `csv_free`, `csv_parse`, `csv_encode`, `toml_doc_new`, `toml_is_err`, `toml_err_line`, `toml_err_msg`, `toml_has`, `toml_kind`, `toml_get`, `toml_get_int`, `toml_get_bool`, `toml_count`, `toml_key_at`, `toml_set_str`, `toml_set_int`, `toml_set_bool`, `toml_free`, `toml_parse`, `toml_encode`
- **`stdlib/stage4/btree_db.runelle`**: `BTREE_PAGE_SIZE`, `btree_open`, `btree_checkpoint`, `btree_close`, `btree_begin`, `btree_commit`, `btree_rollback`, `btree_put`, `btree_get`, `btree_has`, `btree_del`, `btree_count`, `btree_page_count`, `btree_verify`, `btree_compact`, `btree_scan_new`, `btree_scan_next`, `btree_scan_key`, `btree_scan_val`, `btree_scan_free`
- **`stdlib/stage4/args.runelle`**: `ARGS_ERR`, `ARGS_OK`, `ARGS_KIND_FLAG`, `ARGS_KIND_OPT`, `args_list_new`, `args_list_push`, `args_list_free`, `args_new`, `args_add_flag`, `args_add_opt`, `args_add_subcmd`, `args_free`, `args_parse_list`, `args_parse_argv`, `args_is_err`, `args_err_msg`, `args_subcmd`, `args_has_flag`, `args_flag_count`, `args_has_opt`, `args_get_opt`, `args_get_opt_int`, `args_pos_count`, `args_pos_get`, `args_rest_count`, `args_rest_get`, `args_format_help`, `args_result_free`

## 3. Verification

```sh
node --test tests/stage5-unified-stdlib.test.js
node tools/verify/effect-check.js \
  bootstrap/linux/x64/stage4/runellec5-unified.runelle \
  stdlib/stage4/{regex,crypto,compress,toml_csv,btree_db,args}.runelle
```
