'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const STDLIB_DIR = path.resolve(__dirname, '../../stdlib');
const STDLIB_STAGE4_DIR = path.resolve(STDLIB_DIR, 'stage4');

const STDLIB_MODULE_META = Object.freeze({
  ascii: {
    file: 'stdlib/ascii.runelle',
    summary: 'ASCII byte classification predicates (`isDigit`, `isAlpha`, `isSpace`, `isIdentStart`, `isIdentContinue`).',
    exports: {
      isDigit: 'Returns `true` if byte `c` is an ASCII decimal digit (`0`–`9`, 48–57).',
      isAlpha: 'Returns `true` if byte `c` is an ASCII letter (`A`–`Z` or `a`–`z`).',
      isSpace: 'Returns `true` if byte `c` is ASCII whitespace (space 32 or 9–13).',
      isIdentStart: 'Returns `true` if byte `c` can start an identifier (`_` or ASCII letter).',
      isIdentContinue: 'Returns `true` if byte `c` can continue an identifier (digit, `_`, or ASCII letter).',
    },
  },
  bounds: {
    file: 'stdlib/bounds.runelle',
    summary: 'Half-open range and overflow-safe index/span bounds checking (`inRange`, `validIndex`, `validSpan`).',
    exports: {
      inRange: 'Returns `true` iff `low <= x < high`. Empty or reversed intervals return `false`.',
      validIndex: 'Returns `true` iff `0 <= i < size`.',
      validSpan: 'Returns `true` iff `start >= 0`, `width >= 0`, and `start + width <= size` without overflow.',
    },
  },
  csv: {
    file: 'stdlib/csv.runelle',
    summary: 'RFC 4180 streaming byte-at-a-time CSV state machine (`csv_init`, `csv_step`, `csv_finish`, `csv_field_break`, `csv_record_break`).',
    exports: {
      csv_init: 'Returns the initial CSV parser state (`0`).',
      csv_step: 'Advances CSV state `s` by one ASCII byte `b`; returns `-1` on syntax error.',
      csv_finish: 'Returns `true` if CSV state `s` is a valid end-of-input state.',
      csv_field_break: 'Returns `true` if byte `b` in state `s` terminates a CSV field (unquoted comma).',
      csv_record_break: 'Returns `true` if byte `b` in state `s` completes a CRLF record break.',
    },
  },
  decimal: {
    file: 'stdlib/decimal.runelle',
    summary: 'Signed ASCII decimal digit decoding and overflow-checked accumulation (`decodeDigit`, `appendDecimal`).',
    exports: {
      decodeDigit: 'Maps ASCII `0`–`9` (48–57) to `0`–`9`, or `-1` for any non-digit byte.',
      appendDecimal: 'Multiplies `prefix` by 10 and adds/subtracts decoded ASCII digit `c` based on `negative`; leaves `prefix` unchanged if `c` is non-digit.',
    },
  },
  json: {
    file: 'stdlib/json.runelle',
    summary: 'RFC 8259 streaming byte-at-a-time JSON validator with strict UTF-8 and max nesting depth 16 (`init_state`, `step_byte`, `finish_state`, `is_error`, character predicates).',
    exports: {
      is_ws: 'Returns `true` if byte `b` is JSON whitespace (`0x20`, `0x0A`, `0x0D`, `0x09`).',
      is_digit: 'Returns `true` if byte `b` is an ASCII digit (`0`–`9`).',
      is_digit19: 'Returns `true` if byte `b` is a non-zero ASCII digit (`1`–`9`).',
      is_hex: 'Returns `true` if byte `b` is an ASCII hexadecimal digit (`0`–`9`, `A`–`F`, `a`–`f`).',
      is_control: 'Returns `true` if byte `b` is an unescaped control byte (`0x00`–`0x1F`).',
      is_escape_char: 'Returns `true` if byte `b` is a valid JSON escape character (`"`, `\\`, `/`, `b`, `f`, `n`, `r`, `t`, `u`).',
      is_delim: 'Returns `true` if byte `b` can delimit a JSON primitive (whitespace, `,`, `]`, `}`).',
      is_value_start: 'Returns `true` if byte `b` can begin a JSON value.',
      max_depth: 'Returns the maximum supported JSON container nesting depth (`16`).',
      init_state: 'Returns the initial JSON streaming validator state (`1`).',
      is_error: 'Returns `true` if `state < 0`, indicating a JSON validation error.',
      step_byte: 'Advances the JSON streaming validator by one byte `b` (0–255); returns negative state on error.',
      finish_state: 'Returns `true` if `state` represents a complete, valid JSON document.',
    },
  },
  math: {
    file: 'stdlib/math.runelle',
    summary: 'Checked 32-bit integer arithmetic, GCD/LCM, exponentiation, integer square root, and fixed-point math (`min`, `max`, `abs`, `clamp`, `rem`, `gcd`, `lcm`, `pow`, `isqrt`, `fixed*`).',
    exports: {
      is_valid_range: 'Returns `true` iff `lo <= hi`.',
      min_int: 'Returns the smaller of signed 32-bit integers `a` and `b`.',
      max_int: 'Returns the larger of signed 32-bit integers `a` and `b`.',
      abs_checked: 'Returns `|x|`; traps with `Overflow` on `INT32_MIN` (`-2147483648`).',
      sign_int: 'Returns `-1` if `x < 0`, `1` if `x > 0`, or `0` if `x == 0`.',
      clamp_int: 'Clamps `x` to `[lo, hi]`; traps with `Limit` if `hi < lo`.',
      rem_int: 'Truncated remainder `a - (a / b) * b`; traps on `b == 0` or `INT32_MIN / -1`.',
      gcd_int: 'Greatest common divisor using checked `abs_checked` (up to 47 Euclidean steps).',
      pow_checked: 'Computes `base^exp` with checked bounds (`exp >= 0`, `exp <= 31` for `|base| > 1`).',
      min: 'Returns the smaller of `a` and `b`.',
      max: 'Returns the larger of `a` and `b`.',
      abs: 'Returns `|x|`; traps with `Overflow` on `-2147483648`.',
      clamp: 'Clamps `x` to `[low, high]`; traps with `Division` if `high < low`.',
      rem: 'Truncated remainder handling `b == -1` safely as `0`.',
      gcd: 'Greatest common divisor using negative magnitude (safe for `INT32_MIN` inputs whose GCD fits in `Int`).',
      lcm: 'Least common multiple `(|a| / gcd(a, b)) * |b|`; returns `0` if either input is `0`.',
      pow: 'Binary exponentiation `base^exp` for `exp >= 0`; traps on negative `exp` or 32-bit overflow.',
      isqrt: 'Floor integer square root `floor(sqrt(n))` for `n >= 0` via binary search.',
      fixedAdd: 'Fixed-point addition `a + b` with checked 32-bit overflow.',
      fixedSub: 'Fixed-point subtraction `a - b` with checked 32-bit overflow.',
      fixedMul: 'Fixed-point multiplication `(a * b) / 10^scale` for `0 <= scale <= 9`.',
      fixedDiv: 'Fixed-point division `(a * 10^scale) / b` for `0 <= scale <= 9`.',
    },
  },
  scalar: {
    file: 'stdlib/scalar.runelle',
    summary: 'Core checked 32-bit scalar helpers (`minimum`, `maximum`, `absolute`, `multiplyAdd`, `remainder`).',
    exports: {
      minimum: 'Returns the smaller of `a` and `b`.',
      maximum: 'Returns the larger of `a` and `b`.',
      absolute: 'Returns `|x|`; raises `Overflow` for `-2147483648`.',
      multiplyAdd: 'Computes `(x * scale) + offset` with checked intermediate product and sum.',
      remainder: 'Truncated remainder `x - (x / y) * y`. Raises `Division` when `y == 0`.',
    },
  },
  signed: {
    file: 'stdlib/signed.runelle',
    summary: 'Signed 32-bit decimal parsing and formatting supporting full `INT32_MIN` (`parseByte`, `finishDecimal`, `decimalWidth`, `decimalByte`).',
    exports: {
      parseByte: 'Accumulates an ASCII digit byte `c` into a non-positive negative-domain `prefix`; returns `1` on error.',
      finishDecimal: 'Converts a negative-domain accumulated `prefix` into its final signed `Int` using `negative`.',
      decimalWidth: 'Returns the ASCII character width of `x` (including leading `-` for negative values).',
      decimalByte: 'Returns the `i`-th ASCII byte of the decimal representation of `x`, or `-1` if out of bounds.',
    },
  },
  utf8: {
    file: 'stdlib/utf8.runelle',
    summary: 'Strict RFC 3629 byte-at-a-time UTF-8 validator rejecting overlong encodings and surrogates (`utf8_init`, `utf8_step`, `utf8_finish`).',
    exports: {
      utf8_init: 'Returns the initial UTF-8 validator state (`0`).',
      utf8_step: 'Advances UTF-8 state `s` by one byte `b`; returns `-1` on invalid byte or sequence.',
      utf8_finish: 'Returns `true` iff `s == 0` (no truncated multibyte code point remains).',
    },
  },
});

const STDLIB_MODULE_NAMES = Object.freeze(Object.keys(STDLIB_MODULE_META));

