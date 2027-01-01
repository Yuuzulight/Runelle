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
    counterpart: 'system',
    category: 'unit header',
    summary: 'Declares a pure standalone Runelle program entry unit.',
    detail: 'Standard dialect counterpart of spell keyword `system`. May optionally enable `input Bytes` and/or `strings`, import library functions, declare types/constants/functions, and terminate with `return <expr>`.',
  },
  system: {
    dialect: 'spell',
    counterpart: 'program',
    category: 'unit header',
    summary: 'Declares a pure standalone Runelle entry unit in spell-like syntax.',
    detail: 'Spell dialect counterpart of standard keyword `program`. Enables spell keywords (`art`, `form`, `element`, `rune`, `access`, `grant`, `geis`, `generate`, `invoke`, plus `wards`/`weaves` profiles).',
  },
  module: {
    dialect: 'standard',
    counterpart: 'domain',
    category: 'unit header',
    summary: 'Declares a reusable Runelle library module (`module <name>`).',
    detail: 'Standard dialect counterpart of spell keyword `domain`. Library modules expose scalar functions using `export fn`.',
  },
  domain: {
    dialect: 'spell',
    counterpart: 'module',
    category: 'unit header',
    summary: 'Declares a reusable Runelle library unit in spell-like syntax (`domain <name>`).',
    detail: 'Spell dialect counterpart of standard keyword `module`. Exposes scalar functions using `export art`.',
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
    summary: 'Declares a pure function (`fn name(param: Type) -> ReturnType { return expr }`).',
    detail: 'Standard dialect counterpart of spell keyword `art`. Supports optional generic type parameters `<T>` / `<T: Trait>` and `requires`/`ensures` contracts.',
  },
  art: {
    dialect: 'spell',
    counterpart: 'fn',
    category: 'declaration',
    summary: 'Declares a pure function in spell-like syntax (`art name(param: Type) -> ReturnType`).',
    detail: 'Spell dialect counterpart of standard keyword `fn`. Supports `geis` preconditions, `ensures` postconditions, generics `<T>`, and `export art` in a `domain`.',
  },
  struct: {
    dialect: 'standard',
    counterpart: 'form',
    category: 'type declaration',
    summary: 'Declares a nominal record/struct type (`struct Name(field: Type, ...)`).',
    detail: 'Standard dialect counterpart of spell keyword `form`. Constructed with `Name(...)` and projected with `.field`.',
  },
  form: {
    dialect: 'spell',
    counterpart: 'struct',
    category: 'type declaration',
    summary: 'Declares a nominal record/struct type in spell-like syntax (`form Name(field: Type, ...)`).',
    detail: 'Spell dialect counterpart of standard keyword `struct`. Constructed with `generate Name(...)` or `Name(...)`, and projected with `.field`.',
  },
  enum: {
    dialect: 'standard',
    counterpart: 'element',
    category: 'type declaration',
    summary: 'Declares a nominal tagged sum type (`enum Name(Variant, Tagged: Type)`).',
    detail: 'Standard dialect counterpart of spell keyword `element`. Exhaustively dispatched with `match(val) { ... }`.',
  },
  element: {
    dialect: 'spell',
    counterpart: 'enum',
    category: 'type declaration',
    summary: 'Declares a nominal tagged sum type in spell-like syntax (`element Name(Variant, Tagged: Type)`).',
    detail: 'Spell dialect counterpart of standard keyword `enum`. Constructed via `generate Name.Variant(...)` and matched exhaustively with `match(...) { ... }`.',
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
    summary: 'Declares a compile-time evaluated scalar constant (`const NAME: Int = expr;`).',
    detail: 'Standard dialect counterpart of spell keyword `rune`. Evaluated deterministically at check time (up to 32 constants per unit).',
  },
  rune: {
    dialect: 'spell',
    counterpart: 'const',
    category: 'constant declaration',
    summary: 'Declares a compile-time evaluated scalar constant in spell-like syntax (`rune name: Int = expr;`).',
    detail: 'Spell dialect counterpart of standard keyword `const`. Evaluated deterministically at check time.',
  },
  let: {
    dialect: 'standard',
    counterpart: 'bind',
    category: 'binding',
    summary: 'Binds an owned value inside a Runelle host `job` (`let name = ...`).',
    detail: 'Standard dialect counterpart of spell keyword `bind`. Tracked linearly with `move` and `drop`.',
  },
  bind: {
    dialect: 'spell',
    counterpart: 'let',
    category: 'binding',
    summary: 'Binds an owned value inside a Runelle host `job` in spell-like syntax (`bind name = ...`).',
    detail: 'Spell dialect counterpart of standard keyword `let`. Tracked linearly with `move` and `release`/`drop`.',
  },
  import: {
    dialect: 'standard',
    counterpart: 'access',
    category: 'module import',
    summary: 'Imports an exported function from a library module (`import moduleName.symbol`).',
    detail: 'Standard dialect counterpart of spell keyword `access`. Only explicitly exported scalar functions may be imported.',
  },
  access: {
    dialect: 'spell',
    counterpart: 'import',
    category: 'module import',
    summary: 'Imports an exported function from a `domain` or `module` in spell-like syntax (`access domainName.symbol`).',
    detail: 'Spell dialect counterpart of standard keyword `import`.',
  },
  export: {
    dialect: 'shared',
    counterpart: null,
    category: 'visibility modifier',
    summary: 'Marks a function (`export fn` / `export art`) as publicly importable from a `module` or `domain`.',
    detail: 'Exported functions must use scalar parameter and return types (`Int` or `Bool`).',
  },
  trait: {
    dialect: 'shared',
    counterpart: null,
    category: 'trait declaration',
    summary: 'Declares a comparison trait interface (`trait Name { fn|art method(Self, Self) -> Bool }`).',
    detail: 'Used to constrain generic type parameters `<T: Trait>` and implemented with `impl` (standard) or `grant` (spell).',
  },
  impl: {
    dialect: 'standard',
    counterpart: 'grant',
    category: 'trait implementation',
    summary: 'Binds a trait implementation for a concrete type (`impl Trait for Type = fnName;`).',
    detail: 'Standard dialect counterpart of spell keyword `grant`.',
  },
  grant: {
    dialect: 'spell',
    counterpart: 'impl',
    category: 'trait implementation',
    summary: 'Binds a trait implementation for a concrete type in spell-like syntax (`grant Trait for Type = artName;`).',
    detail: 'Spell dialect counterpart of standard keyword `impl`.',
  },
  for: {
    dialect: 'shared',
    counterpart: null,
    category: 'trait implementation',
    summary: 'Specifies the target concrete type in an `impl` or `grant` declaration (`impl|grant Trait for Type = fn;`).',
    detail: 'Connects a trait to the concrete type being implemented.',
  },
  // Contracts
  geis: {
    dialect: 'spell',
    counterpart: 'requires',
    category: 'contract clause',
    summary: 'Runtime guard and prover precondition contract clause in spell-like syntax (`geis <Bool expr>`).',
    detail: 'Spell dialect counterpart of standard keyword `requires`. Checked before entering an `art` body; falsification raises a contract fault (`Contract`) at runtime and is verified statically by `cli.js verify`.',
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
    counterpart: null,
    category: 'guard expression',
    summary: 'Inline runtime guard expression (`ward [BoolCond] { BodyExpr }`).',
    detail: 'Evaluates `BoolCond` before `BodyExpr`; traps if the guard condition is `false`. Requires `system wards`.',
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
    summary: 'Total conditional expression (`if <Bool> { <T> } else { <T> }`).',
    detail: 'Both branches are required and must produce the exact same type; only the selected branch is evaluated.',
  },
  else: {
    dialect: 'shared',
    counterpart: null,
    category: 'control flow',
    summary: 'False branch of a total `if ... { ... } else { ... }` expression.',
    detail: 'Must have the same result type as the `if` branch.',
  },
  match: {
    dialect: 'shared',
    counterpart: null,
    category: 'control flow',
    summary: 'Exhaustive pattern match over an `enum` or `element` (`match(val) { Variant(x) -> expr, ... }`).',
    detail: 'Every variant must be handled exactly once; all arms must return the same type.',
  },
  return: {
    dialect: 'shared',
    counterpart: null,
    category: 'control flow',
    summary: 'Returns the final expression of a `fn`/`art`, `program`/`system` entry, or `job`.',
    detail: 'Every pure function body consists of a single `return <expr>` statement.',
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
    detail: 'Enables bounded single-line UTF-8 string literals (max 4,096 bytes) and `Int`/`Bool` interpolation.',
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
  // Stage-4 & GPU kernel keywords
  while: {
    dialect: 'shared',
    counterpart: null,
    category: 'Stage-4 control flow',
    summary: 'Imperative conditional loop (`while cond { ... }`) with `break` and `continue` support.',
    detail: 'Available in Stage-4 native programs compiled by `rc4_3`, `rc4opt_3`, `rc4-win64`, and `rc4-arm64`.',
  },
  break: {
    dialect: 'shared',
    counterpart: null,
    category: 'Stage-4 control flow',
    summary: 'Exits the innermost enclosing `while` loop.',
    detail: 'Supported in Stage-4 native programs.',
  },
  continue: {
    dialect: 'shared',
    counterpart: null,
    category: 'Stage-4 control flow',
    summary: 'Skips the remainder of the current `while` loop iteration and re-evaluates the condition.',
    detail: 'Supported in Stage-4 native programs.',
  },
  mut: {
    dialect: 'shared',
    counterpart: null,
    category: 'Stage-4 mutability modifier',
    summary: 'Marks a local binding mutable (`let mut x = 0` / `bind mut x = 0`).',
    detail: 'Mutated via `x = expr` or `set x = expr`.',
  },
  set: {
    dialect: 'shared',
    counterpart: null,
    category: 'Stage-4 assignment',
    summary: 'Reassigns a mutable local binding (`set x = expr`).',
    detail: 'Common in Stage-4 and Spell-style imperative code.',
  },
  extern: {
    dialect: 'shared',
    counterpart: null,
    category: 'Stage-4 FFI declaration',
    summary: 'Declares an external C runtime function (`extern fn r4_alloc(bytes: Int) -> Int` or `extern art ...`).',
    detail: 'Tracked automatically by `tools/verify/effect-check.js` for capability and fault verification.',
  },
  aspect: {
    dialect: 'spell',
    counterpart: 'enum',
    category: 'type declaration',
    summary: 'Declares a tagged sum type in Stage-4 spell-like syntax (`aspect Name { Variant, ... }`).',
    detail: 'Spell dialect counterpart of `enum` (also spelled `element` in Stage-3).',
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
    summary: 'Declares allowed runtime capabilities on a Stage-4 function (`//@needs fs, net, clock, heap, io, media, proc, env, thread`).',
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
    summary: 'Asserts a Stage-4 function transitively invokes zero side-effecting capabilities.',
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

const TYPE_DOCS = Object.freeze({
  Int: 'Signed 32-bit integer (`-2147483648` to `2147483647`) with deterministic overflow trapping.',
  Bool: 'Boolean truth value (`true` or `false`).',
  Bytes: 'Read-only bounded byte buffer (0–256 bytes). Enabled via `program input Bytes` or `system input Bytes`.',
  String: 'Bounded single-line UTF-8 text (max 4,096 bytes) with `${expr}` interpolation. Enabled via `strings` header flag.',
  Self: 'Placeholder for the implementing concrete type inside a `trait` method signature.',
  Result: 'Result container `Result<T, E>` (in Stage-4.5 generics) or `Result<Owned<PrivateText>, Fault>` (in host `job` units).',
  Option: 'Generic optional value `Option<T>` (`Some(v)` or `None`).',
  Some: 'Present-value constructor `Some(v)` for `Option<T>`.',
  None: 'Empty-value constructor `None` for `Option<T>`.',
  Fn: 'First-class function value type `Fn(A, ...) -> R` lowered safely via defunctionalization.',
  Owned: 'Linear ownership wrapper `Owned<PrivateText>` enforcing move-only resource safety in host `job` units.',
  PrivateText: 'Protected text payload handled through linear `Owned<PrivateText>` bindings in host `job` units.',
  Fault: 'Structured Runelle failure value returned in the `Err` branch of a host `job` `Result`.',
  Host: 'Host capability namespace (`Host.Read<Text>`, `Host.Read<Snapshot>`, `Host.Transform<Compare>`, `Host.Notify<Completion>`).',
  Ok: 'Success constructor `Ok(value)` for `Result`.',
  Err: 'Error constructor `Err(err)` for `Result`.',
  i32: 'Signed 32-bit integer type used in checked `@gpu` PTX kernels.',
  u32: 'Unsigned 32-bit integer type used in checked `@gpu` PTX kernels.',
  f32: 'Strict IEEE-754 RN binary32 floating-point type (zero fused multiply-add, zero flush-to-zero) used in PTX kernels.',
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