const STDLIB_STAGE4_MODULE_META = Object.freeze({
  args: {
    file: 'stdlib/stage4/args.runelle',
    summary: 'Declarative CLI argument, flag, option, and subcommand parser (`args_new`, `args_add_flag`, `args_add_opt`, `args_add_subcmd`, `args_parse_argv`, `args_format_help`).',
    capabilities: ['env', 'heap'],
  },
  audio_dsp: {
    file: 'stdlib/stage4/audio_dsp.runelle',
    summary: 'Pure-Runelle fixed-point audio DSP: FFT magnitude spectrum, Q16 RMS energy, lip-sync envelope stepper, and linear resampling.',
    capabilities: ['heap'],
  },
  blake3: {
    file: 'stdlib/stage4/blake3.runelle',
    summary: 'Pure-Runelle BLAKE3 cryptographic hash, keyed MAC, and key derivation over overflow-free `u32` arithmetic.',
    capabilities: ['heap'],
  },
  btree_db: {
    file: 'stdlib/stage4/btree_db.runelle',
    summary: 'Embedded ACID paged B+tree key-value database with 4,096 B CRC-checked pages, transactions, range scans, compaction, and WAL crash recovery.',
    capabilities: ['fs', 'heap', 'proc'],
  },
  buf: {
    file: 'stdlib/stage4/buf.runelle',
    summary: 'Growable checked byte buffer / string builder (`buf_new`, `buf_push_str`, `buf_push_byte`, `buf_push_i32`, `buf_to_str`).',
    capabilities: ['heap'],
  },
  canvas2d: {
    file: 'stdlib/stage4/canvas2d.runelle',
    summary: 'Pure-Runelle 2D RGBA software rasterizer (alpha blending, rounded rects, AA lines, bilinear textured triangles, 8x8 bitmap font).',
    capabilities: ['heap'],
  },
  cdp: {
    file: 'stdlib/stage4/cdp.runelle',
    summary: 'Chrome DevTools Protocol (CDP) browser automation client built on HTTP, WebSocket, and JSON DOM.',
    capabilities: ['clock', 'heap', 'net'],
  },
  compress: {
    file: 'stdlib/stage4/compress.runelle',
    summary: 'IEEE CRC32, RFC 1951 Deflate/Inflate (incl. dynamic Huffman), and RFC 1952 Gzip codecs.',
    capabilities: ['heap'],
  },
  crypto: {
    file: 'stdlib/stage4/crypto.runelle',
    summary: 'Constant-time equality, hex codecs, RFC 4231 HMAC-SHA256, RFC 6070 PBKDF2-HMAC-SHA256, and RFC 8439 ChaCha20-Poly1305 AEAD.',
    capabilities: ['heap'],
  },
  dst: {
    file: 'stdlib/stage4/dst.runelle',
    summary: 'Pure-Runelle deterministic simulation testing network (partitions, drops, reordering), Hybrid Logical Clock (HLC), and Bloom filter.',
    capabilities: ['heap'],
  },
  durable: {
    file: 'stdlib/stage4/durable.runelle',
    summary: 'Portable OS CSPRNG, `fsync`/`dir_sync`, advisory file locks (`flock`), atomic rename, and 64-bit Unix millisecond clock (`runtime-stage4-durable.c`).',
    capabilities: ['clock', 'env', 'fs', 'heap'],
  },
  event_loop: {
    file: 'stdlib/stage4/event_loop.runelle',
    summary: 'Portable non-blocking TCP/UDP I/O and timer event loop (`ev_new`, `ev_poll`, `ev_timer_add`, `ev_write_all_nb`, `ev_udp_*`) over epoll/kqueue/WSAPoll.',
    capabilities: ['clock', 'heap', 'net'],
  },
  font_ttf: {
    file: 'stdlib/stage4/font_ttf.runelle',
    summary: 'Zero-dependency TrueType 4x-AA font rasterizer (`ttf_load`, `ttf_measure_w`, `ttf_draw_rgba`, `ttf_free`, `runtime-stage4-ecosys.c`).',
    capabilities: ['heap', 'media'],
  },
  generics: {
    file: 'stdlib/stage4/generics.runelle',
    summary: 'Stage-4.5 generic containers and combinators (`Option<T>`, `Result<T, E>`, `VecOf<T>`, `MapOf<K, V>`) lowered by `runellec4-front.runelle`.',
    capabilities: ['heap'],
  },
  gpu: {
    file: 'stdlib/stage4/gpu.runelle',
    summary: 'Dynamic CUDA Driver API (`dlopen`) PTX offload wrappers with async streams, pinned host RAM, graphs, IPC/D2D, and CPU fallback (`runtime-stage4-cuda.c`).',
    capabilities: ['heap', 'media'],
  },
  gui: {
    file: 'stdlib/stage4/gui.runelle',
    summary: 'Cross-platform 2D framebuffer windowing (flags, BGRA readback, events, P6 PPM) and PCM16/WAV audio wrappers (`runtime-stage4-gui.c`).',
    capabilities: ['media'],
  },
  hash: {
    file: 'stdlib/stage4/hash.runelle',
    summary: 'Deterministic FNV-1a 32-bit and full FIPS 180-4 SHA-256 hashing (`sha256_hex`, `fnv1a32`).',
    capabilities: ['heap'],
  },
  hashmap: {
    file: 'stdlib/stage4/hashmap.runelle',
    summary: 'Open-addressing checked hash maps for `Int -> Int` (`map_*`) and owned `Str -> Int` (`smap_*`) with tombstones and 2x resizing.',
    capabilities: ['heap'],
  },
  html: {
    file: 'stdlib/stage4/html.runelle',
    summary: 'Streaming HTML tokenizer and DOM node query utilities.',
    capabilities: ['heap'],
  },
  http: {
    file: 'stdlib/stage4/http.runelle',
    summary: 'HTTP/1.1 client/parser, chunked transfer decoding, TLS 1.3 transport, and SSE streaming.',
    capabilities: ['heap', 'net'],
  },
  http_server: {
    file: 'stdlib/stage4/http_server.runelle',
    summary: 'Loopback HTTP/1.1 + SSE server and client (`http_srv_*`, `http_cli_req`, `runtime-stage4-ecosys.c`).',
    capabilities: ['heap', 'net'],
  },
  i64_fast: {
    file: 'stdlib/stage4/i64_fast.runelle',
    summary: 'Fast dst-reusing 64-bit signed (checked) and unsigned/bitwise (wrapping) integer slots (`runtime-stage4-fast.c`, hardware-inlined by `rc5opt`/`rc5win64`/`rc5arm64`).',
    capabilities: ['heap'],
    exports: {
      i64f_new: 'Allocates a fast 64-bit integer slot initialized to `(lo, hi)` (`runtime-stage4-fast.c`).',
      i64f_from_i32: 'Allocates a fast 64-bit integer slot sign-extended from signed 32-bit `v`.',
      i64f_from_u32: 'Allocates a fast 64-bit integer slot zero-extended from unsigned 32-bit `v`.',
      i64f_set: 'Overwrites fast 64-bit slot `h` with `(lo, hi)` in place.',
      i64f_lo: 'Reads the low 32 bits of fast 64-bit slot `h`.',
      i64f_hi: 'Reads the high 32 bits of fast 64-bit slot `h`.',
      i64f_free: 'Releases fast 64-bit slot `h`.',
      i64f_add: 'Checked signed 64-bit addition `dst = a + b` (reuses `dst`).',
      i64f_sub: 'Checked signed 64-bit subtraction `dst = a - b` (reuses `dst`).',
      i64f_mul: 'Checked signed 64-bit multiplication `dst = a * b` (reuses `dst`).',
      i64f_lt: 'Signed 64-bit comparison `a < b` returning `1` or `0`.',
      i64f_eq: '64-bit equality comparison `a == b` returning `1` or `0`.',
      u64f_add: 'Wrapping unsigned 64-bit addition `dst = a + b` (reuses `dst`).',
      u64f_sub: 'Wrapping unsigned 64-bit subtraction `dst = a - b` (reuses `dst`).',
      u64f_mul: 'Wrapping unsigned 64-bit multiplication `dst = a * b` (reuses `dst`).',
      u64f_and: 'Bitwise AND `dst = a & b` (reuses `dst`).',
      u64f_or: 'Bitwise OR `dst = a | b` (reuses `dst`).',
      u64f_xor: 'Bitwise XOR `dst = a ^ b` (reuses `dst`).',
      u64f_shl: 'Logical left shift `dst = a << shift` (reuses `dst`).',
      u64f_shr: 'Logical right shift `dst = a >> shift` (reuses `dst`).',
      u64f_lt: 'Unsigned 64-bit comparison `a < b` returning `1` or `0`.',
    },
  },
  image_codec: {
    file: 'stdlib/stage4/image_codec.runelle',
    summary: 'Unified zero-dependency image codec for PNG/APNG/GIF/BMP/WebP VP8L decode and PNG encode (`img_*`, `runtime-stage4-ecosys.c`).',
    capabilities: ['heap', 'media'],
  },
  io: {
    file: 'stdlib/stage4/io.runelle',
    summary: 'OS file I/O, directory creation, CLI args, environment variables, monotonic clock/sleep, and stdio printing.',
    capabilities: ['clock', 'env', 'fs', 'io'],
  },
  ipc: {
    file: 'stdlib/stage4/ipc.runelle',
    summary: 'Pure-Runelle length-prefixed IPC framing and OSC (Open Sound Control / VMC) message codec.',
    capabilities: ['heap'],
  },
  json_dom: {
    file: 'stdlib/stage4/json_dom.runelle',
    summary: 'Dynamic JSON parser, DOM query/builder, and canonical serializer.',
    capabilities: ['heap'],
  },
  json_raw: {
    file: 'stdlib/stage4/json_raw.runelle',
    summary: 'Zero-dependency RFC 8259 JSON parser, DOM, and serializer with raw-number fidelity, depth cap 64, and UTF-16 surrogate pair decoding (`jr_*`).',
    capabilities: ['heap'],
  },
  math3d: {
    file: 'stdlib/stage4/math3d.runelle',
    summary: 'Pure-Runelle Q16.16 3D math (`vec2`/`vec3`/`vec4`, `mat4`, `quat` + `quat_slerp`) and SpringBone chains with sphere colliders.',
    capabilities: ['heap'],
  },
  mcp: {
    file: 'stdlib/stage4/mcp.runelle',
    summary: 'Model Context Protocol (MCP) JSON-RPC 2.0 client & server over stdio/subprocess pipes.',
    capabilities: ['heap', 'io', 'proc'],
  },
  media: {
    file: 'stdlib/stage4/media.runelle',
    summary: 'Overflow-free integer WAV PCM16 synthesis, RGBA framebuffer drawing, P6 PPM export, and optional SDL2 probe.',
    capabilities: ['heap', 'media'],
  },
  mem: {
    file: 'stdlib/stage4/mem.runelle',
    summary: 'Safe generation-checked managed heap wrappers (`alloc`, `realloc`, `free`, `len`, `get8`, `set8`, `get32`, `set32`, `copy`).',
    capabilities: ['heap'],
  },
  model_check: {
    file: 'stdlib/stage4/model_check.runelle',
    summary: 'Pure-Runelle bounded finite-state model checker with BFS shortest-trace reconstruction and HashMap dedup.',
    capabilities: ['heap', 'io'],
  },
  net: {
    file: 'stdlib/stage4/net.runelle',
    summary: 'POSIX loopback TCP socket listener, acceptor, client connector, send/recv, and close primitives.',
    capabilities: ['net'],
  },
  path: {
    file: 'stdlib/stage4/path.runelle',
    summary: 'Safe POSIX path normalization, join, dirname, basename, and absolute-path checks.',
    capabilities: ['heap'],
  },
  png: {
    file: 'stdlib/stage4/png.runelle',
    summary: 'Pure-Runelle PNG RGBA/RGB encoder and full decoder (all 5 scanline filters, split `IDAT`, `tEXt`, CRC verification).',
    capabilities: ['heap'],
  },
  proc_ipc: {
    file: 'stdlib/stage4/proc_ipc.runelle',
    summary: 'Subprocess pipes, parent watchdog, dir lock, fsync atomic write, monotonic clock, and ecosystem JSON helpers (`runtime-stage4-synergy.c`).',
    capabilities: ['clock', 'env', 'fs', 'heap', 'proc'],
  },
  prop_test: {
    file: 'stdlib/stage4/prop_test.runelle',
    summary: 'Pure-Runelle deterministic property-based testing and shrinking harness (splitmix32 PRNG).',
    capabilities: ['heap', 'io'],
  },
  regex: {
    file: 'stdlib/stage4/regex.runelle',
    summary: 'Linear-time Thompson NFA regular expression compiler, matcher, range finder, and `regex_replace_all` (ReDoS-immune).',
    capabilities: ['heap'],
  },
  sandbox: {
    file: 'stdlib/stage4/sandbox.runelle',
    summary: 'Portable process-tree sandbox runner (timeout/memory/output limits, NUL-delimited argv/env) and OS/hardware telemetry (`runtime-stage4-sandbox.c`).',
    capabilities: ['clock', 'env', 'fs', 'heap', 'proc'],
  },
  scalar64: {
    file: 'stdlib/stage4/scalar64.runelle',
    summary: 'First-class `f64`, wrapping `u64`, full 64-bit `u64`↔`f64`/`f32` conversions, and `f32` scalar helpers (`runtime-stage4-scalar.c`, zero `libm`).',
    capabilities: ['heap'],
  },
  shm_ring: {
    file: 'stdlib/stage4/shm_ring.runelle',
    summary: 'Zero-copy shared-memory RGBA8/BGRA8 frame ring over POSIX `shm_open`+`mmap` or Win32 `CreateFileMappingA` (`runtime-stage4-synergy.c`).',
    capabilities: ['fs', 'heap', 'proc'],
  },
  str: {
    file: 'stdlib/stage4/str.runelle',
    summary: 'Dynamic safe byte strings (`str_from_lit`, `str_len`, `str_byte`, `str_concat`, `str_eq`, `str_slice`, `str_find`, `str_from_i32`, `str_to_i32`).',
    capabilities: ['heap'],
  },
  sync: {
    file: 'stdlib/stage4/sync.runelle',
    summary: 'Atomics, checked mutexes, and bounded MPMC channels built on portable C11 threads.',
    capabilities: ['thread'],
  },
  sys64: {
    file: 'stdlib/stage4/sys64.runelle',
    summary: 'Checked 64-bit `i64`/`u64`, strict software `f32`/`f16`/`bf16`/FWHT256, read-only `mmap`, 64-bit `pread`/`pwrite` `fd`, and up-to-1 GiB arenas (`runtime-stage4-sys64.c`).',
    capabilities: ['fs', 'heap'],
  },
  thread: {
    file: 'stdlib/stage4/thread.runelle',
    summary: 'Native OS threads and bounded worker pool (`thread_spawn`, `thread_join`, `pool_*`).',
    capabilities: ['thread'],
  },
  thread_pool: {
    file: 'stdlib/stage4/thread_pool.runelle',
    summary: 'Portable thread pool and parallel GEMM (`f32`/`q8_0`/`q4_0`/`q4_k`/`q6_k`/`aq2_0`, `runtime-stage4-ecosys.c`).',
    capabilities: ['heap', 'thread'],
  },
  toml_csv: {
    file: 'stdlib/stage4/toml_csv.runelle',
    summary: 'RFC 4180 CSV parser/encoder and TOML v1.0 parser/encoder with duplicate-key and syntax diagnostics.',
    capabilities: ['heap'],
  },
  url_policy: {
    file: 'stdlib/stage4/url_policy.runelle',
    summary: 'Pure-Runelle URL parser and SSRF/origin/constant-time bearer-token security policy checker.',
    capabilities: ['heap'],
  },
  utf8: {
    file: 'stdlib/stage4/utf8.runelle',
    summary: 'Pure-Runelle UTF-8 validation, scalar decoding/encoding, ASCII case folding, boundary-safe truncation, and line wrapping.',
    capabilities: ['heap'],
  },
  vec: {
    file: 'stdlib/stage4/vec.runelle',
    summary: 'Growable checked dynamic `Int32` vector (`vec_new`, `vec_push`, `vec_pop`, `vec_get`, `vec_set`, `vec_len`).',
    capabilities: ['heap'],
  },
  ws: {
    file: 'stdlib/stage4/ws.runelle',
    summary: 'RFC 6455 WebSocket client with pure-Runelle SHA-1, Base64, and frame masking.',
    capabilities: ['clock', 'heap', 'net'],
  },
});

const STDLIB_STAGE4_MODULE_NAMES = Object.freeze(Object.keys(STDLIB_STAGE4_MODULE_META));

const KEYWORD_DOCS = Object.freeze({
  // Unit headers
  program: {
    dialect: 'standard',
    counterpart: 'spell',
    category: 'unit header',
    summary: 'Declares a standalone Runelle program entry unit.',
    detail: 'Standard dialect counterpart of spell keywords `spell` / `system`. May optionally enable `input Bytes` and/or `strings`, import library functions, declare types/constants/services/functions, and terminate with `fn main()` or `return <expr>`.',
  },
  spell: {
    dialect: 'spell',
    counterpart: 'program',
    category: 'unit header',
    summary: 'Declares a standalone Runelle 2.0 / Stage-6 entry unit in spell-like syntax.',
    detail: 'Spell dialect counterpart of standard keyword `program` (alongside `system`). Enables 1:1 spell equivalents (`art`, `form`, `element`, `rune`, `bind`, `foundation`, `channel`, `anchor`, `ward`, `grant`, `access`, `manifest`) compiling to bit-identical `.o` and `.rmi` output.',
  },
  system: {
    dialect: 'spell',
    counterpart: 'program',
    category: 'unit header',
    summary: 'Declares a standalone Runelle entry unit in spell-like syntax.',
    detail: 'Spell dialect counterpart of standard keyword `program` (alongside Stage-6 `spell`). Enables spell keywords (`art`, `form`, `element`, `rune`, `access`, `grant`, `geis`, `foundation`, `channel`, `anchor`, `generate`, `invoke`, plus `wards`/`weaves` profiles).',
  },
  module: {
    dialect: 'standard',
    counterpart: 'domain',
    category: 'unit header',
    summary: 'Declares a reusable Runelle library module (`module <name>`).',
    detail: 'Standard dialect counterpart of spell keyword `domain`. Library modules expose functions, structs, enums, and services via `export` / `pub` and emit content-hashed `.rmi` interfaces in Stage-6.',
  },
  domain: {
    dialect: 'spell',
    counterpart: 'module',
    category: 'unit header',
    summary: 'Declares a reusable Runelle library unit in spell-like syntax (`domain <name>`).',
    detail: 'Spell dialect counterpart of standard keyword `module`. Exposes declarations using `export` / `grant` / `manifest`.',
  },
  job: {
    dialect: 'shared',
    counterpart: null,
    category: 'host job header',
    summary: 'Declares a resource-bounded Runelle host job with capability grants and `limit { ... }` budgets.',
    detail: 'Supports both classic (`fn`, `let`, `drop`) and spell-like (`art`, `bind`, `release`, `authority`) bindings.',
  },
  // Declarations
  fn: {
    dialect: 'standard',
    counterpart: 'art',
    category: 'declaration',
    summary: 'Declares a function (`fn name(param: Type) -> ReturnType { ... }`) or a Stage-6 function pointer type (`fn(T) -> R`).',
    detail: 'Standard dialect counterpart of spell keyword `art`. Supports optional generic type parameters `<T>` / `<T: Trait>`, `requires`/`ensures` contracts, and direct function pointer types `fn(...) -> R` in Stage-6.',
  },
  art: {
    dialect: 'spell',
    counterpart: 'fn',
    category: 'declaration',
    summary: 'Declares a function in spell-like syntax (`art name(param: Type) -> ReturnType`).',
    detail: 'Spell dialect counterpart of standard keyword `fn`. Supports `geis`/`ward` preconditions, `ensures` postconditions, generics `<T>`, and `export art` / `grant art` / `manifest art` in a `domain`.',
  },
  struct: {
    dialect: 'standard',
    counterpart: 'form',
    category: 'type declaration',
    summary: 'Declares a nominal record/struct type (`struct Name { field: Type, ... }` or `struct Name(field: Type, ...)`).',
    detail: 'Standard dialect counterpart of spell keyword `form`. Supports generic parameters `struct Box<T> { val: T }`, SROA register flattening (1–2 scalar fields), and hidden-`sret` ABI (3–8 fields) in Stage-6.',
  },
  form: {
    dialect: 'spell',
    counterpart: 'struct',
    category: 'type declaration',
    summary: 'Declares a nominal record/struct type in spell-like syntax (`form Name { field: Type, ... }` or `form Name(field: Type, ...)`).',
    detail: 'Spell dialect counterpart of standard keyword `struct`. Supports generics `form Box<T> { val: T }`, SROA register flattening, and `.field` projection.',
  },
  enum: {
    dialect: 'standard',
    counterpart: 'element',
    category: 'type declaration',
    summary: 'Declares a nominal tagged sum type (`enum Name { Variant(T), ... }` or `enum Name(Variant, Tagged: Type)`).',
    detail: 'Standard dialect counterpart of spell keyword `element`. Exhaustively dispatched with `match` (`=>` or `->`), supports `?` early-return propagation and `.rmi` `ENUM` export in Stage-6.',
  },
  element: {
    dialect: 'spell',
    counterpart: 'enum',
    category: 'type declaration',
    summary: 'Declares a nominal tagged sum type in spell-like syntax (`element Name { Variant(T), ... }` or `element Name(Variant, Tagged: Type)`).',
    detail: 'Spell dialect counterpart of standard keyword `enum`. Lowered identically to canonical 2-field SROA `(__tag: i64, __val: T)` and matched exhaustively with `match`.',
  },
  service: {
    dialect: 'standard',
    counterpart: 'foundation',
    category: 'Stage-6 lexical service',
    summary: 'Declares a zero-allocation lexical handler interface (`service Name { fn op(...) -> R }`).',
    detail: 'Standard dialect counterpart of spell keyword `foundation`. Bound lexically via `provide Service { op: handler } { ... }` with LIFO unwind and serialized as `RMI1` `SERVICE` records.',
  },
  foundation: {
    dialect: 'spell',
    counterpart: 'service',
    category: 'Stage-6 lexical service',
    summary: 'Declares a zero-allocation lexical handler interface in spell-like syntax (`foundation Name { art op(...) -> R }`).',
    detail: 'Spell dialect counterpart of standard keyword `service`. Bound lexically via `channel Foundation { op: handler } { ... }` with guaranteed LIFO unwind.',
  },
  provide: {
    dialect: 'standard',
    counterpart: 'channel',
    category: 'Stage-6 lexical service scope',
    summary: 'Lexically binds handler functions for a `service` over a block (`provide Svc { op: fn_impl } { ... }`).',
    detail: 'Standard dialect counterpart of spell keyword `channel`. Zero heap allocations; automatically pops handlers in LIFO order on normal exit, early `return`, or `?` propagation.',
  },
  channel: {
    dialect: 'spell',
    counterpart: 'provide',
    category: 'Stage-6 lexical service scope',
    summary: 'Lexically binds handler functions for a `foundation` in spell-like syntax (`channel Fnd { op: art_impl } { ... }`).',
    detail: 'Spell dialect counterpart of standard keyword `provide`. Zero heap allocations with guaranteed LIFO restore on normal exit, early `return`, or `?`.',
  },
  tether: {
    dialect: 'standard',
    counterpart: 'anchor',
    category: 'Stage-6 memory safety',
    summary: 'Pins a 64-bit generational `Handle` over a lexical scope (`tether h as p, n { ... }`).',
    detail: 'Standard dialect counterpart of spell keyword `anchor`. Binds raw pointer `p: u64` and byte length `n: u64` for inline bounds-checked `ptr_get8`/`ptr_set8`/`ptr_get64`/`ptr_set64`/`ptr_getf64`/`ptr_setf64` access; freeing or reallocating `h` while tethered traps with `exit 2`.',
  },
  anchor: {
    dialect: 'spell',
    counterpart: 'tether',
    category: 'Stage-6 memory safety',
    summary: 'Pins a 64-bit generational `Handle` over a lexical scope in spell-like syntax (`anchor h as p, n { ... }`).',
    detail: 'Spell dialect counterpart of standard keyword `tether`. Binds `(p: u64, n: u64)` and guarantees LIFO untethering on block exit, early `return`, or `?`.',
  },
  as: {
    dialect: 'shared',
    counterpart: null,
    category: 'binding / cast',
    summary: 'Introduces bound pointer/length names in `tether h as p, n { ... }` / `anchor h as p, n { ... }` or explicit type casts.',
    detail: 'In Stage-6 tethering, binds the pinned raw address (`u64`) and byte length (`u64`) for the duration of the lexical scope.',
  },
  collection: {
    dialect: 'shared',
    counterpart: null,
    category: 'type declaration',
    summary: 'Declares a fixed-capacity homogeneous collection (`collection Name(ElemType, Capacity)`).',
    detail: 'Supports `.size()`, `.push(v)`, `.at(i)`, `.fold(seed, fn)`, `.map(fn)`, `.filter(fn)`, `.any(fn)`, `.all(fn)` with capacity up to 64.',
  },
  const: {
    dialect: 'standard',
    counterpart: 'rune',
    category: 'constant declaration',
    summary: 'Declares a compile-time evaluated typed constant (`const NAME: i64 = expr` / `const NAME: Int = expr;`).',
    detail: 'Standard dialect counterpart of spell keyword `rune`. Evaluated deterministically at compile time for integer, float, and boolean constants.',
  },
  rune: {
    dialect: 'spell',
    counterpart: 'const',
    category: 'constant declaration',
    summary: 'Declares a compile-time evaluated typed constant in spell-like syntax (`rune name: i64 = expr` / `rune name: Int = expr;`).',
    detail: 'Spell dialect counterpart of standard keyword `const`. Evaluated deterministically at compile time.',
  },
  let: {
    dialect: 'standard',
    counterpart: 'bind',
    category: 'binding',
    summary: 'Binds a local immutable or mutable (`let mut`) value (`let name: Type = expr`).',
    detail: 'Standard dialect counterpart of spell keyword `bind`. Used in Stage-4/Stage-6 functions and linearly tracked in host `job` units.',
  },
  bind: {
    dialect: 'spell',
    counterpart: 'let',
    category: 'binding',
    summary: 'Binds a local immutable or mutable (`bind mut`) value in spell-like syntax (`bind name: Type = expr`).',
    detail: 'Spell dialect counterpart of standard keyword `let`. Used in Stage-4/Stage-6 `art` bodies and linearly tracked in host `job` units.',
  },
  import: {
    dialect: 'standard',
    counterpart: 'access',
    category: 'module import',
    summary: 'Imports an exported symbol or module interface (`import moduleName.symbol`).',
    detail: 'Standard dialect counterpart of spell keyword `access`. In Stage-6, cross-module ABI signatures are also resolved from `.rmi` files via `--import-rmi`.',
  },
  access: {
    dialect: 'spell',
    counterpart: 'import',
    category: 'module import',
    summary: 'Imports an exported symbol from a `domain` or `module` in spell-like syntax (`access domainName.symbol`).',
    detail: 'Spell dialect counterpart of standard keyword `import`.',
  },
  export: {
    dialect: 'shared',
    counterpart: 'manifest',
    category: 'visibility modifier',
    summary: 'Marks a `fn`/`art`, `struct`/`form`, `enum`/`element`, or `service`/`foundation` as publicly exported (`STB_GLOBAL` + `.rmi` entry).',
    detail: 'Aliases include `pub` (standard) and `grant` / `manifest` (spell) in Stage-6.',
  },
  pub: {
    dialect: 'standard',
    counterpart: 'manifest',
    category: 'visibility modifier',
    summary: 'Marks a Stage-6 declaration as publicly exported (`pub fn`, `pub struct`, `pub enum`, `pub service`).',
    detail: 'Standard visibility alias for `export`; spell equivalents are `grant` and `manifest`.',
  },
  manifest: {
    dialect: 'spell',
    counterpart: 'export',
    category: 'visibility modifier',
    summary: 'Marks a Stage-6 Spell declaration as publicly exported (`manifest art`, `manifest form`, `manifest element`, `manifest foundation`).',
    detail: 'Spell dialect counterpart of `export` / `pub` (alongside `grant`).',
  },
  trait: {
    dialect: 'shared',
    counterpart: null,
    category: 'trait declaration',
    summary: 'Declares a static-dispatch trait interface (`trait Name { fn|art method(self, ...) -> R }`).',
    detail: 'Constrains generic type parameters `<T: Trait>` and is implemented with `impl Trait for Type { ... }` or spell `grant Trait for Type { ... }` with zero vtables.',
  },
  impl: {
    dialect: 'standard',
    counterpart: 'grant',
    category: 'trait / inherent implementation',
    summary: 'Implements inherent methods (`impl Type { ... }`) or a trait (`impl Trait for Type { ... }` / `impl Trait for Type = fn;`).',
    detail: 'Standard dialect counterpart of spell keyword `grant`. Compiles to static zero-vtable dispatch in Stage-6.',
  },
  grant: {
    dialect: 'spell',
    counterpart: 'impl',
    category: 'trait implementation / export',
    summary: 'Implements a trait in spell syntax (`grant Trait for Type { ... }` / `grant Trait for Type = art;`) or exports a spell declaration (`grant art`).',
    detail: 'Spell dialect counterpart of standard `impl` (for `grant Trait for Type`) and `export` (for `grant art`/`form`/`element`/`foundation`).',
  },
  for: {
    dialect: 'shared',
    counterpart: null,
    category: 'trait implementation',
    summary: 'Specifies the target concrete type in an `impl` or `grant` declaration (`impl|grant Trait for Type { ... }`).',
    detail: 'Connects a trait to the concrete type being implemented.',
  },
  self: {
    dialect: 'shared',
    counterpart: null,
    category: 'receiver parameter',
    summary: 'Receiver value parameter inside `trait`, `impl`, or `grant` method definitions (`fn score(self) -> i64`).',
    detail: 'Allows method-call syntax (`x.score()`) lowered via static dispatch.',
  },
  // Contracts
  geis: {
    dialect: 'spell',
    counterpart: 'requires',
    category: 'contract clause',
    summary: 'Runtime safety guard and precondition contract (`geis(cond)` / `geis <Bool expr>`).',
    detail: 'Spell dialect counterpart of standard keyword `requires` (and paired with `ward` in Stage-6). Falsification deterministically traps (`exit 2` in Stage-6, `Contract` fault in Stage-3) and is verified statically by `cli.js verify`.',
  },
  requires: {
    dialect: 'standard',
    counterpart: 'geis',
    category: 'contract clause',
    summary: 'Runtime guard and prover precondition contract clause (`requires <Bool expr>`).',
    detail: 'Standard dialect counterpart of spell keyword `geis`. Must evaluate to `Bool` using function parameters; rejected inside `system`/`domain` units (use `geis` instead).',
  },
  ensures: {
    dialect: 'shared',
    counterpart: null,
    category: 'contract clause',
    summary: 'Postcondition contract clause (`ensures <Bool expr>`) verified against parameters and implicit `result`.',
    detail: 'Available in both standard (`program`/`module`) and spell (`system`/`domain`) dialects.',
  },
  result: {
    dialect: 'shared',
    counterpart: null,
    category: 'contract identifier',
    summary: 'Implicit return value binding available inside `ensures` postcondition clauses.',
    detail: 'Has the declared return type of the enclosing `fn`/`art`.',
  },
  // Spell markers & profiles
  generate: {
    dialect: 'spell',
    counterpart: null,
    category: 'constructor marker',
    summary: 'Explicit nominal value constructor marker in spell-like syntax (`generate Form(...)` or `generate Element.Variant(...)`).',
    detail: 'Spell-only marker introducing struct (`form`) or enum (`element`) construction. Reserved inside `system`/`domain` units.',
  },
  invoke: {
    dialect: 'spell',
    counterpart: null,
    category: 'call marker',
    summary: 'Contextual explicit call marker in spell-like syntax (`invoke fnName(...)`).',
    detail: 'Optional prefix before ordinary function calls or built-in scalar operators inside `system`/`domain` units.',
  },
  wards: {
    dialect: 'spell',
    counterpart: null,
    category: 'profile header',
    summary: 'Enables inline `ward [cond] { body }` guarded expressions in a `system wards` unit.',
    detail: 'Standalone scalar spell profile enabling runtime-checked `ward` guards.',
  },
  ward: {
    dialect: 'spell',
    counterpart: 'geis',
    category: 'guard / contract',
    summary: 'Runtime safety guard in spell syntax: Stage-6 `ward(cond)` (traps `exit 2`, ↔ `geis(cond)`) or Stage-3 `ward [BoolCond] { BodyExpr }`.',
    detail: 'Spell counterpart of `geis` in Stage-6; evaluates condition and deterministically traps on `false`.',
  },
  weaves: {
    dialect: 'spell',
    counterpart: null,
    category: 'profile header',
    summary: 'Enables pipeline composition declarations (`weave name(x: T) -> U = stage1 -> stage2;`) in a `system weaves` unit.',
    detail: 'Standalone scalar spell profile compiling chained unary function stages with zero extra runtime opcodes.',
  },
  weave: {
    dialect: 'spell',
    counterpart: null,
    category: 'pipeline declaration',
    summary: 'Declares a linear stage pipeline (`weave name(x: T) -> U = f -> g;`).',
    detail: 'Requires `system weaves`. Composes 2 to 31 unary functions left-to-right.',
  },
  // Control flow & capabilities
  if: {
    dialect: 'shared',
    counterpart: null,
    category: 'control flow',
    summary: 'Conditional expression or statement (`if <Bool> { ... } else { ... }`).',
    detail: 'In expression position both branches must produce the same type; lowers to block-parameter SSA CFG in Stage-6.',
  },
  else: {
    dialect: 'shared',
    counterpart: null,
    category: 'control flow',
    summary: 'False branch of an `if ... { ... } else { ... }` expression or statement.',
    detail: 'In expression position, must have the same result type as the `if` branch.',
  },
  match: {
    dialect: 'shared',
    counterpart: null,
    category: 'control flow',
    summary: 'Exhaustive pattern match over an `enum`/`element` or scalar (`match val { Variant(x) => expr, _ => expr }`).',
    detail: 'Compile-time exhaustiveness checked in Stage-6 (and Stage-3 `match(val) { Variant(x) -> expr }`); all arms merge into block-parameter SSA.',
  },
  return: {
    dialect: 'shared',
    counterpart: null,
    category: 'control flow',
    summary: 'Returns a value from a `fn`/`art`, `program`/`system`/`spell` entry, or `job`.',
    detail: 'In Stage-6, early `return` automatically unwinds all active lexical `provide`/`channel` and `tether`/`anchor` scopes in LIFO order.',
  },
  repeat: {
    dialect: 'shared',
    counterpart: null,
    category: 'bounded loop',
    summary: 'Fuel-bounded counted fold loop: `repeat(count: Int, seed: T, stepFn) -> T`.',
    detail: 'Invokes `stepFn(acc: T, index: Int) -> T` for `index = 0 .. count - 1`. Negative `count` traps with `Limit`. Guarantees termination under Runelle fuel limits.',
  },
  input: {
    dialect: 'shared',
    counterpart: null,
    category: 'capability',
    summary: 'Enables byte input (`program input Bytes` / `system input Bytes`) and reads the input buffer (`input()`).',
    detail: 'Provides bounded byte access (up to 256 bytes) via `input()`, `length(buf)`, and `byte(buf, idx)`.',
  },
  strings: {
    dialect: 'shared',
    counterpart: null,
    category: 'capability',
    summary: 'Header capability flag enabling `String` literals and `${var}` interpolation (`program strings` / `system strings`).',
    detail: 'Enables bounded single-line UTF-8 string literals (max 4,096 bytes) and `Int`/`Bool` interpolation in Stage-3; strings are always first-class in Stage-6.',
  },
  // Job keywords
  limit: {
    dialect: 'shared',
    counterpart: null,
    category: 'job budget',
    summary: 'Declares hard execution budgets on a `job`: `limit { elapsed = ..., live = ..., calls = ..., tokens = ... }`.',
    detail: 'Enforces wall-clock time (`ms`/`s`), live memory (`B`/`KiB`/`MiB`), host call count, and token limits.',
  },
  await: {
    dialect: 'shared',
    counterpart: null,
    category: 'host call',
    summary: 'Awaits a granted host capability call inside a `job` (`await grant.op(...)?`).',
    detail: 'Every host operation is explicitly granted as a `job` parameter and checked against `limit`.',
  },
  move: {
    dialect: 'shared',
    counterpart: null,
    category: 'ownership',
    summary: 'Explicitly transfers ownership of a linear `Owned<PrivateText>` binding in a `job`.',
    detail: 'Using a binding after `move` or `drop`/`release` fails statically with ownership error `OWN02`.',
  },
  drop: {
    dialect: 'standard',
    counterpart: 'release',
    category: 'ownership',
    summary: 'Explicitly releases a linear owned binding inside a `job` (`drop name`).',
    detail: 'Standard dialect counterpart of spell keyword `release`.',
  },
  release: {
    dialect: 'spell',
    counterpart: 'drop',
    category: 'ownership',
    summary: 'Explicitly releases a linear owned binding inside a spell-style `job` (`release name`).',
    detail: 'Spell dialect counterpart of standard keyword `drop`.',
  },
  parallel: {
    dialect: 'shared',
    counterpart: null,
    category: 'concurrency',
    summary: 'Executes two non-conflicting host read/snapshot statements concurrently in a `job`.',
    detail: 'Requires disjoint capability kinds (`snapshot` and `read`) whose combined byte budget fits within `live`.',
  },
  authority: {
    dialect: 'spell',
    counterpart: null,
    category: 'capability marker',
    summary: 'Contextual capability marker before modern `Host.*` grant parameters in a `job`.',
    detail: 'Only permitted on modern `Host.Read`/`Host.Transform`/`Host.Notify` job parameters; rejected in pure `system`/`domain` units.',
  },
  true: {
    dialect: 'shared',
    counterpart: null,
    category: 'boolean literal',
    summary: 'Boolean literal `true: Bool`.',
    detail: 'Constant of type `Bool`.',
  },
  false: {
    dialect: 'shared',
    counterpart: null,
    category: 'boolean literal',
    summary: 'Boolean literal `false: Bool`.',
    detail: 'Constant of type `Bool`.',
  },
  // Stage-4 / Stage-6 imperative & GPU kernel keywords
  while: {
    dialect: 'shared',
    counterpart: null,
    category: 'control flow',
    summary: 'Imperative conditional loop (`while cond { ... }`) with `break` and `continue` support.',
    detail: 'Available in Stage-4 and Stage-6 native programs; structured loop brackets drive linear-scan live intervals and bounds refinement in Stage-6.',
  },
  break: {
    dialect: 'shared',
    counterpart: null,
    category: 'control flow',
    summary: 'Exits the innermost enclosing `while` loop.',
    detail: 'Supported in Stage-4 and Stage-6 native programs.',
  },
  continue: {
    dialect: 'shared',
    counterpart: null,
    category: 'control flow',
    summary: 'Skips the remainder of the current `while` loop iteration and re-evaluates the condition.',
    detail: 'Supported in Stage-4 and Stage-6 native programs.',
  },
  mut: {
    dialect: 'shared',
    counterpart: null,
    category: 'mutability modifier',
    summary: 'Marks a local binding mutable (`let mut x: i64 = 0i64` / `bind mut x = 0`).',
    detail: 'Mutated via `x = expr` (Stage-6 & Stage-4) or `set x = expr` (Stage-4).',
  },
  set: {
    dialect: 'shared',
    counterpart: null,
    category: 'Stage-4 assignment',
    summary: 'Reassigns a mutable local binding (`set x = expr`).',
    detail: 'Common in Stage-4 imperative code; migrate to direct `x = expr` assignment in Stage-6.',
  },
  extern: {
    dialect: 'shared',
    counterpart: null,
    category: 'FFI declaration',
    summary: 'Declares an external C runtime function (`extern fn r6_alloc(bytes: u64) -> Handle` or `extern fn r4_alloc(bytes: Int) -> Int`).',
    detail: 'Tracked automatically by `tools/verify/effect-check.js` for capability and fault verification.',
  },
  aspect: {
    dialect: 'spell',
    counterpart: 'enum',
    category: 'type declaration',
    summary: 'Declares a tagged sum type in Stage-4 spell-like syntax (`aspect Name { Variant, ... }`).',
    detail: 'Spell dialect counterpart of `enum` (use `element` in Stage-6 and Stage-3).',
  },
  kernel: {
    dialect: 'standard',
    counterpart: 'incantation',
    category: 'GPU kernel modifier',
    summary: 'Declares a checked GPU kernel compiled directly to PTX 8.0+ (`kernel fn name(...) -> i32 { ... }`).',
    detail: 'Standard dialect counterpart of spell keyword `incantation`. Compiled by `runellec-ptx`.',
  },
  incantation: {
    dialect: 'spell',
    counterpart: 'kernel',
    category: 'GPU kernel modifier',
    summary: 'Declares a checked GPU kernel in spell-like syntax (`incantation art name(...) -> i32 { ... }`).',
    detail: 'Spell dialect counterpart of standard keyword `kernel`. Compiled by `runellec-ptx`.',
  },
  '//@needs': {
    dialect: 'shared',
    counterpart: '//@invokes',
    category: 'effect pragma',
    summary: 'Declares allowed runtime capabilities on a function (`//@needs fs, net, clock, heap, io, media, proc, env, thread`).',
    detail: 'Verified statically and transitively by `tools/verify/effect-check.js` and live LSP diagnostics.',
  },
  '//@invokes': {
    dialect: 'spell',
    counterpart: '//@needs',
    category: 'effect pragma',
    summary: 'Spell alias for `//@needs` declaring allowed runtime capabilities on a function.',
    detail: 'Verified statically and transitively by `tools/verify/effect-check.js`.',
  },
  '//@pure': {
    dialect: 'shared',
    counterpart: '//@still',
    category: 'effect pragma',
    summary: 'Asserts a function transitively invokes zero side-effecting capabilities.',
    detail: 'Any transitive call to an effectful extern triggers a `PureViolation` diagnostic.',
  },
  '//@still': {
    dialect: 'spell',
    counterpart: '//@pure',
    category: 'effect pragma',
    summary: 'Spell alias for `//@pure` asserting zero transitive runtime capabilities.',
    detail: 'Any transitive call to an effectful extern triggers a `PureViolation` diagnostic.',
  },
  '//@fails': {
    dialect: 'shared',
    counterpart: '//@faults',
    category: 'effect pragma',
    summary: 'Declares allowed trap/fault classes (`//@fails overflow, div0, bounds, geis, io, abort`).',
    detail: 'Verified transitively by `tools/verify/effect-check.js` and live LSP diagnostics.',
  },
  '//@faults': {
    dialect: 'spell',
    counterpart: '//@fails',
    category: 'effect pragma',
    summary: 'Spell alias for `//@fails` declaring allowed trap/fault classes.',
    detail: 'Verified transitively by `tools/verify/effect-check.js`.',
  },
});

const BUILTIN_DOCS = Object.freeze({
  add: {
    signature: 'fn add(a: Int, b: Int) -> Int',
    summary: 'Checked signed 32-bit integer addition (`a + b`).',
    detail: 'Traps with `Overflow` if the result exceeds `[-2147483648, 2147483647]`.',
  },
  sub: {
    signature: 'fn sub(a: Int, b: Int) -> Int',
    summary: 'Checked signed 32-bit integer subtraction (`a - b`).',
    detail: 'Traps with `Overflow` if the result exceeds `[-2147483648, 2147483647]`.',
  },
  mul: {
    signature: 'fn mul(a: Int, b: Int) -> Int',
    summary: 'Checked signed 32-bit integer multiplication (`a * b`).',
    detail: 'Traps with `Overflow` if the product exceeds `[-2147483648, 2147483647]`.',
  },
  div: {
    signature: 'fn div(a: Int, b: Int) -> Int',
    summary: 'Checked signed 32-bit truncated integer division (`a / b`).',
    detail: 'Traps with `Division` when `b == 0` and with `Overflow` for `-2147483648 / -1`.',
  },
  rem: {
    signature: 'fn rem(a: Int, b: Int) -> Int',
    summary: 'Checked signed 32-bit truncated remainder (`a % b`).',
    detail: 'Traps on division by zero or `INT32_MIN % -1`.',
  },
  mod: {
    signature: 'fn mod(a: Int, b: Int) -> Int',
    summary: 'Checked signed 32-bit modulo (`a % b`).',
    detail: 'Traps on division by zero or `INT32_MIN % -1`.',
  },
  band: {
    signature: 'fn band(a: Int, b: Int) -> Int',
    summary: 'Bitwise AND on 32-bit integers (`a & b`).',
    detail: 'Pure operation (zero capabilities, zero faults).',
  },
  bor: {
    signature: 'fn bor(a: Int, b: Int) -> Int',
    summary: 'Bitwise OR on 32-bit integers (`a | b`).',
    detail: 'Pure operation (zero capabilities, zero faults).',
  },
  bxor: {
    signature: 'fn bxor(a: Int, b: Int) -> Int',
    summary: 'Bitwise XOR on 32-bit integers (`a ^ b`).',
    detail: 'Pure operation (zero capabilities, zero faults).',
  },
  shl: {
    signature: 'fn shl(a: Int, n: Int) -> Int',
    summary: 'Logical left shift (`a << n`).',
    detail: 'Pure bitwise shift operation.',
  },
  shr: {
    signature: 'fn shr(a: Int, n: Int) -> Int',
    summary: 'Right shift (`a >> n`).',
    detail: 'Pure bitwise shift operation.',
  },
  lt: {
    signature: 'fn lt(a: Int, b: Int) -> Bool',
    summary: 'Signed 32-bit less-than comparison (`a < b`).',
    detail: 'Returns `true` if `a` is strictly less than `b`, otherwise `false`.',
  },
  eq: {
    signature: 'fn eq(a: Int, b: Int) -> Bool',
    summary: 'Signed 32-bit equality comparison (`a == b`).',
    detail: 'Returns `true` if `a` equals `b`, otherwise `false`.',
  },
  not: {
    signature: 'fn not(x: Bool) -> Bool',
    summary: 'Logical boolean negation (`!x`).',
    detail: 'Returns `true` when `x` is `false`, and `false` when `x` is `true`.',
  },
  input: {
    signature: 'fn input() -> Bytes',
    summary: 'Returns the read-only input byte buffer (requires `input Bytes` header).',
    detail: 'Maximum length is 256 bytes.',
  },
  length: {
    signature: 'fn length(buf: Bytes) -> Int',
    summary: 'Returns the byte length of `buf: Bytes` (requires `input Bytes` header).',
    detail: 'Always returns an `Int` in `[0, 256]`.',
  },
  byte: {
    signature: 'fn byte(buf: Bytes, index: Int) -> Int',
    summary: 'Returns unsigned byte value (`0`–`255`) at `index` in `buf: Bytes`.',
    detail: 'Traps with `Bounds` if `index < 0` or `index >= length(buf)`.',
  },
  size: {
    signature: 'method collection.size() -> Int',
    summary: 'Returns the current element count of a `collection`.',
    detail: 'Always between `0` and the collection capacity.',
  },
  push: {
    signature: 'method collection.push(elem: E) -> Collection',
    summary: 'Returns a new collection with `elem` appended.',
    detail: 'Traps with `Capacity` if the collection is already full.',
  },
  at: {
    signature: 'method collection.at(index: Int) -> E',
    summary: 'Returns the element at `index` in a `collection`.',
    detail: 'Traps with `Bounds` if `index` is out of range.',
  },
  fold: {
    signature: 'method collection.fold(seed: A, stepFn: (A, E, Int) -> A) -> A',
    summary: 'Reduces all elements in order using `stepFn(acc, elem, idx)`.',
    detail: 'Bounded by collection size and execution fuel.',
  },
  map: {
    signature: 'method collection.map([DestType,] fn: (E, Int) -> U) -> DestType',
    summary: 'Transforms every element of a `collection` using `fn(elem, idx)`.',
    detail: 'Optional target collection type must have capacity `>=` source capacity.',
  },
  filter: {
    signature: 'method collection.filter(pred: (E, Int) -> Bool) -> Collection',
    summary: 'Keeps elements where `pred(elem, idx)` returns `true`.',
    detail: 'Preserves element order and collection type.',
  },
  any: {
    signature: 'method collection.any(pred: (E, Int) -> Bool) -> Bool',
    summary: 'Returns `true` if `pred(elem, idx)` holds for at least one element.',
    detail: 'Short-circuits on the first matching element.',
  },
  all: {
    signature: 'method collection.all(pred: (E, Int) -> Bool) -> Bool',
    summary: 'Returns `true` if `pred(elem, idx)` holds for every element.',
    detail: 'Returns `true` on an empty collection.',
  },
});

const STAGE6_INTRINSIC_DOCS = Object.freeze({
  // Inline bounds-checked tethered pointer intrinsics
  ptr_get8: {
    signature: 'fn ptr_get8(p: u64, idx: u64, len: u64) -> i64',
    summary: 'Reads unsigned byte (`0`–`255`) at `p[idx]` inside a `tether`/`anchor` scope with inline bounds check (`idx < len`).',
    detail: 'Emits inline `IR_MEM_BOUNDS` + `IR_MEM_LOAD` (elided when proven safe by loop refinement). Traps with `exit 2` on out-of-bounds.',
    category: 'Stage-6 tether intrinsic',
  },
  ptr_set8: {
    signature: 'fn ptr_set8(p: u64, idx: u64, len: u64, val: i64) -> i64',
    summary: 'Writes low byte of `val` to `p[idx]` inside a `tether`/`anchor` scope with inline bounds check (`idx < len`).',
    detail: 'Emits inline `IR_MEM_BOUNDS` + `IR_MEM_STORE`. Traps with `exit 2` on out-of-bounds.',
    category: 'Stage-6 tether intrinsic',
  },
  ptr_get64: {
    signature: 'fn ptr_get64(p: u64, idx: u64, len: u64) -> i64',
    summary: 'Reads 64-bit signed integer at 8-byte element index `idx` (`p + idx * 8`) inside a `tether`/`anchor` scope (`idx < len`).',
    detail: 'Pass `n / 8u64` as element count `len` when `n` is the byte length. Traps with `exit 2` on out-of-bounds.',
    category: 'Stage-6 tether intrinsic',
  },
  ptr_set64: {
    signature: 'fn ptr_set64(p: u64, idx: u64, len: u64, val: i64) -> i64',
    summary: 'Writes 64-bit signed integer `val` at 8-byte element index `idx` inside a `tether`/`anchor` scope (`idx < len`).',
    detail: 'Pass `n / 8u64` as element count `len`. Traps with `exit 2` on out-of-bounds.',
    category: 'Stage-6 tether intrinsic',
  },
  ptr_getf64: {
    signature: 'fn ptr_getf64(p: u64, idx: u64, len: u64) -> f64',
    summary: 'Reads unboxed IEEE-754 `f64` at 8-byte element index `idx` inside a `tether`/`anchor` scope (`idx < len`).',
    detail: 'Pass `n / 8u64` as element count `len`. Traps with `exit 2` on out-of-bounds.',
    category: 'Stage-6 tether intrinsic',
  },
  ptr_setf64: {
    signature: 'fn ptr_setf64(p: u64, idx: u64, len: u64, val: f64) -> i64',
    summary: 'Writes unboxed IEEE-754 `f64` `val` at 8-byte element index `idx` inside a `tether`/`anchor` scope (`idx < len`).',
    detail: 'Pass `n / 8u64` as element count `len`. Traps with `exit 2` on out-of-bounds.',
    category: 'Stage-6 tether intrinsic',
  },
  // 128-bit SIMD v2f64 intrinsics
  v2f64_splat: {
    signature: 'fn v2f64_splat(v: f64) -> v2f64',
    summary: 'Broadcasts scalar `f64` `v` into both lanes of a 128-bit `v2f64` SIMD vector.',
    detail: 'Lowers to `IR_VSPLAT` (`unpcklpd` on x86-64 SSE2, `dup.2d` on ARM64 NEON).',
    category: 'Stage-6 SIMD intrinsic',
  },
  v2f64_make: {
    signature: 'fn v2f64_make(a: f64, b: f64) -> v2f64',
    summary: 'Constructs a 128-bit `v2f64` vector `[a, b]` from two `f64` lanes.',
    detail: 'Lowers to `IR_VMAKE2` (`unpcklpd` on x86-64 SSE2, `ins.d` on ARM64 NEON).',
    category: 'Stage-6 SIMD intrinsic',
  },
  v2f64_lo: {
    signature: 'fn v2f64_lo(v: v2f64) -> f64',
    summary: 'Extracts lane 0 (low `f64`) from a `v2f64` SIMD vector.',
    detail: 'Lowers to `IR_VEXT0` (zero-cost register alias on x86-64 SSE2 / ARM64 NEON).',
    category: 'Stage-6 SIMD intrinsic',
  },
  v2f64_hi: {
    signature: 'fn v2f64_hi(v: v2f64) -> f64',
    summary: 'Extracts lane 1 (high `f64`) from a `v2f64` SIMD vector.',
    detail: 'Lowers to `IR_VEXT1` (`unpckhpd` on x86-64 SSE2, `ins.d` on ARM64 NEON).',
    category: 'Stage-6 SIMD intrinsic',
  },
  v2f64_sqrt: {
    signature: 'fn v2f64_sqrt(v: v2f64) -> v2f64',
    summary: 'Computes lane-wise IEEE-754 square root across both `f64` lanes of `v`.',
    detail: 'Lowers to `sqrtpd` (x86-64 SSE2) / `fsqrt.2d` (ARM64 NEON).',
    category: 'Stage-6 SIMD intrinsic',
  },
  v2f64_hsum: {
    signature: 'fn v2f64_hsum(v: v2f64) -> f64',
    summary: 'Computes horizontal sum `v[0] + v[1]` of a `v2f64` SIMD vector.',
    detail: 'Lowers to `IR_VHSUM` (`unpckhpd` + `addsd` on x86-64 SSE2, `faddp` on ARM64 NEON).',
    category: 'Stage-6 SIMD intrinsic',
  },
  // 128-bit SIMD v4f32 intrinsics
  v4f32_splat: {
    signature: 'fn v4f32_splat(v: f32) -> v4f32',
    summary: 'Broadcasts scalar `f32` `v` into all four lanes of a 128-bit `v4f32` SIMD vector.',
    detail: 'Lowers to `IR_VSPLAT` (`shufps`/`pshufd` on x86-64 SSE, `dup.4s` on ARM64 NEON).',
    category: 'Stage-6 SIMD intrinsic',
  },
  v4f32_make: {
    signature: 'fn v4f32_make(a: f32, b: f32, c: f32, d: f32) -> v4f32',
    summary: 'Constructs a 128-bit `v4f32` vector `[a, b, c, d]` from four `f32` lanes.',
    detail: 'Lowers to `IR_VPACK2_F32` + `IR_VMOVLH` (`unpcklps` + `movlhps` on x86-64 SSE, NEON `ins.s` on ARM64).',
    category: 'Stage-6 SIMD intrinsic',
  },
  v4f32_sqrt: {
    signature: 'fn v4f32_sqrt(v: v4f32) -> v4f32',
    summary: 'Computes lane-wise IEEE-754 square root across all four `f32` lanes of `v`.',
    detail: 'Lowers to `sqrtps` (x86-64 SSE) / `fsqrt.4s` (ARM64 NEON).',
    category: 'Stage-6 SIMD intrinsic',
  },
  v4f32_hsum: {
    signature: 'fn v4f32_hsum(v: v4f32) -> f32',
    summary: 'Computes horizontal sum `v[0] + v[1] + v[2] + v[3]` of a `v4f32` SIMD vector.',
    detail: 'Lowers to `IR_VHSUM` on x86-64 SSE / ARM64 NEON `faddp`.',
    category: 'Stage-6 SIMD intrinsic',
  },
  // Scalar Stage-6 math & conversion intrinsics
  sqrt: {
    signature: 'fn sqrt(x: f64 | f32 | v2f64 | v4f32) -> f64 | f32 | v2f64 | v4f32',
    summary: 'Hardware IEEE-754 square root (`sqrtsd`/`sqrtss`/`sqrtpd`/`sqrtps` or ARM64 `fsqrt`).',
    detail: 'Polymorphic over `f64`, `f32`, `v2f64`, and `v4f32` with zero `libm` dependency.',
    category: 'Stage-6 math intrinsic',
  },
  write_byte: {
    signature: 'fn write_byte(b: i64) -> i64',
    summary: 'Writes a single byte to stdout (supported in both object mode and zero-linker `--emit-exe` ELF64).',
    detail: 'Lowers to `IR_WRITE_BYTE` (`syscall 1` in `--emit-exe` or `r6_write_byte` when linked).',
    category: 'Stage-6 I/O intrinsic',
  },
  f64_from_i64: {
    signature: 'fn f64_from_i64(v: i64) -> f64',
    summary: 'Converts signed 64-bit integer `i64` to IEEE-754 `f64` (`cvtsi2sd` / `scvtf`).',
    detail: 'Stage-6 scalar conversion intrinsic (equivalent to `f64(v)`).',
    category: 'Stage-6 cast intrinsic',
  },
  f64_from_u64: {
    signature: 'fn f64_from_u64(v: u64) -> f64',
    summary: 'Converts unsigned 64-bit integer `u64` to IEEE-754 `f64`.',
    detail: 'Stage-6 scalar conversion intrinsic.',
    category: 'Stage-6 cast intrinsic',
  },
  f64_from_i32: {
    signature: 'fn f64_from_i32(v: i32) -> f64',
    summary: 'Converts signed 32-bit integer `i32` to IEEE-754 `f64`.',
    detail: 'Stage-6 scalar conversion intrinsic.',
    category: 'Stage-6 cast intrinsic',
  },
  f32_from_f64: {
    signature: 'fn f32_from_f64(v: f64) -> f32',
    summary: 'Narrows IEEE-754 `f64` to `f32` (`cvtsd2ss` / `fcvt`).',
    detail: 'Stage-6 scalar conversion intrinsic.',
    category: 'Stage-6 cast intrinsic',
  },
  f64_from_f32: {
    signature: 'fn f64_from_f32(v: f32) -> f64',
    summary: 'Widens IEEE-754 `f32` to `f64` (`cvtss2sd` / `fcvt`).',
    detail: 'Stage-6 scalar conversion intrinsic.',
    category: 'Stage-6 cast intrinsic',
  },
  i64_from_f64: {
    signature: 'fn i64_from_f64(v: f64) -> i64',
    summary: 'Truncates IEEE-754 `f64` toward zero to signed `i64` (`cvttsd2si` / `fcvtzs`).',
    detail: 'Stage-6 scalar conversion intrinsic.',
    category: 'Stage-6 cast intrinsic',
  },
});

const STAGE6_RUNTIME_DOCS = Object.freeze({
  // 64-bit generational segmented virtual heap
  r6_alloc: {
    signature: 'extern fn r6_alloc(bytes: u64) -> Handle',
    summary: 'Allocates a zero-initialized `bytes`-byte buffer in the 64-bit generational virtual heap.',
    detail: 'Returns `(gen24 << 40) | slot40`. Buffers `>= 64 KiB` use OS virtual memory (no 128 MiB cap). Non-escaping fixed allocs lower to stack/region frames automatically.',
  },
  r6_realloc: {
    signature: 'extern fn r6_realloc(h: Handle, new_bytes: u64) -> Handle',
    summary: 'Resizes generational handle `h` to `new_bytes` bytes (zero-filling any growth).',
    detail: 'Traps with `exit 2` if `h` is invalid, stale, or currently pinned by `tether`/`anchor`.',
  },
  r6_free: {
    signature: 'extern fn r6_free(h: Handle) -> i64',
    summary: 'Releases generational handle `h` and increments its 24-bit slot generation.',
    detail: 'Traps with `exit 2` on double-free, invalid handle, or if `h` is actively tethered.',
  },
  r6_len: {
    signature: 'extern fn r6_len(h: Handle) -> u64',
    summary: 'Returns the exact byte length of generational handle `h`.',
    detail: 'Traps with `exit 2` if `h` is null, invalid, or stale.',
  },
  r6_copy: {
    signature: 'extern fn r6_copy(dst: Handle, dst_off: u64, src: Handle, src_off: u64, n: u64) -> i64',
    summary: 'Bounds-checked byte copy of `n` bytes from `src[src_off..]` to `dst[dst_off..]`.',
    detail: 'Overlap-safe (`memmove`). Traps with `exit 2` on invalid handles or out-of-bounds ranges.',
  },
  r6_get8: {
    signature: 'extern fn r6_get8(h: Handle, idx: u64) -> i64',
    summary: 'Reads unsigned byte (`0`–`255`) at byte offset `idx` in handle `h`.',
    detail: 'Generationally and bounds checked; traps with `exit 2` on stale handle or OOB.',
  },
  r6_set8: {
    signature: 'extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64',
    summary: 'Writes low byte of `v` at byte offset `idx` in handle `h`.',
    detail: 'Generationally and bounds checked; traps with `exit 2` on stale handle or OOB.',
  },
  r6_get32: {
    signature: 'extern fn r6_get32(h: Handle, idx: u64) -> i64',
    summary: 'Reads little-endian signed 32-bit integer at 4-byte element index `idx` in handle `h`.',
    detail: 'Sign-extends to `i64`. Traps with `exit 2` on stale handle or OOB.',
  },
  r6_set32: {
    signature: 'extern fn r6_set32(h: Handle, idx: u64, v: i64) -> i64',
    summary: 'Writes little-endian 32-bit integer `v` at 4-byte element index `idx` in handle `h`.',
    detail: 'Traps with `exit 2` on stale handle or OOB.',
  },
  r6_get64: {
    signature: 'extern fn r6_get64(h: Handle, idx: u64) -> i64',
    summary: 'Reads little-endian 64-bit integer at 8-byte element index `idx` in handle `h`.',
    detail: 'Traps with `exit 2` on stale handle or OOB.',
  },
  r6_set64: {
    signature: 'extern fn r6_set64(h: Handle, idx: u64, v: i64) -> i64',
    summary: 'Writes little-endian 64-bit integer `v` at 8-byte element index `idx` in handle `h`.',
    detail: 'Traps with `exit 2` on stale handle or OOB.',
  },
  r6_getf32: {
    signature: 'extern fn r6_getf32(h: Handle, idx: u64) -> f32',
    summary: 'Reads IEEE-754 `f32` at 4-byte element index `idx` in handle `h`.',
    detail: 'Traps with `exit 2` on stale handle or OOB.',
  },
  r6_setf32: {
    signature: 'extern fn r6_setf32(h: Handle, idx: u64, v: f32) -> i64',
    summary: 'Writes IEEE-754 `f32` `v` at 4-byte element index `idx` in handle `h`.',
    detail: 'Traps with `exit 2` on stale handle or OOB.',
  },
  r6_getf64: {
    signature: 'extern fn r6_getf64(h: Handle, idx: u64) -> f64',
    summary: 'Reads IEEE-754 `f64` at 8-byte element index `idx` in handle `h`.',
    detail: 'Traps with `exit 2` on stale handle or OOB.',
  },
  r6_setf64: {
    signature: 'extern fn r6_setf64(h: Handle, idx: u64, v: f64) -> i64',
    summary: 'Writes IEEE-754 `f64` `v` at 8-byte element index `idx` in handle `h`.',
    detail: 'Traps with `exit 2` on stale handle or OOB.',
  },
  // Tethering, scratch regions & vheap telemetry
  r6_tether_enter: {
    signature: 'extern fn r6_tether_enter(h: Handle, out_len: u64) -> u64',
    summary: 'Low-level runtime pin incrementing `tether_cnt` on handle `h`.',
    detail: 'Prefer lexical `tether h as p, n { ... }` / `anchor h as p, n { ... }` for automatic LIFO unwind.',
  },
  r6_tether_ptr: {
    signature: 'extern fn r6_tether_ptr(h: Handle) -> u64',
    summary: 'Pins handle `h` and returns its backing raw pointer as `u64`.',
    detail: 'Emitted automatically by `tether`/`anchor` lowering alongside `r6_tether_exit`.',
  },
  r6_tether_exit: {
    signature: 'extern fn r6_tether_exit(h: Handle) -> i64',
    summary: 'Decrements `tether_cnt` on handle `h`, re-enabling `r6_free`/`r6_realloc` once `0`.',
    detail: 'Traps with `exit 2` if `h` is not currently tethered.',
  },
  r6_region_enter: {
    signature: 'extern fn r6_region_enter() -> u64',
    summary: 'Saves the current thread-local scratch region bump mark.',
    detail: 'Paired with `r6_region_exit(mark)` for O(1) bulk scratch deallocation.',
  },
  r6_region_alloc: {
    signature: 'extern fn r6_region_alloc(bytes: u64) -> u64',
    summary: 'Bump-allocates `bytes` (8-byte aligned) inside the current scratch region slab.',
    detail: 'Zero handle table overhead; reclaimed automatically on `r6_region_exit`.',
  },
  r6_region_alloc_u64: {
    signature: 'extern fn r6_region_alloc_u64(bytes: u64) -> u64',
    summary: 'Bump-allocates `bytes` inside the scratch region and returns the address as `u64`.',
    detail: 'Used by `opt_escape_to_region()` to eliminate vheap allocations for non-escaping buffers.',
  },
  r6_region_exit: {
    signature: 'extern fn r6_region_exit(mark: u64) -> i64',
    summary: 'Rewinds the thread-local scratch region back to `mark`.',
    detail: 'Traps with `exit 2` on an invalid region mark.',
  },
  r6_vheap_live_bytes: {
    signature: 'extern fn r6_vheap_live_bytes() -> u64',
    summary: 'Returns total currently live bytes allocated across the Stage-6 virtual heap.',
    detail: 'Useful for deterministic leak assertions (`r6_vheap_live_bytes() == 0u64`).',
  },
  r6_vheap_live_handles: {
    signature: 'extern fn r6_vheap_live_handles() -> u64',
    summary: 'Returns total currently live generational handles across the Stage-6 virtual heap.',
    detail: 'Useful for deterministic leak checks (`r6_vheap_live_handles() == 0u64`).',
  },
  r6_vheap_alloc_count: {
    signature: 'extern fn r6_vheap_alloc_count() -> u64',
    summary: 'Returns cumulative count of `r6_alloc` calls since process startup.',
    detail: 'Used to assert zero-allocation fast paths (e.g., SROA, escape-to-region, lexical services).',
  },
  // Dynamic state root & lexical services
  r6_root_set: {
    signature: 'extern fn r6_root_set(h: Handle) -> i64',
    summary: 'Sets the dynamic generational state-root handle for `r6_sget`/`r6_sput`.',
    detail: 'Replaces Stage-4 fixed `g_cells` global arrays in self-hosted compilers.',
  },
  r6_root_get: {
    signature: 'extern fn r6_root_get() -> Handle',
    summary: 'Returns the active dynamic state-root handle.',
    detail: 'Companion to `r6_root_set`.',
  },
  r6_sget: {
    signature: 'extern fn r6_sget(idx: u64) -> i64',
    summary: 'Reads 64-bit word `idx` from the active dynamic state-root handle.',
    detail: 'Equivalent to `r6_get64(r6_root_get(), idx)`.',
  },
  r6_sput: {
    signature: 'extern fn r6_sput(idx: u64, v: i64) -> i64',
    summary: 'Writes 64-bit word `v` to index `idx` of the active dynamic state-root handle.',
    detail: 'Equivalent to `r6_set64(r6_root_get(), idx, v)`.',
  },
  r6_svc_push: {
    signature: 'extern fn r6_svc_push(slot_id: u64, fn_ptr: u64) -> i64',
    summary: 'Pushes a handler function pointer onto the thread-local lexical service slot `slot_id`.',
    detail: 'Emitted automatically by `provide`/`channel` lowering.',
  },
  r6_svc_pop: {
    signature: 'extern fn r6_svc_pop(slot_id: u64) -> i64',
    summary: 'Restores the previous handler for lexical service slot `slot_id` in LIFO order.',
    detail: 'Emitted automatically on `provide`/`channel` scope exit, early `return`, and `?`.',
  },
  r6_svc_get: {
    signature: 'extern fn r6_svc_get(slot_id: u64) -> u64',
    summary: 'Looks up the active handler function pointer for lexical service slot `slot_id`.',
    detail: 'Deterministically traps with `exit 2` if no handler is currently provided.',
  },
  // Strings & stdio
  r6_str_from_ro: {
    signature: 'extern fn r6_str_from_ro(ptr: u64, len: u64) -> String',
    summary: 'Materializes a `.rodata` string literal slice `(ptr, len)` into a Stage-6 `String`/`Handle`.',
    detail: 'Emitted automatically by the Stage-6 compiler for `"..."` literals.',
  },
  r6_str_eq: {
    signature: 'extern fn r6_str_eq(a: str, b: str) -> i64',
    summary: 'Compares two Stage-6 strings/handles for byte-wise equality (`1` if equal, `0` otherwise).',
    detail: 'Generationally checked on both handles.',
  },
  r6_str_concat: {
    signature: 'extern fn r6_str_concat(a: str, b: str) -> String',
    summary: 'Allocates a new `String` containing the concatenation `a + b`.',
    detail: 'Returns a fresh 64-bit generational handle.',
  },
  r6_print_str: {
    signature: 'extern fn r6_print_str(s: str) -> i64',
    summary: 'Writes Stage-6 string `s` followed by a newline (`\\n`) to stdout.',
    detail: 'Generationally checked; traps with `exit 2` on invalid handle.',
  },
  r6_eprint_str: {
    signature: 'extern fn r6_eprint_str(s: str) -> i64',
    summary: 'Writes Stage-6 string `s` followed by a newline (`\\n`) to stderr.',
    detail: 'Generationally checked; traps with `exit 2` on invalid handle.',
  },
  r6_read_byte: {
    signature: 'extern fn r6_read_byte() -> i64',
    summary: 'Reads one unsigned byte (`0`–`255`) from stdin, or `-1` on EOF.',
    detail: 'Stage-6 low-level stdin reader.',
  },
  r6_write_byte: {
    signature: 'extern fn r6_write_byte(b: i64) -> i64',
    summary: 'Writes a single byte `b & 0xFF` to stdout.',
    detail: 'Stage-6 low-level stdout writer.',
  },
  r6_write_handle: {
    signature: 'extern fn r6_write_handle(data_h: Handle) -> i64',
    summary: 'Writes all raw bytes of handle `data_h` to stdout without appending a newline.',
    detail: 'Use instead of `r6_print_str` when exact binary/unterminated output is needed.',
  },
  r6_print_u64: {
    signature: 'extern fn r6_print_u64(v: u64) -> i64',
    summary: 'Prints unsigned 64-bit integer `v` in decimal followed by a newline to stdout.',
    detail: 'Stage-6 runtime diagnostic/output helper.',
  },
  r6_print_i64: {
    signature: 'extern fn r6_print_i64(v: i64) -> i64',
    summary: 'Prints signed 64-bit integer `v` in decimal followed by a newline to stdout.',
    detail: 'Stage-6 runtime diagnostic/output helper.',
  },
  r6_f64_to_bits: {
    signature: 'extern fn r6_f64_to_bits(v: f64) -> u64',
    summary: 'Reinterprets the raw IEEE-754 binary64 bit pattern of `v` as `u64`.',
    detail: 'Pure bitcast helper for exact float serialization and deterministic testing.',
  },
  r6_bits_to_f64: {
    signature: 'extern fn r6_bits_to_f64(bits: u64) -> f64',
    summary: 'Reinterprets 64-bit integer `bits` as an IEEE-754 binary64 `f64`.',
    detail: 'Pure bitcast inverse of `r6_f64_to_bits`.',
  },
  // OS, FS, CLI args, Env, Clock, Proc
  r6_argc: {
    signature: 'extern fn r6_argc() -> i64',
    summary: 'Returns the command-line argument count (`argc`).',
    detail: 'Captured automatically at runtime entry.',
  },
  r6_argv: {
    signature: 'extern fn r6_argv(i: i64) -> Handle',
    summary: 'Returns command-line argument `i` as a newly allocated generational `Handle`/`String`.',
    detail: 'Traps with `exit 2` if `i < 0` or `i >= r6_argc()`.',
  },
  r6_env: {
    signature: 'extern fn r6_env(name: str) -> Handle',
    summary: 'Reads environment variable `name` into a new `Handle` (or `Handle(0u64)` if unset).',
    detail: 'Stage-6d OS environment lookup.',
  },
  r6_file_read: {
    signature: 'extern fn r6_file_read(path: str) -> Handle',
    summary: 'Reads the entire file at `path` into a newly allocated 64-bit generational `Handle`.',
    detail: 'Returns `Handle(0u64)` on open/read failure or traps on invalid `path` handle.',
  },
  r6_file_write: {
    signature: 'extern fn r6_file_write(path: str, data: Handle) -> i64',
    summary: 'Writes all bytes of `data` to file `path` (`0` on success, negative on I/O error).',
    detail: 'Generationally checked on both `path` and `data`.',
  },
  r6_file_exists: {
    signature: 'extern fn r6_file_exists(path: str) -> i64',
    summary: 'Returns `1` if `path` exists on the filesystem, `0` otherwise.',
    detail: 'Stage-6d filesystem predicate.',
  },
  r6_mkdir: {
    signature: 'extern fn r6_mkdir(path: str) -> i64',
    summary: 'Creates directory `path` (`0` on success / already exists, negative on error).',
    detail: 'Stage-6d portable directory creation.',
  },
  r6_file_mtime_ns: {
    signature: 'extern fn r6_file_mtime_ns(path: str) -> u64',
    summary: 'Returns the modification timestamp of `path` in nanoseconds (or `0u64` if missing).',
    detail: 'Stage-6d high-resolution file timestamp helper.',
  },
  r6_clock_ns: {
    signature: 'extern fn r6_clock_ns() -> u64',
    summary: 'Returns a monotonic high-resolution clock timestamp in nanoseconds.',
    detail: 'Replaces Stage-4 `r4_clock_ms` (divide by `1000000u64` for milliseconds).',
  },
  r6_sleep_ms: {
    signature: 'extern fn r6_sleep_ms(ms: i64) -> i64',
    summary: 'Sleeps the current OS thread for `ms` milliseconds.',
    detail: 'Stage-6d portable sleep helper.',
  },
  r6_spawn_wait: {
    signature: 'extern fn r6_spawn_wait(argv_nul: Handle) -> i64',
    summary: 'Spawns a child process from NUL-delimited `argv_nul` buffer and returns its exit code.',
    detail: 'Zero-shell subprocess execution used by native Stage-6 CLI tools.',
  },
  r6_abort: {
    signature: 'extern fn r6_abort(code: i64) -> i64',
    summary: 'Terminates the process immediately with exit status `code`.',
    detail: 'Deterministic non-returning process exit.',
  },
  // Stage-6d Concurrency & Sync
  r6_thread_spawn: {
    signature: 'extern fn r6_thread_spawn(fn_ptr: u64, arg: i64) -> Handle',
    summary: 'Spawns a native OS thread executing `fn_ptr(arg)` and returns a join `Handle`.',
    detail: 'Each thread receives isolated thread-local regions and lexical service stacks.',
  },
  r6_thread_join: {
    signature: 'extern fn r6_thread_join(th: Handle) -> i64',
    summary: 'Waits for thread `th` to finish and returns its `i64` exit value.',
    detail: 'Consumes and frees the thread handle.',
  },
  r6_thread_id: {
    signature: 'extern fn r6_thread_id() -> u64',
    summary: 'Returns a unique non-zero identifier for the current OS thread.',
    detail: 'Stage-6d concurrency primitive.',
  },
  r6_cpu_count: {
    signature: 'extern fn r6_cpu_count() -> i64',
    summary: 'Returns the number of logical CPU cores available to the process.',
    detail: 'Stage-6d concurrency primitive.',
  },
  r6_yield: {
    signature: 'extern fn r6_yield() -> i64',
    summary: 'Hints the OS scheduler to yield the current thread time slice.',
    detail: 'Stage-6d concurrency primitive.',
  },
  r6_atomic_new: {
    signature: 'extern fn r6_atomic_new(init: i64) -> Handle',
    summary: 'Allocates a 64-bit atomic integer initialized to `init`.',
    detail: 'Safe for concurrent access across OS threads.',
  },
  r6_atomic_free: {
    signature: 'extern fn r6_atomic_free(h: Handle) -> i64',
    summary: 'Releases an atomic handle allocated by `r6_atomic_new`.',
    detail: 'Traps with `exit 2` on invalid or stale handle.',
  },
  r6_atomic_load: {
    signature: 'extern fn r6_atomic_load(h: Handle) -> i64',
    summary: 'Atomically loads the current `i64` value with sequential consistency.',
    detail: 'Traps with `exit 2` on invalid or stale handle.',
  },
  r6_atomic_store: {
    signature: 'extern fn r6_atomic_store(h: Handle, v: i64) -> i64',
    summary: 'Atomically stores `v` into `h` with sequential consistency.',
    detail: 'Traps with `exit 2` on invalid or stale handle.',
  },
  r6_atomic_add: {
    signature: 'extern fn r6_atomic_add(h: Handle, delta: i64) -> i64',
    summary: 'Checked atomic fetch-add `h += delta`, returning the previous value.',
    detail: 'Traps deterministically with `exit 3` on signed 64-bit overflow.',
  },
  r6_atomic_cas: {
    signature: 'extern fn r6_atomic_cas(h: Handle, expected: i64, desired: i64) -> i64',
    summary: 'Atomic compare-and-swap: sets `h = desired` iff `h == expected` (`1` on success, `0` otherwise).',
    detail: 'Sequential consistency; traps with `exit 2` on invalid handle.',
  },
  r6_mutex_new: {
    signature: 'extern fn r6_mutex_new() -> Handle',
    summary: 'Allocates a checked non-reentrant mutual-exclusion lock handle.',
    detail: 'Relocking from the owning thread or unlocking from a non-owner traps with `exit 2`.',
  },
  r6_mutex_lock: {
    signature: 'extern fn r6_mutex_lock(h: Handle) -> i64',
    summary: 'Acquires checked mutex `h` (traps with `exit 2` on same-thread re-lock deadlock).',
    detail: 'Stage-6d checked synchronization primitive.',
  },
  r6_mutex_unlock: {
    signature: 'extern fn r6_mutex_unlock(h: Handle) -> i64',
    summary: 'Releases checked mutex `h` (traps with `exit 2` on foreign-thread or unlocked release).',
    detail: 'Stage-6d checked synchronization primitive.',
  },
  r6_mutex_free: {
    signature: 'extern fn r6_mutex_free(h: Handle) -> i64',
    summary: 'Releases a mutex handle allocated by `r6_mutex_new`.',
    detail: 'Traps with `exit 2` if invalid or still locked.',
  },
  r6_chan_new: {
    signature: 'extern fn r6_chan_new(cap: i64) -> Handle',
    summary: 'Allocates a bounded MPMC `i64` channel with capacity `cap`.',
    detail: 'Thread-safe multi-producer / multi-consumer bounded queue.',
  },
  r6_chan_send: {
    signature: 'extern fn r6_chan_send(h: Handle, val: i64) -> i64',
    summary: 'Sends `val` into bounded channel `h`, blocking while full (`0` on success, `-1` if closed).',
    detail: 'Stage-6d bounded MPMC channel primitive.',
  },
  r6_chan_recv: {
    signature: 'extern fn r6_chan_recv(h: Handle) -> i64',
    summary: 'Receives the next `i64` from channel `h`, blocking while empty (traps with `exit 2` when closed & empty).',
    detail: 'Use `r6_chan_recv_ok` for non-trapping reception that returns `0` when closed & drained.',
  },
  r6_chan_recv_ok: {
    signature: 'extern fn r6_chan_recv_ok(h: Handle, out_h: Handle) -> i64',
    summary: 'Receives the next `i64` into `out_h` (`1` if value received, `0` if closed & empty).',
    detail: 'Writes received value via `r6_set64(out_h, 0, val)`.',
  },
  r6_chan_close: {
    signature: 'extern fn r6_chan_close(h: Handle) -> i64',
    summary: 'Closes channel `h`, waking all blocked senders and receivers.',
    detail: 'Subsequent sends return `-1`; remaining buffered items can still be drained.',
  },
  r6_chan_free: {
    signature: 'extern fn r6_chan_free(h: Handle) -> i64',
    summary: 'Releases a channel handle allocated by `r6_chan_new`.',
    detail: 'Traps with `exit 2` on invalid or stale handle.',
  },
});

const STAGE6_BUILTIN_DOCS = Object.freeze({
  ...STAGE6_INTRINSIC_DOCS,
  ...STAGE6_RUNTIME_DOCS,
});

const TYPE_DOCS = Object.freeze({
  Int: 'Signed 32-bit integer (`-2147483648` to `2147483647`) with deterministic overflow trapping (Stage-3/4; migrate to `i64` in Stage-6).',
  Bool: 'Boolean truth value (`true` or `false`, normalized `0`/`1` `TY_BOOL` in Stage-6).',
  Bytes: 'Read-only bounded byte buffer (0–256 bytes). Enabled via `program input Bytes` or `system input Bytes`.',
  String: 'Owned UTF-8 string: first-class `Handle`-backed string in Stage-6, or bounded single-line interpolated text (`strings` flag) in Stage-3.',
  str: 'First-class Stage-6 UTF-8 string slice/handle (`Handle`-backed, created via `"..."` literals and `r6_str_*` helpers).',
  Handle: '64-bit generational virtual heap handle (`(gen24 << 40) | slot40`, up to 67,108,864 live handles; deterministic `exit 2` trap on UAF, double-free, OOB, or tether violation).',
  i32: 'Checked signed 32-bit integer (`TY_I32` in Stage-6 with `exit 3` overflow/div0 trap; also used in checked `@gpu` PTX kernels).',
  i64: 'Native checked signed 64-bit integer (`TY_I64`) in Runelle Stage-6 / 2.0; traps with `exit 3` on overflow, div-by-zero, or `INT64_MIN / -1`.',
  u32: 'Unsigned 32-bit integer type used in checked `@gpu` PTX kernels.',
  u64: 'Native wrapping unsigned 64-bit integer (`TY_U64`) in Runelle Stage-6 / 2.0; div-by-zero traps with `exit 3`.',
  f32: 'Unboxed IEEE-754 binary32 floating-point (`TY_F32`, XMM `ss` / ARM64 `s` in Stage-6; strict RN binary32 in PTX kernels).',
  f64: 'Unboxed IEEE-754 binary64 floating-point (`TY_F64`, XMM `sd` / ARM64 `d`) in Runelle Stage-6 / 2.0.',
  v2f64: '128-bit 2-lane packed IEEE-754 `f64` SIMD vector (`TY_V2F64`, x86-64 SSE2 `pd` / ARM64 NEON `v.2d`). Supports `+`, `-`, `*`, `/`, `v2f64_splat`, `v2f64_make`, `v2f64_lo`, `v2f64_hi`, `v2f64_sqrt`, `v2f64_hsum`.',
  v4f32: '128-bit 4-lane packed IEEE-754 `f32` SIMD vector (`TY_V4F32`, x86-64 SSE `ps` / ARM64 NEON `v.4s`). Supports `+`, `-`, `*`, `/`, `v4f32_splat`, `v4f32_make`, `v4f32_sqrt`, `v4f32_hsum`.',
  Self: 'Placeholder for the implementing concrete type inside a `trait` method signature.',
  Result: 'Result container `Result<T, E>` (in Stage-4.5 generics) or `Result<Owned<PrivateText>, Fault>` (in host `job` units).',
  Option: 'Generic optional value `Option<T>` (`Some(v)` or `None`).',
  Some: 'Present-value constructor `Some(v)` for `Option<T>`.',
  None: 'Empty-value constructor `None` for `Option<T>`.',
  Fn: 'First-class closure type `Fn(A, ...) -> R` (Stage-6 2-field `(__fp: u64, __env: i64)` with 0-alloc 1-capture inline env, or Stage-4.5 defunctionalized callable).',
  Owned: 'Linear ownership wrapper `Owned<PrivateText>` enforcing move-only resource safety in host `job` units.',
  PrivateText: 'Protected text payload handled through linear `Owned<PrivateText>` bindings in host `job` units.',
  Fault: 'Structured Runelle failure value returned in the `Err` branch of a host `job` `Result`.',
  Host: 'Host capability namespace (`Host.Read<Text>`, `Host.Read<Snapshot>`, `Host.Transform<Compare>`, `Host.Notify<Completion>`).',
  Ok: 'Success constructor `Ok(value)` for `Result`.',
  Err: 'Error constructor `Err(err)` for `Result`.',
  LaneI32: '16-byte GPU kernel result lane `{ value: s32, status: s32, fault_index: s32, pad: s32 }`.',
  LaneF32: '16-byte GPU kernel result lane `{ bits: b32, status: s32, fault_index: s32, pad: s32 }`.',
});

let cachedCatalog = null;
let cachedStage4Catalog = null;
let cachedStage4ExportIndex = null;
let stage4EffectsComputed = false;
let effectCheckModule = null;

function getEffectCheck() {
  if (!effectCheckModule) {
    effectCheckModule = require('../verify/effect-check');
  }
  return effectCheckModule;
}

function collectLeadingDocComment(lines, declLineIdx) {
  const docLines = [];
  const pragmas = [];
  for (let i = declLineIdx - 1; i >= 0; i--) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      if (docLines.length > 0 || pragmas.length > 0) break;
      continue;
    }
    if (trimmed.startsWith('//@')) {
      pragmas.unshift(trimmed);
      continue;
    }
    if (trimmed.startsWith('//')) {
      docLines.unshift(trimmed.replace(/^\/\/\/?\s?/, ''));
      continue;
    }
    break;
  }
  return { doc: docLines.join(' ').trim(), pragmas };
}

function parseModuleQuick(source, modName, meta, uri, tier = 'core') {
  const lines = source.split(/\r?\n/);
  const imports = [];
  const exportsMap = new Map();
  const internals = new Map();
  const externs = new Map();
  const structs = new Map();
  const enums = new Map();
  const constants = new Map();

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    const impMatch = /^\s*(?:import|access)\s+([A-Za-z_]\w*)\s*\.\s*([A-Za-z_]\w*)\b/.exec(line);
    if (impMatch) {
      if (!imports.includes(impMatch[1])) imports.push(impMatch[1]);
      continue;
    }
    const constMatch = /^\s*(const|rune)\s+([A-Za-z_]\w*)\s*:\s*([A-Za-z_]\w*)\s*=\s*([^;]+);?/.exec(line);
    if (constMatch) {
      const [, kw, name, type, value] = constMatch;
      const character = line.indexOf(name, line.indexOf(kw) + kw.length);
      constants.set(name, {
        name,
        keyword: kw,
        type,
        value: value.trim(),
        line: lineIdx,
        character,
        endCharacter: character + name.length,
        signature: `${kw} ${name}: ${type} = ${value.trim()};`,
      });
      continue;
    }
    const structMatch = /^\s*(struct|form)\s+([A-Za-z_]\w*)(?:<[^>]*>)?\s*\(([^)]*)\)/.exec(line);
    if (structMatch) {
      const [, kw, name, rawFields] = structMatch;
      const character = line.indexOf(name, line.indexOf(kw) + kw.length);
      const fields = rawFields
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
        .map(f => {
          const [fname, ftype] = f.split(':').map(p => p.trim());
          return { name: fname, type: ftype || 'Int' };
        });
      structs.set(name, {
        name,
        keyword: kw,
        fields,
        line: lineIdx,
        character,
        endCharacter: character + name.length,
        signature: `${kw} ${name}(${fields.map(f => `${f.name}: ${f.type}`).join(', ')})`,
      });
      continue;
    }
    const bracedStructMatch = /^\s*(struct|form)\s+([A-Za-z_]\w*)(?:<[^>]*>)?\s*\{/.exec(line);
    if (bracedStructMatch) {
      const [, kw, name] = bracedStructMatch;
      const character = line.indexOf(name, line.indexOf(kw) + kw.length);
      const fields = [];
      for (let k = lineIdx; k < Math.min(lines.length, lineIdx + 64); k++) {
        const bodySlice = k === lineIdx ? lines[k].slice(lines[k].indexOf('{') + 1) : lines[k];
        const endPos = bodySlice.indexOf('}');
        const chunk = endPos >= 0 ? bodySlice.slice(0, endPos) : bodySlice;
        for (const part of chunk.split(/[,\n]/)) {
          const fm = /^\s*([A-Za-z_]\w*)\s*:\s*([A-Za-z_]\w*(?:<[^>]+>)?)/.exec(part);
          if (fm) fields.push({ name: fm[1], type: fm[2] });
        }
        if (endPos >= 0) break;
      }
      structs.set(name, {
        name,
        keyword: kw,
        fields,
        line: lineIdx,
        character,
        endCharacter: character + name.length,
        signature: `${kw} ${name} { ${fields.map(f => `${f.name}: ${f.type}`).join(', ')} }`,
      });
      continue;
    }
    const enumMatch = /^\s*(enum|element|aspect)\s+([A-Za-z_]\w*)(?:<[^>]*>)?\s*[({]/.exec(line);
    if (enumMatch) {
      const [, kw, name] = enumMatch;
      const character = line.indexOf(name, line.indexOf(kw) + kw.length);
      enums.set(name, {
        name,
        keyword: kw,
        variants: [],
        line: lineIdx,
        character,
        endCharacter: character + name.length,
        signature: `${kw} ${name}`,
      });
      continue;
    }
    const extMatch = /^\s*extern\s+(fn|art)\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:->\s*([A-Za-z_]\w*))?/.exec(line);
    if (extMatch) {
      const [, kw, name, rawParams, returnType = 'Int'] = extMatch;
      const kwPos = line.indexOf(kw, line.indexOf('extern') + 6);
      const character = line.indexOf(name, kwPos + kw.length);
      const params = rawParams
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
        .map(p => {
          const [pname, ptype] = p.split(':').map(x => x.trim());
          return { name: pname, type: ptype || 'Int' };
        });
      externs.set(name, {
        name,
        moduleName: modName,
        moduleFile: meta.file,
        uri,
        keyword: kw,
        exported: false,
        isExtern: true,
        params,
        returnType,
        line: lineIdx,
        character,
        endCharacter: character + name.length,
        signature: `extern ${kw} ${name}(${params.map(p => `${p.name}: ${p.type}`).join(', ')}) -> ${returnType}`,
      });
      continue;
    }
    const fnMatch = /^\s*(export\s+|grant\s+)?(fn|art)\s+([A-Za-z_]\w*)(?:<[^>]*>)?\s*\(([^)]*)\)\s*->\s*([A-Za-z_]\w*(?:<[^>]+>)?)/.exec(line);
    if (fnMatch) {
      const [, expRaw, kw, name, rawParams, returnType] = fnMatch;
      const exported = Boolean(expRaw);
      const kwPos = line.indexOf(kw, expRaw ? line.indexOf(expRaw.trim()) + expRaw.trim().length : 0);
      const character = line.indexOf(name, kwPos + kw.length);
      const params = rawParams
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
        .map(p => {
          const [pname, ptype] = p.split(':').map(x => x.trim());
          return { name: pname, type: ptype || 'Int' };
        });
      const sigPrefix = expRaw ? `${expRaw.trim()} ${kw}` : kw;
      const lead = tier === 'stage4' ? collectLeadingDocComment(lines, lineIdx) : { doc: '', pragmas: [] };
      const curatedDoc = meta.exports?.[name];
      const fallbackDoc = exported
        ? (tier === 'stage4' ? `${meta.summary}\n\nExported from \`${meta.file}\`.` : `Exported function from \`${meta.file}\`.`)
        : `Internal helper in \`${meta.file}\`.`;
      const entry = {
        name,
        moduleName: modName,
        moduleFile: meta.file,
        uri,
        tier,
        keyword: kw,
        exported,
        params,
        returnType,
        line: lineIdx,
        character,
        endCharacter: character + name.length,
        signature: `${sigPrefix} ${name}(${params.map(p => `${p.name}: ${p.type}`).join(', ')}) -> ${returnType}`,
        doc: curatedDoc || lead.doc || fallbackDoc,
        pragmas: lead.pragmas,
        effects: null,
      };
      if (exported) exportsMap.set(name, entry);
      else internals.set(name, entry);
    }
  }

  return {
    name: modName,
    tier,
    file: meta.file,
    uri,
    summary: meta.summary,
    capabilities: meta.capabilities ? [...meta.capabilities] : [],
    faults: [],
    source,
    imports,
    exports: exportsMap,
    internals,
    externs,
    structs,
    enums,
    constants,
  };
}

function loadStdlibCatalog() {
  if (cachedCatalog) return cachedCatalog;
  const modules = new Map();
  const stage4Modules = new Map();
  const exportIndex = new Map();

  for (const modName of STDLIB_MODULE_NAMES) {
    const meta = STDLIB_MODULE_META[modName];
    const absPath = path.join(STDLIB_DIR, modName + '.runelle');
    const uri = pathToFileURL(absPath).href;
    let source = '';
    try {
      source = fs.readFileSync(absPath, 'utf8');
    } catch {
      source = '';
    }
    if (source) {
      modules.set(modName, parseModuleQuick(source, modName, meta, uri, 'core'));
    } else {
      const exportsMap = new Map();
      for (const [fnName, doc] of Object.entries(meta.exports || {})) {
        exportsMap.set(fnName, {
          name: fnName,
          moduleName: modName,
          moduleFile: meta.file,
          uri,
          tier: 'core',
          keyword: 'fn',
          exported: true,
          params: [],
          returnType: 'Int',
          line: 0,
          character: 0,
          endCharacter: fnName.length,
          signature: `export fn ${fnName}(...)`,
          doc,
          pragmas: [],
          effects: null,
        });
      }
      modules.set(modName, {
        name: modName,
        tier: 'core',
        file: meta.file,
        uri,
        summary: meta.summary,
        capabilities: [],
        faults: [],
        source: '',
        imports: [],
        exports: exportsMap,
        internals: new Map(),
        externs: new Map(),
        structs: new Map(),
        enums: new Map(),
        constants: new Map(),
      });
    }
  }

  for (const modName of STDLIB_STAGE4_MODULE_NAMES) {
    const meta = STDLIB_STAGE4_MODULE_META[modName];
    const absPath = path.join(STDLIB_STAGE4_DIR, modName + '.runelle');
    const uri = pathToFileURL(absPath).href;
    let source = '';
    try {
      source = fs.readFileSync(absPath, 'utf8');
    } catch {
      source = '';
    }
    const mod = source
      ? parseModuleQuick(source, modName, meta, uri, 'stage4')
      : {
          name: modName,
          tier: 'stage4',
          file: meta.file,
          uri,
          summary: meta.summary,
          capabilities: meta.capabilities ? [...meta.capabilities] : [],
          faults: [],
          source: '',
          imports: [],
          exports: new Map(),
          internals: new Map(),
          externs: new Map(),
          structs: new Map(),
          enums: new Map(),
          constants: new Map(),
        };
    stage4Modules.set(modName, mod);
    if (!modules.has(modName)) modules.set(modName, mod);
    for (const expName of mod.exports.keys()) {
      if (!exportIndex.has(expName)) exportIndex.set(expName, modName);
    }
  }

  cachedCatalog = modules;
  cachedStage4Catalog = stage4Modules;
  cachedStage4ExportIndex = exportIndex;
  return cachedCatalog;
}

function ensureStage4Effects() {
  const catalog = loadStdlibCatalog();
  if (stage4EffectsComputed) return catalog;
  stage4EffectsComputed = true;
  try {
    const ec = getEffectCheck();
    const entries = [];
    for (const modName of STDLIB_STAGE4_MODULE_NAMES) {
      const mod = cachedStage4Catalog.get(modName);
      if (mod && mod.source) {
        entries.push({ file: mod.file, source: mod.source });
      }
    }
    if (!entries.length) return catalog;
    const report = ec.analyzeSources(entries);
    const byFileFn = new Map();
    const capsByFile = new Map();
    const faultsByFile = new Map();
    for (const fn of report.functions || []) {
      byFileFn.set(`${fn.file}::${fn.name}`, fn);
      if (!capsByFile.has(fn.file)) capsByFile.set(fn.file, new Set());
      if (!faultsByFile.has(fn.file)) faultsByFile.set(fn.file, new Set());
      for (const c of fn.inferredCapabilities || []) capsByFile.get(fn.file).add(c);
      for (const f of fn.inferredFaults || []) faultsByFile.get(fn.file).add(f);
    }
    for (const modName of STDLIB_STAGE4_MODULE_NAMES) {
      const mod = cachedStage4Catalog.get(modName);
      if (!mod) continue;
      if (capsByFile.has(mod.file)) {
        mod.capabilities = [...capsByFile.get(mod.file)].sort();
      }
      if (faultsByFile.has(mod.file)) {
        mod.faults = [...faultsByFile.get(mod.file)].sort();
      }
      for (const exp of mod.exports.values()) {
        const fnRep = byFileFn.get(`${mod.file}::${exp.name}`);
        if (fnRep) {
          exp.effects = {
            pure: fnRep.pure,
            declaredCapabilities: fnRep.declaredCapabilities,
            inferredCapabilities: fnRep.inferredCapabilities,
            declaredFaults: fnRep.declaredFaults,
            inferredFaults: fnRep.inferredFaults,
          };
        }
      }
      for (const fn of mod.internals.values()) {
        const fnRep = byFileFn.get(`${mod.file}::${fn.name}`);
        if (fnRep) {
          fn.effects = {
            pure: fnRep.pure,
            declaredCapabilities: fnRep.declaredCapabilities,
            inferredCapabilities: fnRep.inferredCapabilities,
            declaredFaults: fnRep.declaredFaults,
            inferredFaults: fnRep.inferredFaults,
          };
        }
      }
    }
  } catch {
    // Keep curated metadata if effect analyzer fails unexpectedly
  }
  return catalog;
}

function getStage4ExportIndex() {
  loadStdlibCatalog();
  return cachedStage4ExportIndex;
}

function findStage4Export(symbolName) {
  loadStdlibCatalog();
  const modName = cachedStage4ExportIndex?.get(symbolName);
  if (!modName) return null;
  const mod = cachedStage4Catalog.get(modName);
  return mod?.exports.get(symbolName) || null;
}

function getStdlibModule(name) {
  return loadStdlibCatalog().get(name) || null;
}

function getStage4StdlibModule(name) {
  loadStdlibCatalog();
  return cachedStage4Catalog.get(name) || null;
}

function isStage4StdlibModule(name) {
  return getStage4StdlibModule(name) !== null;
}

function getStdlibExport(moduleName, symbolName) {
  return getStdlibModule(moduleName)?.exports.get(symbolName) || null;
}

function collectStdlibDependencies(requestedModules, existingNames = new Set()) {
  const catalog = loadStdlibCatalog();
  const deps = [];
  const visited = new Set(existingNames);
  const queue = [...requestedModules];
  while (queue.length > 0) {
    const name = queue.shift();
    if (visited.has(name)) continue;
    visited.add(name);
    const mod = catalog.get(name);
    if (!mod || !mod.source) continue;
    deps.push({ name: mod.name, uri: mod.uri, text: mod.source, isStdlib: true, tier: mod.tier });
    for (const transitive of mod.imports) {
      if (!visited.has(transitive)) queue.push(transitive);
    }
  }
  return deps;
}

module.exports = {
  STDLIB_DIR,
  STDLIB_STAGE4_DIR,
  STDLIB_MODULE_META,
  STDLIB_MODULE_NAMES,
  STDLIB_STAGE4_MODULE_META,
  STDLIB_STAGE4_MODULE_NAMES,
  KEYWORD_DOCS,
  BUILTIN_DOCS,
  STAGE6_INTRINSIC_DOCS,
  STAGE6_RUNTIME_DOCS,
  STAGE6_BUILTIN_DOCS,
  TYPE_DOCS,
  loadStdlibCatalog,
  ensureStage4Effects,
  getStage4ExportIndex,
  findStage4Export,
  getStdlibModule,
  getStage4StdlibModule,
  isStage4StdlibModule,
  getStdlibExport,
  collectStdlibDependencies,
};
