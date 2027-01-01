# Runelle Comprehensive Agent & Developer Guide

This guide is the deep technical reference companion to `skills/runelle/SKILL.md`. Every CLI path, standard library signature, cross-compilation command, debugging workflow, and runnable `runelle` snippet below is verified directly against the repository by `tests/agent-ergonomics.test.js`.

For frozen core language semantics and binary ABI contracts, consult `docs/SPEC_V1_FREEZE.md`, `docs/ABI_V1.md`, and `docs/abi-v1-manifest.json`.

---

## 1. Fast Edit-Check-Test Workflow

Runelle supports a tight, deterministic verification loop across both standalone native tooling and host-driven reference tooling.

### 1.1 Hang Protection for Native Compilers & Binaries

Always wrap native compiler (`runellec3`, `rc4_3`, `rc4opt_3`, `rc4_dwarf`, `rc4_win64`, `rc4_arm64`) and Stage-4 executable invocations with bounded CPU and wall-clock limits:

```sh
timeout 20s /usr/bin/setpriv --no-new-privs /usr/bin/prlimit --cpu=10 ./my_binary
```

### 1.2 Formatting & Static Checking (`runelle-fmt` / `runelle-check`)

Runelle ships self-hosted native `runelle-fmt` (`bootstrap/linux/x64/runelle-fmt.runelle`) and `runelle-check` (`bootstrap/linux/x64/runelle-check.runelle`), exposed through `bootstrap/linux/x64/runelle-standalone.sh` as well as `cli.js`:

```sh
# Self-hosted standalone native format & static check (Linux x64)
PATH=/usr/bin:/bin RUNELLE_BIN_DIR=/path/to/bin \
  /bin/sh bootstrap/linux/x64/runelle-standalone.sh fmt --check app.runelle
PATH=/usr/bin:/bin RUNELLE_BIN_DIR=/path/to/bin \
  /bin/sh bootstrap/linux/x64/runelle-standalone.sh fmt -i app.runelle
PATH=/usr/bin:/bin RUNELLE_BIN_DIR=/path/to/bin \
  /bin/sh bootstrap/linux/x64/runelle-standalone.sh check app.runelle

# Host CLI format, check, and formal contract verification (Pure Core)
node cli.js format app.runelle
node cli.js check app.runelle
node cli.js verify contract.runelle
```

- `runelle-fmt` is strictly idempotent (`fmt(fmt(x)) === fmt(x)`), preserves `//` comments, `"..."` strings, and both Standard and Spell syntax, and preserves bit-identical compilation output.
- `runelle-check` enforces RFC 3629 UTF-8 validity, signed 32-bit literal bounds (`-2147483648..2147483647`), balanced delimiters (`()`, `{}`, `[]`, `<>`), valid unit headers, typed signatures, and `geis` clause placement (printing `OK` with exit `0`, or `ERR <category> line <N>` with exit `2`).

### 1.3 Mode B Build & Run Loop (`tools/runelle-native.js` & `runellec3`)

```sh
# Fast compile-and-run with host driver (supports --opt base|v1|v2|v3, --extended, --debug)
node tools/runelle-native.js run entry.runelle \
  --lib stdlib/json.runelle \
  --opt v3 \
  --input-text '{"ok":true}' \
  --fuel 10000

# Build a standalone Linux x64 executable (GNU_STACK RW, hardware mprotect read-only input frame)
node tools/runelle-native.js build entry.runelle \
  --lib stdlib/math.runelle \
  --extended --opt v3 \
  -o ./math_app

# Self-hosted native Mode B object emission via runellec3
PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/runellec-build.sh \
  --runellec /path/to/runellec3 \
  --lib stdlib/json.runelle \
  --in entry.runelle \
  --emit-obj json.o
```

### 1.4 Stage-4 Build, Optimize & Package Loop (`stage4-build.sh`, `rc4opt_3`, `runelle-stage4.sh`)

```sh
# 1. Bootstrap Stage-4 compiler (rc4_1 -> rc4_2 === rc4_3 fixed point)
PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/stage4/stage4-build.sh bootstrap \
  --runellec3 /path/to/runellec3 \
  --entry-obj /path/to/entry.o \
  --out-dir ./stage4-bin

# 2. Build optimizing Stage-4 compiler rc4opt_3 (-59% to -62% .text, 1.43x-2.65x faster)
timeout 20s /usr/bin/setpriv --no-new-privs /usr/bin/prlimit --cpu=10 \
  ./stage4-bin/rc4_3 < bootstrap/linux/x64/stage4/runellec4-opt.runelle > ./stage4-bin/rc4opt_1.o
cc ./stage4-bin/runtime-stage4.o ./stage4-bin/rc4opt_1.o -Wl,-z,noexecstack -o ./stage4-bin/rc4opt_1
timeout 20s /usr/bin/setpriv --no-new-privs /usr/bin/prlimit --cpu=10 \
  ./stage4-bin/rc4opt_1 < bootstrap/linux/x64/stage4/runellec4-opt.runelle > ./stage4-bin/rc4opt_2.o
cc ./stage4-bin/runtime-stage4.o ./stage4-bin/rc4opt_2.o -Wl,-z,noexecstack -o ./stage4-bin/rc4opt_2
timeout 20s /usr/bin/setpriv --no-new-privs /usr/bin/prlimit --cpu=10 \
  ./stage4-bin/rc4opt_2 < bootstrap/linux/x64/stage4/runellec4-opt.runelle > ./stage4-bin/rc4opt_3.o
cc ./stage4-bin/runtime-stage4.o ./stage4-bin/rc4opt_3.o -Wl,-z,noexecstack -o ./stage4-bin/rc4opt_3

# 3. Compile any single-file or multi-lib Stage-4 program (swap --rc4 to rc4opt_3 for optimized builds)
PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/stage4/stage4-build.sh build \
  --rc4 ./stage4-bin/rc4opt_3 \
  --runtime-obj ./stage4-bin/runtime-stage4.o \
  --lib stdlib/stage4/vec.runelle \
  --lib stdlib/stage4/str.runelle \
  --lib stdlib/stage4/io.runelle \
  app.runelle -o ./app

# 4. Package-driven Stage-4 workflow (runelle.pkg + FIPS 180-4 SHA-256 runelle.lock)
PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/stage4/runelle-stage4.sh \
  --rc4 ./stage4-bin/rc4_3 --runtime-obj ./stage4-bin/runtime-stage4.o \
  init ./my_pkg my_pkg
PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/stage4/runelle-stage4.sh \
  --rc4 ./stage4-bin/rc4_3 --runtime-obj ./stage4-bin/runtime-stage4.o \
  resolve ./my_pkg
PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/stage4/runelle-stage4.sh \
  --rc4 ./stage4-bin/rc4_3 --runtime-obj ./stage4-bin/runtime-stage4.o \
  lock ./my_pkg
PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/stage4/runelle-stage4.sh \
  --rc4 ./stage4-bin/rc4_3 --runtime-obj ./stage4-bin/runtime-stage4.o \
  verify-lock ./my_pkg
PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/stage4/runelle-stage4.sh \
  --rc4 ./stage4-bin/rc4_3 --runtime-obj ./stage4-bin/runtime-stage4.o \
  build ./my_pkg -o ./my_pkg_bin
PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/stage4/runelle-stage4.sh \
  --rc4 ./stage4-bin/rc4_3 --runtime-obj ./stage4-bin/runtime-stage4.o \
  run ./my_pkg -- arg1 arg2
PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/stage4/runelle-stage4.sh \
  --rc4 ./stage4-bin/rc4_3 --runtime-obj ./stage4-bin/runtime-stage4.o \
  test ./my_pkg
```

### 1.5 Full Repository Qualification Commands

```sh
# 1. Verify frozen SHA-256 baseline pins (73/73 MUST PASS)
sha256sum --quiet -c tools/macos/SHA256SUMS

# 2. Verify live documentation snippets & agent ergonomics
node --test tests/agent-ergonomics.test.js

# 3. Full 51-subsystem unified verification check
node tools/runelle-unified-check.js
```

---

## 2. Mode B Standard Library Catalog (All 9 `stdlib/*.runelle` Modules)

All 9 Mode B modules are pure, zero-allocation scalar/streaming libraries verified across `tools/runelle-native.js` (`--opt base` and `--opt v3`), Wasm, and self-hosted `runellec3`.

### 2.1 Mode B Dependency & Profile Matrix

| Module File | Module Name | Transitive `--lib` Dependencies | Requires `--extended` | Exports |
| --- | --- | --- | :---: | ---: |
| `stdlib/bounds.runelle` | `bounds` | *(none)* | No | 3 |
| `stdlib/scalar.runelle` | `scalar` | *(none)* | No | 5 |
| `stdlib/ascii.runelle` | `ascii` | `stdlib/bounds.runelle` | No | 5 |
| `stdlib/decimal.runelle` | `decimal` | `stdlib/bounds.runelle`, `stdlib/ascii.runelle`, `stdlib/scalar.runelle` | No | 2 |
| `stdlib/signed.runelle` | `signed` | `stdlib/bounds.runelle`, `stdlib/scalar.runelle`, `stdlib/ascii.runelle`, `stdlib/decimal.runelle` | **Yes** | 4 |
| `stdlib/math.runelle` | `math` | *(none)* | **Yes** | 22 |
| `stdlib/utf8.runelle` | `utf8` | *(none)* | No | 3 |
| `stdlib/csv.runelle` | `csv` | *(none)* | No | 5 |
| `stdlib/json.runelle` | `json` | *(none)* | No | 13 |

### 2.2 Complete Mode B Exported Signatures (62 Functions)

#### `stdlib/ascii.runelle` (`module ascii`)
- `isDigit(c:Int)->Bool` — ASCII `'0'..'9'` (`48..57`).
- `isAlpha(c:Int)->Bool` — ASCII `'A'..'Z'` or `'a'..'z'`.
- `isSpace(c:Int)->Bool` — space (`32`) or `9..13` (`\t`, `\n`, `\v`, `\f`, `\r`).
- `isIdentStart(c:Int)->Bool` — `'_'` (`95`) or `isAlpha(c)`.
- `isIdentContinue(c:Int)->Bool` — `isDigit(c)` or `isIdentStart(c)`.

#### `stdlib/bounds.runelle` (`module bounds`)
- `inRange(x:Int,low:Int,high:Int)->Bool` — half-open check `low <= x < high`.
- `validIndex(i:Int,size:Int)->Bool` — `0 <= i < size`.
- `validSpan(start:Int,width:Int,size:Int)->Bool` — overflow-free span check `start >= 0 && width >= 0 && start + width <= size`.

#### `stdlib/csv.runelle` (`module csv`)
- `csv_init()->Int` — initial RFC 4180 streaming parser state (`0`).
- `csv_step(s:Int,b:Int)->Int` — advance state on one byte (`-1` on syntax error).
- `csv_finish(s:Int)->Bool` — returns `true` iff `s` is a valid terminal state (`0`, `1`, or `3`).
- `csv_field_break(s:Int,b:Int)->Bool` — returns `true` iff byte `b` (`','`) terminates a field in state `s`.
- `csv_record_break(s:Int,b:Int)->Bool` — returns `true` iff byte `b` (`'\n'`) after `'\r'` terminates a record.

#### `stdlib/decimal.runelle` (`module decimal`)
- `decodeDigit(c:Int)->Int` — `'0'..'9'` -> `0..9`, otherwise `-1`.
- `appendDecimal(prefix:Int,c:Int,negative:Bool)->Int` — checked base-10 accumulation for signed decimals.

#### `stdlib/json.runelle` (`module json`)
- `is_ws(b:Int)->Bool` — JSON whitespace (`0x20`, `0x09`, `0x0A`, `0x0D`).
- `is_digit(b:Int)->Bool` — ASCII `'0'..'9'`.
- `is_digit19(b:Int)->Bool` — ASCII `'1'..'9'`.
- `is_hex(b:Int)->Bool` — ASCII hex digit (`0-9`, `A-F`, `a-f`).
- `is_control(b:Int)->Bool` — control byte `0..31`.
- `is_escape_char(b:Int)->Bool` — valid JSON string escape character (`"`, `\`, `/`, `b`, `f`, `n`, `r`, `t`).
- `is_delim(b:Int)->Bool` — JSON token delimiter (whitespace, `,`, `]`, `}`).
- `is_value_start(b:Int)->Bool` — valid opening byte of a JSON value.
- `max_depth()->Int` — maximum supported nesting depth.
- `init_state()->Int` — initial streaming JSON validator state (`1`).
- `is_error(state:Int)->Bool` — `true` iff `state < 0`.
- `step_byte(state:Int,b:Int)->Int` — advance validator state by one byte (`< 0` on error).
- `finish_state(state:Int)->Bool` — `true` iff `state` represents a complete valid JSON document.

#### `stdlib/math.runelle` (`module math`, requires `--extended`)
- `is_valid_range(lo:Int,hi:Int)->Bool` — `lo <= hi`.
- `min_int(a:Int,b:Int)->Int`, `max_int(a:Int,b:Int)->Int` — minimum / maximum.
- `abs_checked(x:Int)->Int` — checked absolute value (traps `Overflow` on `INT_MIN`).
- `sign_int(x:Int)->Int` — `-1`, `0`, or `1`.
- `clamp_int(x:Int,lo:Int,hi:Int)->Int` — clamp to `[lo, hi]` (traps `Limit` if `hi < lo`).
- `rem_int(a:Int,b:Int)->Int` — checked remainder `a - (a / b) * b`.
- `gcd_int(a:Int,b:Int)->Int` — non-negative GCD using `abs_checked`.
- `pow_checked(base:Int,exp:Int)->Int` — checked integer exponentiation (traps `Limit` if `exp < 0`, `Overflow` on overflow).
- `min(a:Int,b:Int)->Int`, `max(a:Int,b:Int)->Int`, `abs(x:Int)->Int` — classic aliases.
- `clamp(x:Int,low:Int,high:Int)->Int` — clamp to `[low, high]` (traps `Division` if `high < low`).
- `rem(a:Int,b:Int)->Int` — remainder handling `b == -1` as `0`.
- `gcd(a:Int,b:Int)->Int` — negative-domain GCD supporting `INT_MIN` pairs (overflows only when result would be `2^31`).
- `lcm(a:Int,b:Int)->Int` — checked least common multiple.
- `pow(base:Int,exp:Int)->Int` — exponentiation by squaring (traps `Division` if `exp < 0`).
- `isqrt(n:Int)->Int` — integer floor square root (traps `Division` if `n < 0`).
- `fixedAdd(a:Int,b:Int)->Int`, `fixedSub(a:Int,b:Int)->Int` — checked fixed-point add/sub.
- `fixedMul(a:Int,b:Int,scale:Int)->Int`, `fixedDiv(a:Int,b:Int,scale:Int)->Int` — checked base-10 fixed-point mul/div (`scale` in `0..9`, traps `Limit` outside `0..9`).

#### `stdlib/scalar.runelle` (`module scalar`)
- `minimum(a:Int,b:Int)->Int`, `maximum(a:Int,b:Int)->Int` — minimum / maximum.
- `absolute(x:Int)->Int` — checked absolute value.
- `multiplyAdd(x:Int,scale:Int,offset:Int)->Int` — checked `x * scale + offset`.
- `remainder(x:Int,y:Int)->Int` — checked `x - (x / y) * y`.

#### `stdlib/signed.runelle` (`module signed`, requires `--extended`)
- `parseByte(prefix:Int,c:Int)->Int` — accumulates negative decimal prefix digit-by-digit (`> 0` signals invalid byte).
- `finishDecimal(prefix:Int,negative:Bool)->Int` — converts accumulated negative prefix to signed `Int` (supports `-2147483648`).
- `decimalWidth(x:Int)->Int` — exact ASCII byte length of signed decimal rendering of `x`.
- `decimalByte(x:Int,i:Int)->Int` — ASCII byte at index `i` of decimal representation of `x` (`-1` if out of range).

#### `stdlib/utf8.runelle` (`module utf8`)
- `utf8_init()->Int` — initial RFC 3629 UTF-8 state (`0`).
- `utf8_step(s:Int,b:Int)->Int` — advance validator state by one byte (`-1` on overlong/surrogate/invalid byte).
- `utf8_finish(s:Int)->Bool` — `true` iff no trailing continuation bytes remain (`s == 0`).

### 2.3 Live-Verified Mode B Examples

#### Streaming JSON Validation (`stdlib/json.runelle`)

<!-- runelle-test: libs=stdlib/json.runelle input="{\"n\":[1,true,null]}" result="true" exit=0 -->
```runelle modeb
program input Bytes
import json.init_state
import json.step_byte
import json.finish_state
fn feed(state: Int, i: Int) -> Int {
  return step_byte(state, byte(input(), i))
}
return finish_state(repeat(length(input()), init_state(), feed))
```

#### Spell Dialect Flat-Struct SROA + `stdlib/math.runelle` (`--extended`)

<!-- runelle-test: libs=stdlib/math.runelle extended=true input="AB" result="22" exit=0 -->
```runelle modeb-spell
system input Bytes
access math.gcd_int
access math.isqrt
rune SCALE: Int = 3;
form Metrics(g: Int, root: Int)
art analyze(first: Int, second: Int) -> Metrics {
  return Metrics(gcd_int(first, second), isqrt(add(first, second)))
}
art combine(m: Metrics) -> Int {
  return add(mul(m.g, SCALE), m.root)
}
return if lt(length(input()), 2) {
  0
} else {
  invoke combine(analyze(mul(byte(input(), 0), 2), mul(byte(input(), 1), 2)))
}
```

#### Mode B Deterministic `Bounds` Fault Verification (Exit `5`)

Reading past `length(input())` deterministically returns fault `Bounds` (`0x80000003`, CLI exit `5`) with remaining fuel preserved:

<!-- runelle-test: input="hi" fault="Bounds" exit=5 -->
```runelle modeb
program input Bytes
return byte(input(), 2)
```

---

## 3. Stage-4 Standard Library Catalog (All 51 `stdlib/stage4/*.runelle` Modules)

Stage-4 standard library modules are written 100% in pure Runelle and run on top of `bootstrap/linux/x64/stage4/runtime-stage4.c` (or `bootstrap/linux/x64/stage4/runtime-stage4-portable.c`, `bootstrap/linux/x64/stage4/runtime-stage4-fast.c` for Stage-5 inlined/SSE2 fast paths, `bootstrap/linux/x64/stage4/runtime-stage4-mt.c` for the 64-shard MT heap, `bootstrap/linux/x64/stage4/runtime-stage4-agent.c` / `bootstrap/linux/x64/stage4/runtime-stage4-agent-portable.c` for portable TLS/Schannel/HTTP/WebSocket/CDP/MCP/f64/virtual-I/O, `bootstrap/linux/x64/stage4/runtime-stage4-concurrency.c` for OS threads/atomics/mutexes/MPMC channels/worker pools, `bootstrap/linux/x64/stage4/runtime-stage4-eventloop.c` for epoll/kqueue/WSAPoll non-blocking TCP/UDP I/O & timers, `bootstrap/linux/x64/stage4/runtime-stage4-cuda.c` for dynamic `dlopen` CUDA Driver API offload with async streams/pinned RAM/graphs/IPC/D2D, `bootstrap/linux/x64/stage4/runtime-stage4-gui.c` for cross-platform 2D framebuffer GUI/flags/BGRA & PCM16/WAV audio, `bootstrap/linux/x64/stage4/runtime-stage4-sys64.c` for checked `i64`/`u64`/`f32`/`f16`/`bf16`/FWHT256/`mmap`/`fd`/arena, `bootstrap/linux/x64/stage4/runtime-stage4-scalar.c` for pure-C11 zero-`libm` `f64`/wrapping `u64`/full 64-bit `u64`↔float/`f32` helpers, `bootstrap/linux/x64/stage4/runtime-stage4-durable.c` for CSPRNG/`fsync`/`flock`/atomic rename/clock, `bootstrap/linux/x64/stage4/runtime-stage4-sandbox.c` for process-tree sandboxing & OS telemetry, `bootstrap/linux/x64/stage4/runtime-stage4-synergy.c` for shared-memory frame rings/process pipes/watchdogs/dir locks/atomic writes, and `bootstrap/linux/x64/stage4/runtime-stage4-ecosys.c` for loopback HTTP/1.1+SSE server, thread pool parallel GEMM, image codec, and TrueType font rasterization).

### 3.1 Stage-4 Dependency & Ownership Matrix

| Module File | Module Name | Required Prior `--lib` Modules | Ownership / Lifecycle Notes | Exports |
| --- | --- | --- | --- | ---: |
| `stdlib/stage4/mem.runelle` | `mem` | *(standalone)* | `alloc`/`realloc` return handles freed with `free`. `get32`/`set32` are **word-indexed** (`idx * 4`). | 9 |
| `stdlib/stage4/vec.runelle` | `vec` | *(standalone)* | Growable `Int32` array; release with `vec_free(v)`. | 10 |
| `stdlib/stage4/str.runelle` | `str` | *(standalone)* | Owned byte strings; release with `str_free(s)`. | 10 |
| `stdlib/stage4/buf.runelle` | `buf` | *(standalone)* | Growable byte builder; `buf_to_str` allocates a fresh string handle; release with `buf_free(b)`. | 13 |
| `stdlib/stage4/hashmap.runelle` | `hashmap` | *(standalone)* | Open-addressing `Int->Int` (`map_*`) and owned-key `Str->Int` (`smap_*`); release with `map_free`/`smap_free`. | 16 |
| `stdlib/stage4/io.runelle` | `io` | *(standalone)* | `io_argv`/`io_env`/`io_file_read` return new handles (or `< 0` on missing env/file). | 12 |
| `stdlib/stage4/net.runelle` | `net` | *(standalone)* | Loopback TCP fds; close with `net_tcp_close(fd)`; `net_tcp_recv` returns a byte handle. | 7 |
| `stdlib/stage4/media.runelle` | `media` | *(standalone)* | `wav_synth_tone` returns sample handle (`r4_free`); `fb_create` returns framebuffer handle (`fb_free`). | 12 |
| `stdlib/stage4/path.runelle` | `path` | *(standalone)* | All path functions returning strings allocate new handles (`str_free`). | 6 |
| `stdlib/stage4/hash.runelle` | `hash` | *(standalone)* | `sha256_bytes` (32 B handle) and `sha256_hex` (64 B hex string handle) allocate new handles (`str_free`/`free`). | 6 |
| `stdlib/stage4/json_dom.runelle` | `json_dom` | `vec`, `str`, `hashmap`, `buf` | `jval_free(v)` recursively frees nodes, arrays, objects, keys, and strings. `jobj_keys(v)` returns an owned key vector freed by `jval_free`. | 7 consts + 24 fns |
| `stdlib/stage4/json_raw.runelle` | `json_raw` | *(standalone)* | Zero-dependency RFC 8259 JSON parser/DOM/serializer (depth cap 64, raw-number fidelity, UTF-16 surrogates); release trees with `jr_free(root)`. | 7 consts + 34 fns |
| `stdlib/stage4/http.runelle` | `http` | `vec`, `str`, `hashmap`, `buf` | HTTP/1.1 + chunked + SSE streaming client (`runtime-stage4-agent.c`); release responses/decoders/parsers via `http_resp_free`, `http_chunk_dec_free`, `sse_parser_free`. | 29 |
| `stdlib/stage4/http_server.runelle` | `http_server` | *(standalone)* | Loopback HTTP/1.1 + SSE server & client (`runtime-stage4-ecosys.c`); close handles via `http_srv_close`. | 9 |
| `stdlib/stage4/ws.runelle` | `ws` | `str`, `buf`, `http` | RFC 6455 WebSocket client (`ws://`/`wss://`); release via `ws_frame_free` and `ws_close`. | 6 consts + 19 fns |
| `stdlib/stage4/cdp.runelle` | `cdp` | `vec`, `str`, `hashmap`, `buf`, `json_dom`, `http`, `ws` | Chrome DevTools Protocol client over WebSocket; release via `cdp_close`. | 8 |
| `stdlib/stage4/mcp.runelle` | `mcp` | `vec`, `str`, `hashmap`, `buf`, `json_dom` | Model Context Protocol JSON-RPC 2.0 client/server over `Content-Length` stdio/pipes; release servers via `mcp_server_free`. | 2 consts + 17 fns |
| `stdlib/stage4/html.runelle` | `html` | `vec`, `str`, `hashmap`, `buf` | Bounded HTML DOM parser and tag/id/class query helpers; release via `html_free`. | 3 consts + 11 fns |
| `stdlib/stage4/prop_test.runelle` | `prop_test` | `vec`, `str`, `buf` | Deterministic PRNG, edge-seeded generators, and shrinkers; release via `rng_free`, `shrink_i32_free`, `shrink_pair_free`. | 2 consts + 33 fns |
| `stdlib/stage4/model_check.runelle` | `model_check` | `vec`, `str`, `hashmap`, `buf` | Bounded BFS state-space explorer with shortest counterexample traces; release via `mc_free`. | 26 |
| `stdlib/stage4/sync.runelle` | `sync` | *(standalone)* | Portable C11 atomics, checked non-recursive mutexes, and bounded MPMC ring-buffer channels (`runtime-stage4-concurrency.c`, `//@needs thread`); release via `atomic_free`, `mutex_free`, `chan_free`. | 19 |
| `stdlib/stage4/thread.runelle` | `thread` | *(standalone)* | Portable OS thread spawn/join & bounded worker pools (`runtime-stage4-concurrency.c`, `//@needs thread`); release pools via `pool_free`. | 12 |
| `stdlib/stage4/thread_pool.runelle` | `thread_pool` | *(standalone)* | Portable thread pool & parallel GEMM (`f32`/`q8_0`/`q4_0`/`q4_k`/`q6_k`/`aq2_0`, `runtime-stage4-ecosys.c`); release via `tp_free`. | 9 |
| `stdlib/stage4/event_loop.runelle` | `event_loop` | *(standalone)* | Portable non-blocking TCP/UDP I/O & timers (`runtime-stage4-eventloop.c`, Linux `epoll` / macOS `kqueue` / Windows `WSAPoll`); release via `ev_close`/`ev_udp_close` and `ev_free`. | 5 consts + 29 fns |
| `stdlib/stage4/generics.runelle` | `generics` | *(lowered via `runellec4-front.runelle`)* | Stage-4.5 generic containers (`Option<T>`, `Result<T, E>`, `VecOf<T>`, `MapOf<K, V>`) and combinators; release containers via `vecof_free` / `mapof_free`. | 4 types + 32 fns |
| `stdlib/stage4/regex.runelle` | `regex` | *(standalone)* | Linear-time Thompson NFA regex compiler, matcher, and replacer (ReDoS-immune); release compiled patterns via `regex_free`. | 12 |
| `stdlib/stage4/crypto.runelle` | `crypto` | `hash` | Constant-time compare, hex codecs, HMAC-SHA256, PBKDF2-HMAC-SHA256, ChaCha20-Poly1305 AEAD; free returned byte handles. | 10 |
| `stdlib/stage4/compress.runelle` | `compress` | *(standalone)* | IEEE CRC32, RFC 1951 Deflate/Inflate (incl. dynamic Huffman), RFC 1952 Gzip; free returned byte handles. | 8 |
| `stdlib/stage4/toml_csv.runelle` | `toml_csv` | *(standalone)* | RFC 4180 CSV & TOML v1.0 parsers/encoders with structured error reporting; release via `csv_free`/`toml_free`. | 7 consts + 28 fns |
| `stdlib/stage4/btree_db.runelle` | `btree_db` | *(standalone)* | Embedded ACID 4,096 B paged B+tree KV DB with transactions, range scans, compaction & WAL recovery; release via `btree_scan_free`/`btree_close`. | 1 const + 19 fns |
| `stdlib/stage4/args.runelle` | `args` | *(standalone)* | Declarative CLI flag/option/subcommand parser over `argv` or synthetic lists; release via `args_list_free`/`args_result_free`/`args_free`. | 4 consts + 24 fns |
| `stdlib/stage4/gpu.runelle` | `gpu` | *(standalone)* | Dynamic CUDA Driver API (`dlopen`) offload wrappers with async streams, pinned RAM, graphs & IPC/D2D (`runtime-stage4-cuda.c`, `//@needs media`); release via `gpu_free`/`gpu_unload_mod`/`gpu_stream_destroy`/`gpu_host_free_pinned`/`gpu_graph_free`/`gpu_ipc_close`/`gpu_shutdown`. | 36 |
| `stdlib/stage4/gui.runelle` | `gui` | *(standalone)* | Cross-platform 2D framebuffer windowing (borderless/transparent/always-on-top flags, BGRA readback), input events, P6 PPM, and PCM16/WAV audio (`runtime-stage4-gui.c`, `//@needs media`); release via `gui_close`/`audio_close`. | 14 consts + 32 fns |
| `stdlib/stage4/sys64.runelle` | `sys64` | *(standalone)* | Checked `i64`/`u64`, wrapping `u32`, strict software `f32`/`f16`/`bf16`/FWHT256, `rmsnorm`/`softmax`/quantized dots, read-only `mmap`, 64-bit `pread`/`pwrite` `fd`, and up-to-1 GiB arenas (`runtime-stage4-sys64.c`); release via `i64_free`/`mmap_close`/`fd_close`/`arena_free`. | 4 consts + 71 fns |
| `stdlib/stage4/scalar64.runelle` | `scalar64` | *(standalone)* | Pure-C11 zero-`libm` `f64`, wrapping `u64`, full 64-bit `u64`↔`f64`/`f32` conversions, and `f32` scalar helpers (`runtime-stage4-scalar.c`); release `f64` handles via `f64_free`. | 50 |
| `stdlib/stage4/i64_fast.runelle` | `i64_fast` | *(standalone)* | Fast dst-reusing 64-bit signed (checked) and unsigned/bitwise (wrapping) integer slots (`runtime-stage4-fast.c`, hardware-inlined by `rc5opt`/`rc5win64`/`rc5arm64`); release via `i64f_free`. | 21 |
| `stdlib/stage4/durable.runelle` | `durable` | *(standalone)* | Portable CSPRNG, `fsync`/`dir_sync`, advisory `flock`, atomic rename, and 64-bit Unix ms clock (`runtime-stage4-durable.c`); unlock via `durable_flock_unlock`. | 3 consts + 8 fns |
| `stdlib/stage4/blake3.runelle` | `blake3` | *(standalone)* | Pure-Runelle BLAKE3 hash, keyed MAC, and key derivation over overflow-free `u32`; free returned handles. | 4 |
| `stdlib/stage4/dst.runelle` | `dst` | *(standalone)* | Deterministic simulation testing network, Hybrid Logical Clock (HLC), and Bloom filter; release via `dst_net_free`/`hlc_free`/`bloom_free`. | 21 |
| `stdlib/stage4/png.runelle` | `png` | *(standalone)* | Pure-Runelle PNG RGBA/RGB encoder and full decoder (5 filters, split `IDAT`, `tEXt`, CRC checks); release via `png_free`. | 8 |
| `stdlib/stage4/image_codec.runelle` | `image_codec` | *(standalone)* | Zero-dependency PNG/APNG/GIF/BMP/WebP VP8L decoder & PNG encoder (`runtime-stage4-ecosys.c`); release via `img_free`. | 8 |
| `stdlib/stage4/font_ttf.runelle` | `font_ttf` | *(standalone)* | Zero-dependency TrueType 4x-AA font rasterizer (`runtime-stage4-ecosys.c`); release via `ttf_free`. | 4 |
| `stdlib/stage4/canvas2d.runelle` | `canvas2d` | *(standalone)* | Pure-Runelle 2D RGBA rasterizer (blending, rounded rects, AA lines, bilinear textured triangles, 8x8 font); release via `c2d_free`. | 13 |
| `stdlib/stage4/math3d.runelle` | `math3d` | *(standalone)* | Pure-Runelle Q16.16 3D math (`vec2`/`vec3`/`vec4`, `mat4`, `quat`/`quat_slerp`) & SpringBone chains; release via `*_free`. | 1 const + 46 fns |
| `stdlib/stage4/audio_dsp.runelle` | `audio_dsp` | *(standalone)* | Pure-Runelle fixed-point FFT magnitude, Q16 RMS, lip-sync envelope, and linear resampler; free returned handles. | 4 |
| `stdlib/stage4/ipc.runelle` | `ipc` | *(standalone)* | Pure-Runelle length-prefixed IPC framing and OSC (VMC) message codec; release via `osc_msg_free`. | 11 |
| `stdlib/stage4/shm_ring.runelle` | `shm_ring` | *(standalone)* | Zero-copy shared-memory RGBA8/BGRA8 frame ring (`runtime-stage4-synergy.c`); release via `shm_close`/`shm_unlink` and `r4_free` metadata handles. | 3 consts + 15 fns |
| `stdlib/stage4/proc_ipc.runelle` | `proc_ipc` | *(standalone)* | Subprocess pipes, parent watchdog, dir lock, atomic write, monotonic clock & `eco_*` JSON helpers (`runtime-stage4-synergy.c`); release via `proc_close`/`dir_unlock`. | 2 consts + 18 fns |
| `stdlib/stage4/sandbox.runelle` | `sandbox` | *(standalone)* | Portable process-tree sandbox runner & OS/hardware telemetry (`runtime-stage4-sandbox.c`); release via `sb_limits_free`/`sb_nul_free`. | 8 consts + 16 fns |
| `stdlib/stage4/url_policy.runelle` | `url_policy` | *(standalone)* | Pure-Runelle URL parser & SSRF/origin/constant-time bearer-token policy checker; release via `url_free`/`policy_free`. | 15 |
| `stdlib/stage4/utf8.runelle` | `utf8` | *(standalone)* | Pure-Runelle UTF-8 validator, code-point codec, ASCII case folding, boundary-safe truncation & wrapping; free returned handles. | 9 |

### 3.2 Complete Stage-4 Exported Signatures (79 Constants + 4 Generic Types + 924 Functions)

#### `stdlib/stage4/mem.runelle` (`module mem`)
- `alloc(bytes: Int) -> Int` — allocate zeroed `bytes`-byte managed block (traps exit `2` if `< 0`, exit `3` on heap exhaustion).
- `realloc(h: Int, new_bytes: Int) -> Int` — resize allocation, zero-filling growth and preserving old bytes.
- `free(h: Int) -> Int` — release handle and bump slot generation (subsequent use or second free traps exit `2`).
- `len(h: Int) -> Int` — byte length of allocation.
- `get8(h: Int, idx: Int) -> Int` — read unsigned byte (`0..255`) at byte offset `idx` (OOB traps exit `2`).
- `set8(h: Int, idx: Int, v: Int) -> Int` — write low 8 bits of `v` at byte offset `idx`.
- `get32(h: Int, idx: Int) -> Int` — read little-endian signed 32-bit word at **word index** `idx` (`byte_off = idx * 4`; requires `(idx + 1) * 4 <= len`).
- `set32(h: Int, idx: Int, v: Int) -> Int` — write little-endian 32-bit word at **word index** `idx`.
- `copy(dst: Int, dst_off: Int, src: Int, src_off: Int, n: Int) -> Int` — overlap-safe byte copy (`memmove` semantics, bounds-checked).

#### `stdlib/stage4/vec.runelle` (`module vec`)
- `vec_with_cap(init_cap: Int) -> Int`, `vec_new() -> Int` — create checked `Int32` vector.
- `vec_len(v: Int) -> Int`, `vec_cap(v: Int) -> Int` — element count and capacity.
- `vec_push(v: Int, val: Int) -> Int` — append element, growing capacity automatically.
- `vec_pop(v: Int) -> Int` — remove and return last element (traps exit `2` if empty).
- `vec_get(v: Int, idx: Int) -> Int`, `vec_set(v: Int, idx: Int, val: Int) -> Int` — bounds-checked indexing (OOB traps exit `2`).
- `vec_clear(v: Int) -> Int` — reset length to `0` keeping capacity.
- `vec_free(v: Int) -> Int` — release backing storage and header.

#### `stdlib/stage4/str.runelle` (`module str`)
- `str_from_lit(lit: Int) -> Int` — clone string handle into a fresh owned string handle.
- `str_len(s: Int) -> Int` — byte length of string handle.
- `str_byte(s: Int, idx: Int) -> Int` — unsigned byte at offset `idx` (OOB traps exit `2`).
- `str_free(s: Int) -> Int` — release string handle.
- `str_concat(a: Int, b: Int) -> Int` — allocate concatenated string handle.
- `str_eq(a: Int, b: Int) -> Int` — `1` if byte-equal, `0` otherwise.
- `str_slice(s: Int, start: Int, end: Int) -> Int` — allocate slice `[start, end)` (invalid range traps exit `2`).
- `str_find(hay: Int, needle: Int) -> Int` — first byte index of `needle` in `hay`, or `-1` if absent.
- `str_from_i32(n: Int) -> Int` — format signed `Int32` (including `-2147483648`) to decimal string handle.
- `str_to_i32(s: Int) -> Int` — parse signed decimal string to `Int32` (traps exit `2` on invalid digits/overflow).

#### `stdlib/stage4/buf.runelle` (`module buf`)
- `buf_with_cap(init_cap: Int) -> Int`, `buf_new() -> Int` — create growable byte buffer / string builder.
- `buf_len(b: Int) -> Int`, `buf_cap(b: Int) -> Int` — current length and capacity in bytes.
- `buf_byte(b: Int, idx: Int) -> Int` — read byte at `idx` (OOB traps exit `2`).
- `buf_clear(b: Int) -> Int` — reset length to `0`.
- `buf_reserve(b: Int, extra: Int) -> Int` — ensure room for at least `extra` additional bytes.
- `buf_push_byte(b: Int, byte: Int) -> Int` — append one byte.
- `buf_push_str(b: Int, s: Int) -> Int` — append all bytes of string handle `s`.
- `buf_push_slice(b: Int, s: Int, start: Int, end: Int) -> Int` — append bytes `[start, end)` of `s` (bounds-checked).
- `buf_push_i32(b: Int, n: Int) -> Int` — overflow-free decimal append (handles `INT_MIN` cleanly).
- `buf_to_str(b: Int) -> Int` — copy buffer contents into a fresh string handle.
- `buf_free(b: Int) -> Int` — release backing data and header.

#### `stdlib/stage4/hashmap.runelle` (`module hashmap`)
- `Int -> Int` map: `map_new() -> Int`, `map_len(m: Int) -> Int`, `map_put(m: Int, key: Int, val: Int) -> Int`, `map_has(m: Int, key: Int) -> Int`, `map_get(m: Int, key: Int) -> Int` *(traps exit `2` if missing)*, `map_get_or(m: Int, key: Int, def_val: Int) -> Int`, `map_del(m: Int, key: Int) -> Int`, `map_free(m: Int) -> Int`.
- Owned `Str -> Int` map: `smap_new() -> Int`, `smap_len(m: Int) -> Int`, `smap_put(m: Int, key_s: Int, val: Int) -> Int`, `smap_has(m: Int, key_s: Int) -> Int`, `smap_get(m: Int, key_s: Int) -> Int` *(traps exit `2` if missing)*, `smap_get_or(m: Int, key_s: Int, def_val: Int) -> Int`, `smap_del(m: Int, key_s: Int) -> Int`, `smap_free(m: Int) -> Int`.

#### `stdlib/stage4/io.runelle` (`module io`)
- `io_argc() -> Int` — CLI argument count.
- `io_argv(i: Int) -> Int` — string handle for argument `i` (OOB traps exit `2`).
- `io_env(name_h: Int) -> Int` — environment variable string handle, or `-1` if unset.
- `io_file_read(path_h: Int) -> Int` — read file into byte handle, or `-1` on open/read error.
- `io_file_write(path_h: Int, data_h: Int) -> Int` — write handle bytes to file (`0` on ok, `-1` on error).
- `io_file_exists(path_h: Int) -> Int` — `1` if path exists, `0` otherwise.
- `io_mkdir(path_h: Int) -> Int` — create directory (`0` on ok, `-1` on error).
- `io_clock_ms() -> Int` — monotonic clock milliseconds.
- `io_sleep_ms(ms: Int) -> Int` — sleep for `ms` milliseconds.
- `io_print(h: Int) -> Int` — write handle bytes to stdout.
- `io_eprint(h: Int) -> Int` — write handle bytes to stderr.
- `io_println(h: Int) -> Int` — write handle bytes plus `'\n'` to stdout.

#### `stdlib/stage4/net.runelle` (`module net`)
- `net_tcp_listen(port: Int) -> Int` — bind/listen on `127.0.0.1:port` (`port = 0` selects ephemeral port).
- `net_tcp_local_port(fd: Int) -> Int` — retrieve bound TCP port number.
- `net_tcp_accept(listen_fd: Int) -> Int` — accept client connection fd.
- `net_tcp_connect_loopback(port: Int) -> Int` — connect to `127.0.0.1:port`.
- `net_tcp_send(fd: Int, data_h: Int) -> Int` — send all bytes of `data_h`.
- `net_tcp_recv(fd: Int, max_bytes: Int) -> Int` — receive up to `max_bytes` into a new byte handle.
- `net_tcp_close(fd: Int) -> Int` — close socket fd.

#### `stdlib/stage4/media.runelle` (`module media`)
- `wav_synth_tone(freq_hz: Int, amp: Int, sample_rate: Int, num_samples: Int) -> Int` — overflow-free integer PCM16 mono tone generator returning `Int32` sample buffer handle.
- `wav_write_pcm16(path_h: Int, samples_i32_h: Int, sample_rate: Int) -> Int` — write 44-byte RIFF/WAVE PCM16 mono file.
- `fb_rgba(r: Int, g: Int, b: Int, a: Int) -> Int` — pack RGBA channels into 32-bit pixel value.
- `fb_create(w: Int, h: Int) -> Int` — create RGBA framebuffer handle.
- `fb_set_pixel(fb: Int, x: Int, y: Int, rgba: Int) -> Int`, `fb_get_pixel(fb: Int, x: Int, y: Int) -> Int` — bounds-checked pixel access.
- `fb_fill_rect(fb: Int, x: Int, y: Int, w: Int, h: Int, rgba: Int) -> Int` — fill rectangle.
- `fb_draw_hline(fb: Int, x: Int, y: Int, len: Int, rgba: Int) -> Int`, `fb_draw_vline(fb: Int, x: Int, y: Int, len: Int, rgba: Int) -> Int` — horizontal/vertical line drawing.
- `fb_write_ppm(fb: Int, path_h: Int) -> Int` — export framebuffer as binary P6 PPM image.
- `fb_free(fb: Int) -> Int` — release framebuffer handle.
- `sdl_available() -> Int` — runtime probe (`1` if SDL2 shared library is present, `0` otherwise).

#### `stdlib/stage4/path.runelle` (`module path`)
- `path_is_abs(p: Int) -> Int` — `1` if `p` starts with `'/'`, else `0`.
- `path_normalize(p: Int) -> Int` — collapse `.`, `..`, repeated and trailing slashes (`""` -> `"."`, `"/.."` -> `"/"`).
- `path_join(a: Int, b: Int) -> Int` — join and normalize (`path_join(a, "/abs")` -> `path_normalize("/abs")`).
- `path_dirname(p: Int) -> Int` — POSIX parent directory.
- `path_basename(p: Int) -> Int` — POSIX final path component (`"/"` -> `"/"`).
- `path_extname(p: Int) -> Int` — extension including `'.'` (`".gitignore"` -> `""`, `".env.local"` -> `".local"`).

#### `stdlib/stage4/hash.runelle` (`module hash`)
- `u32_add(a: Int, b: Int) -> Int` — wrapping unsigned 32-bit addition without Stage-4 signed overflow trap.
- `u32_mul(a: Int, b: Int) -> Int` — wrapping unsigned 32-bit multiplication modulo `2^32`.
- `u32_rotr(x: Int, n: Int) -> Int` — logical unsigned 32-bit right rotation.
- `hash_fnv1a32(str_h: Int) -> Int` — standard 32-bit FNV-1a digest.
- `sha256_bytes(str_h: Int) -> Int` — raw 32-byte FIPS 180-4 SHA-256 digest handle.
- `sha256_hex(str_h: Int) -> Int` — 64-character lowercase hex FIPS 180-4 SHA-256 string handle.

#### `stdlib/stage4/json_dom.runelle` (`module json_dom`, requires `vec`, `str`, `hashmap`, `buf`)
- Kind constants: `JSON_ERR = 0`, `JSON_NULL = 1`, `JSON_BOOL = 2`, `JSON_INT = 3`, `JSON_STR = 4`, `JSON_ARR = 5`, `JSON_OBJ = 6`.
- Parsing & error inspection (malformed inputs return `JSON_ERR`, never trap): `json_parse(src_h: Int) -> Int`, `json_is_err(v: Int) -> Int`, `json_err_pos(v: Int) -> Int`, `json_err_msg(v: Int) -> Int`.
- Value construction: `jval_null() -> Int`, `jval_bool(b: Int) -> Int`, `jval_int(n: Int) -> Int`, `jval_str(s: Int) -> Int`, `jarr_new() -> Int`, `jarr_push(arr: Int, elem: Int) -> Int`, `jobj_new() -> Int`, `jobj_set(obj: Int, key_h: Int, elem: Int) -> Int`.
- Querying: `jval_kind(v: Int) -> Int`, `jval_as_int(v: Int) -> Int`, `jval_as_bool(v: Int) -> Int`, `jval_as_str(v: Int) -> Int`, `jarr_len(v: Int) -> Int`, `jarr_get(v: Int, idx: Int) -> Int`, `jobj_len(v: Int) -> Int`, `jobj_has(v: Int, key_h: Int) -> Int`, `jobj_get(v: Int, key_h: Int) -> Int`, `jobj_keys(v: Int) -> Int`.
- Serialization & cleanup: `json_stringify(v: Int) -> Int` *(canonical byte-sorted object keys)*, `jval_free(v: Int) -> Int`.

#### `stdlib/stage4/http.runelle` (`module http`, requires `vec`, `str`, `hashmap`, `buf`, `runtime-stage4-agent.c`)
- Request & header helpers: `http_ascii_lower(s: Int) -> Int`, `http_build_request(method_h: Int, path_h: Int, host_h: Int, extra_headers_h: Int, body_h: Int) -> Int`, `http_parse_headers(raw_h: Int) -> Int`, `http_parse_response(raw_h: Int) -> Int`.
- Chunked decoding: `http_chunk_dec_new() -> Int`, `http_chunk_dec_done(dec: Int) -> Int`, `http_chunk_dec_free(dec: Int) -> Int`, `http_chunk_dec_feed(dec: Int, chunk_h: Int) -> Int`, `http_decode_chunked(raw_h: Int) -> Int`.
- Response accessors: `http_resp_status(resp: Int) -> Int`, `http_resp_headers(resp: Int) -> Int`, `http_resp_header(resp: Int, name_h: Int) -> Int`, `http_resp_body(resp: Int) -> Int`, `http_resp_is_chunked(resp: Int) -> Int`, `http_resp_free(resp: Int) -> Int`.
- Transport & virtual I/O: `http_read_all_tcp(fd: Int, timeout_ms: Int) -> Int`, `http_read_all_tls(tls_h: Int, timeout_ms: Int) -> Int`, `http_send_tls(host_h: Int, port: Int, req_h: Int, ca_file_or_neg1: Int, verify_mode: Int, timeout_ms: Int) -> Int`, `http_get_https(host_h: Int, port: Int, path_h: Int, ca_file_or_neg1: Int, verify_mode: Int) -> Int`, `http_vsys_request(method_h: Int, path_h: Int) -> Int`.
- Server-Sent Events (SSE): `sse_parser_new() -> Int`, `sse_parser_feed(p: Int, chunk_h: Int) -> Int`, `sse_parser_finish(p: Int) -> Int`, `sse_parser_count(p: Int) -> Int`, `sse_parser_event_type(p: Int, idx: Int) -> Int`, `sse_parser_event_data(p: Int, idx: Int) -> Int`, `sse_parser_free(p: Int) -> Int`, `sse_parse_all(body_h: Int) -> Int`, `sse_is_done(data_h: Int) -> Int`.

#### `stdlib/stage4/ws.runelle` (`module ws`, requires `str`, `buf`, `http`, `runtime-stage4-agent.c`)
- Opcode constants: `WS_OP_CONT = 0`, `WS_OP_TEXT = 1`, `WS_OP_BIN = 2`, `WS_OP_CLOSE = 8`, `WS_OP_PING = 9`, `WS_OP_PONG = 10`.
- Handshake crypto: `ws_sha1_bytes(str_h: Int) -> Int`, `ws_base64_encode(data_h: Int) -> Int`, `ws_compute_accept(key_h: Int) -> Int`.
- Connection & framing: `ws_connect(host_h: Int, port: Int, path_h: Int, timeout_ms: Int) -> Int`, `ws_connect_tls(host_h: Int, port: Int, path_h: Int, ca_file_or_neg1: Int, verify_mode: Int, timeout_ms: Int) -> Int`, `ws_encode_client_frame(opcode: Int, payload_h: Int, mask_key: Int) -> Int`, `ws_send_frame(ws: Int, opcode: Int, payload_h: Int) -> Int`, `ws_send_text(ws: Int, text_h: Int) -> Int`, `ws_send_binary(ws: Int, bin_h: Int) -> Int`, `ws_send_ping(ws: Int, payload_h: Int) -> Int`, `ws_send_pong(ws: Int, payload_h: Int) -> Int`, `ws_send_close(ws: Int, code: Int) -> Int`.
- Receiving & cleanup: `ws_recv_frame(ws: Int, timeout_ms: Int) -> Int`, `ws_frame_opcode(f: Int) -> Int`, `ws_frame_fin(f: Int) -> Int`, `ws_frame_payload(f: Int) -> Int`, `ws_frame_free(f: Int) -> Int`, `ws_recv_message(ws: Int, timeout_ms: Int) -> Int`, `ws_close(ws: Int) -> Int`.

#### `stdlib/stage4/cdp.runelle` (`module cdp`, requires `vec`, `str`, `hashmap`, `buf`, `json_dom`, `http`, `ws`)
- `cdp_connect(host_h: Int, port: Int, path_h: Int) -> Int`, `cdp_call(cdp: Int, method_h: Int, params_jobj: Int) -> Int`, `cdp_navigate(cdp: Int, url_h: Int) -> Int`, `cdp_eval(cdp: Int, expr_h: Int) -> Int`, `cdp_query_selector(cdp: Int, selector_h: Int) -> Int`, `cdp_click(cdp: Int, x: Int, y: Int) -> Int`, `cdp_get_html(cdp: Int, node_id: Int) -> Int`, `cdp_close(cdp: Int) -> Int`.

#### `stdlib/stage4/mcp.runelle` (`module mcp`, requires `vec`, `str`, `hashmap`, `buf`, `json_dom`, `runtime-stage4-agent.c`)
- Dispatch constants: `MCP_DISPATCH_NONE = 0`, `MCP_DISPATCH_TOOL_CALL = -3`.
- Framing & stdio/pipe transport: `mcp_encode_msg(json_str_h: Int) -> Int`, `mcp_decode_msg(raw_h: Int) -> Int`, `mcp_proc_send_msg(proc_h: Int, json_str_h: Int) -> Int`, `mcp_proc_read_msg(proc_h: Int, timeout_ms: Int) -> Int`, `mcp_stdin_read_msg() -> Int`, `mcp_stdout_write_msg(json_str_h: Int) -> Int`.
- JSON-RPC builders & client: `mcp_make_result(id: Int, result_jval: Int) -> Int`, `mcp_make_tool_result(id: Int, text_h: Int, is_error: Int) -> Int`, `mcp_make_error(id: Int, code: Int, msg_h: Int) -> Int`, `mcp_client_init(proc_h: Int, client_name_h: Int, client_ver_h: Int) -> Int`, `mcp_list_tools(proc_h: Int, req_id: Int) -> Int`, `mcp_call_tool(proc_h: Int, req_id: Int, tool_name_h: Int, args_jobj: Int) -> Int`.
- Server registry & dispatch: `mcp_server_new(name_h: Int, version_h: Int) -> Int`, `mcp_server_register_tool(srv: Int, name_h: Int, desc_h: Int, schema_json_h: Int) -> Int`, `mcp_server_has_tool(srv: Int, name_h: Int) -> Int`, `mcp_server_free(srv: Int) -> Int`, `mcp_server_dispatch(srv: Int, req_json_h: Int) -> Int`.

#### `stdlib/stage4/html.runelle` (`module html`, requires `vec`, `str`, `hashmap`, `buf`)
- Node kind constants: `HTML_NODE_DOC = 0`, `HTML_NODE_ELEM = 1`, `HTML_NODE_TEXT = 2`.
- Parsing & querying: `html_parse(html_h: Int) -> Int`, `html_node_count(doc_h: Int) -> Int`, `html_node_kind(doc_h: Int, node_id: Int) -> Int`, `html_node_tag(doc_h: Int, node_id: Int) -> Int`, `html_node_children(doc_h: Int, node_id: Int) -> Int`, `html_attr(doc_h: Int, node_id: Int, attr_name_h: Int) -> Int`, `html_query_tag(doc_h: Int, tag_h: Int) -> Int`, `html_query_id(doc_h: Int, id_h: Int) -> Int`, `html_query_class(doc_h: Int, class_h: Int) -> Int`, `html_text(doc_h: Int, node_id: Int) -> Int`, `html_free(doc_h: Int) -> Int`.

#### `stdlib/stage4/prop_test.runelle` (`module prop_test`, requires `vec`, `str`, `buf`)
- Boundary constants: `PT_INT_MIN = -2147483648`, `PT_INT_MAX = 2147483647`.
- Deterministic PRNG: `rng_new(seed: Int) -> Int`, `rng_seed(rng: Int) -> Int`, `rng_calls(rng: Int) -> Int`, `rng_free(rng: Int) -> Int`, `rng_next_u32(rng: Int) -> Int`, `rng_next_u31(rng: Int) -> Int`, `rng_range(rng: Int, lo: Int, hi: Int) -> Int`.
- Generators: `gen_i32_range(rng: Int, lo: Int, hi: Int) -> Int`, `gen_edge_i32(rng: Int, case_idx: Int, lo: Int, hi: Int) -> Int`, `gen_edge_i32_any(rng: Int, case_idx: Int) -> Int`, `gen_ascii_str(rng: Int, min_len: Int, max_len: Int) -> Int`, `gen_vec_i32(rng: Int, min_len: Int, max_len: Int, lo: Int, hi: Int) -> Int`.
- Single & pair shrinking: `shrink_i32_toward_zero(x: Int) -> Int`, `shrink_pair_toward_zero(a: Int, b: Int) -> Int`, `shrink_i32_start(bad_x: Int) -> Int`, `shrink_i32_has_next(sh: Int) -> Int`, `shrink_i32_next(sh: Int) -> Int`, `shrink_i32_accept(sh: Int, cand: Int) -> Int`, `shrink_i32_best(sh: Int) -> Int`, `shrink_i32_steps(sh: Int) -> Int`, `shrink_i32_free(sh: Int) -> Int`, `shrink_pair_start(bad_a: Int, bad_b: Int) -> Int`, `shrink_pair_has_next(sh: Int) -> Int`, `shrink_pair_cand_a(sh: Int) -> Int`, `shrink_pair_cand_b(sh: Int) -> Int`, `shrink_pair_advance(sh: Int) -> Int`, `shrink_pair_accept(sh: Int, cand_a: Int, cand_b: Int) -> Int`, `shrink_pair_best_a(sh: Int) -> Int`, `shrink_pair_best_b(sh: Int) -> Int`, `shrink_pair_steps(sh: Int) -> Int`, `shrink_pair_free(sh: Int) -> Int`.
- Reporting: `prop_report_pass(name_h: Int, cases: Int, seed: Int) -> Int`, `prop_report_fail(name_h: Int, seed: Int, case_idx: Int, orig_x: Int, shrunk_x: Int, shrink_steps: Int) -> Int`, `prop_report_fail_pair(name_h: Int, seed: Int, case_idx: Int, orig_a: Int, orig_b: Int, shrunk_a: Int, shrunk_b: Int) -> Int`.

#### `stdlib/stage4/model_check.runelle` (`module model_check`, requires `vec`, `str`, `hashmap`, `buf`)
- State packing: `mc_pack2(a: Int, b: Int) -> Int`, `mc_pack3(a: Int, b: Int, c: Int) -> Int`, `mc_pack4(a: Int, b: Int, c: Int, d: Int) -> Int`, `mc_unpack_byte(state: Int, slot: Int) -> Int`.
- BFS engine & transitions: `mc_new(max_states: Int, max_depth: Int) -> Int`, `mc_visited_has(mc: Int, state: Int) -> Int`, `mc_mark_visited(mc: Int, state: Int, depth: Int) -> Int`, `mc_state_depth(mc: Int, state: Int) -> Int`, `mc_record_parent(mc: Int, state: Int, parent_state: Int, action: Int) -> Int`, `mc_push_init(mc: Int, state: Int) -> Int`, `mc_has_next(mc: Int) -> Int`, `mc_pop_state(mc: Int) -> Int`, `mc_enqueue_step(mc: Int, from_state: Int, action: Int, next_state: Int) -> Int`, `mc_register_action(mc: Int, action_id: Int, label_h: Int) -> Int`.
- Violations, traces & metrics: `mc_record_violation(mc: Int, bad_state: Int, inv_id: Int) -> Int`, `mc_trace_len(mc: Int, bad_state: Int) -> Int`, `mc_print_trace(mc: Int, bad_state: Int) -> Int`, `mc_stats(mc: Int) -> Int`, `mc_explored(mc: Int) -> Int`, `mc_visited_count(mc: Int) -> Int`, `mc_transitions(mc: Int) -> Int`, `mc_dedup_hits(mc: Int) -> Int`, `mc_violations(mc: Int) -> Int`, `mc_truncated(mc: Int) -> Int`, `mc_max_depth_seen(mc: Int) -> Int`, `mc_free(mc: Int) -> Int`.

#### `stdlib/stage4/sync.runelle` (`module sync`, `//@needs thread`, requires `runtime-stage4-concurrency.c`)
- Atomics (`seq_cst`, overflow-checked `atomic_add` traps exit `3`): `atomic_new(init: Int) -> Int`, `atomic_load(h: Int) -> Int`, `atomic_store(h: Int, v: Int) -> Int`, `atomic_add(h: Int, delta: Int) -> Int`, `atomic_cas(h: Int, expected: Int, desired: Int) -> Int`, `atomic_free(h: Int) -> Int`.
- Checked non-recursive mutexes (relock/unlocked/foreign unlock traps exit `2`): `mutex_new() -> Int`, `mutex_lock(h: Int) -> Int`, `mutex_unlock(h: Int) -> Int`, `mutex_free(h: Int) -> Int`.
- Bounded MPMC ring-buffer channels (`1 <= cap <= 65536`): `chan_new(cap: Int) -> Int`, `chan_send(h: Int, val: Int) -> Int`, `chan_try_send(h: Int, val: Int) -> Int`, `chan_recv_into(h: Int, atomic_out_h: Int) -> Int`, `chan_try_recv_into(h: Int, atomic_out_h: Int) -> Int`, `chan_recv(h: Int) -> Int`, `chan_close(h: Int) -> Int`, `chan_len(h: Int) -> Int`, `chan_free(h: Int) -> Int`.

#### `stdlib/stage4/thread.runelle` (`module thread`, `//@needs thread`, requires `runtime-stage4-concurrency.c`)
- OS thread context & spawn (worker code uses scalar ops + `sync`/`thread` externs only): `thread_is_worker() -> Int`, `thread_task_id() -> Int`, `thread_task_arg() -> Int`, `thread_spawn(task_id: Int, arg: Int) -> Int`, `thread_join(h: Int) -> Int`, `thread_cpu_count() -> Int`, `thread_yield() -> Int`.
- Worker pools (`1 <= n_workers <= 32`): `pool_new(n_workers: Int) -> Int`, `pool_submit(pool_h: Int, task_id: Int, arg: Int) -> Int`, `pool_wait_all(pool_h: Int) -> Int`, `pool_result(pool_h: Int, job_idx: Int) -> Int`, `pool_free(pool_h: Int) -> Int`.

#### `stdlib/stage4/event_loop.runelle` (`module event_loop`, requires `runtime-stage4-eventloop.c`)
- Event kind / interest bitmask constants: `EV_READ = 1`, `EV_WRITE = 2`, `EV_ERR = 4`, `EV_HUP = 8`, `EV_TIMER = 16`.
- Event loop & TCP lifecycle (`epoll` / `kqueue` / `WSAPoll`): `ev_new() -> Int`, `ev_free(ev_h: Int) -> Int`, `ev_tcp_listen(port: Int, backlog: Int) -> Int`, `ev_tcp_local_port(fd_h: Int) -> Int`, `ev_tcp_accept(listen_fd_h: Int) -> Int`, `ev_tcp_connect(host_h: Int, port: Int) -> Int`, `ev_watch(ev_h: Int, fd_h: Int, interest: Int, tag: Int) -> Int`, `ev_unwatch(ev_h: Int, fd_h: Int) -> Int`, `ev_poll(ev_h: Int, timeout_ms: Int) -> Int`, `ev_event_count(ev_h: Int) -> Int`, `ev_event_fd(ev_h: Int, idx: Int) -> Int`, `ev_event_kind(ev_h: Int, idx: Int) -> Int`, `ev_event_tag(ev_h: Int, idx: Int) -> Int`, `ev_read(fd_h: Int, buf_h: Int, off: Int, max_len: Int) -> Int`, `ev_write(fd_h: Int, buf_h: Int, off: Int, nbytes: Int) -> Int`, `ev_close(fd_h: Int) -> Int`.
- Timers & non-blocking helpers: `ev_timer_add(ev_h: Int, delay_ms: Int, repeat_ms: Int, tag: Int) -> Int`, `ev_timer_cancel(ev_h: Int, timer_h: Int) -> Int`, `ev_now_ms() -> Int`, `ev_has_kind(kind: Int, flag: Int) -> Int`, `ev_poll_accept_all(ev_h: Int, listen_fd_h: Int, interest: Int, tag: Int) -> Int`, `ev_write_all_nb(fd_h: Int, buf_h: Int, off: Int, total_len: Int) -> Int`, `ev_echo_step(fd_h: Int, buf_h: Int, max_len: Int) -> Int`, `ev_echo_buf(fd_h: Int, buf_h: Int) -> Int`.
- Non-blocking IPv4 UDP: `ev_udp_bind(port: Int) -> Int`, `ev_udp_local_port(udp_h: Int) -> Int`, `ev_udp_send(udp_h: Int, host_h: Int, port: Int, buf_h: Int, off: Int, nbytes: Int) -> Int`, `ev_udp_recv(udp_h: Int, buf_h: Int, off: Int, max_len: Int, meta_h: Int) -> Int`, `ev_udp_close(udp_h: Int) -> Int`.

#### `stdlib/stage4/generics.runelle` (`module generics`, lowered by `bootstrap/linux/x64/stage4/runellec4-front.runelle`)
- `Option<T>` (`None`, `Some(v: T)`): `opt_is_some<T>(o: Option<T>) -> Int`, `opt_is_none<T>(o: Option<T>) -> Int`, `opt_unwrap_or<T>(o: Option<T>, fallback: T) -> T`, `opt_unwrap<T>(o: Option<T>) -> T`, `opt_map<T, U>(o: Option<T>, f: Fn(T) -> U) -> Option<U>`, `opt_and_then<T, U>(o: Option<T>, f: Fn(T) -> Option<U>) -> Option<U>`.
- `Result<T, E>` (`Ok(v: T)`, `Err(e: E)`): `res_is_ok<T, E>(r: Result<T, E>) -> Int`, `res_is_err<T, E>(r: Result<T, E>) -> Int`, `res_unwrap_or<T, E>(r: Result<T, E>, fallback: T) -> T`, `res_unwrap<T, E>(r: Result<T, E>) -> T`, `res_unwrap_err<T, E>(r: Result<T, E>) -> E`, `res_map<T, U, E>(r: Result<T, E>, f: Fn(T) -> U) -> Result<U, E>`, `res_and_then<T, U, E>(r: Result<T, E>, f: Fn(T) -> Result<U, E>) -> Result<U, E>`.
- `VecOf<T>`: `vecof_with_cap<T>(init_cap: Int) -> VecOf<T>`, `vecof_new<T>() -> VecOf<T>`, `vecof_len<T>(v: VecOf<T>) -> Int`, `vecof_cap<T>(v: VecOf<T>) -> Int`, `vecof_push<T>(v: VecOf<T>, val: T) -> Int`, `vecof_pop<T>(v: VecOf<T>) -> Option<T>`, `vecof_get<T>(v: VecOf<T>, idx: Int) -> Option<T>`, `vecof_set<T>(v: VecOf<T>, idx: Int, val: T) -> Int`, `vecof_map<T, U>(v: VecOf<T>, f: Fn(T) -> U) -> VecOf<U>`, `vecof_fold<T, U>(v: VecOf<T>, init: U, f: Fn(U, T) -> U) -> U`, `vecof_free<T>(v: VecOf<T>) -> Int`.
- `MapOf<K, V>`: `mapof_with_cap<K, V>(init_cap: Int) -> MapOf<K, V>`, `mapof_new<K, V>() -> MapOf<K, V>`, `mapof_len<K, V>(m: MapOf<K, V>) -> Int`, `mapof_set<K, V>(m: MapOf<K, V>, key: K, val: V) -> Int`, `mapof_get<K, V>(m: MapOf<K, V>, key: K) -> Option<V>`, `mapof_contains<K, V>(m: MapOf<K, V>, key: K) -> Int`, `mapof_remove<K, V>(m: MapOf<K, V>, key: K) -> Option<V>`, `mapof_free<K, V>(m: MapOf<K, V>) -> Int`.

#### `stdlib/stage4/regex.runelle` (`module regex`)
- Compilation & errors: `regex_compile(pat_h: Int) -> Int`, `regex_is_err(re: Int) -> Int`, `regex_err(re: Int) -> Int`, `regex_free(re: Int) -> Int`.
- Matching & replacement (linear-time Thompson NFA, ReDoS-immune): `regex_match_compiled(re: Int, text_h: Int) -> Int`, `regex_find_range_compiled(re: Int, text_h: Int, start_pos: Int) -> Int`, `regex_match(pat_h: Int, text_h: Int) -> Int`, `regex_full_match(pat_h: Int, text_h: Int) -> Int`, `regex_find(pat_h: Int, text_h: Int) -> Int`, `regex_find_range(pat_h: Int, text_h: Int, start_pos: Int) -> Int`, `regex_find_end(pat_h: Int, text_h: Int, start_pos: Int) -> Int`, `regex_replace_all(pat_h: Int, text_h: Int, repl_h: Int) -> Int`.

#### `stdlib/stage4/crypto.runelle` (`module crypto`)
- Encoding & constant-time compare: `ct_eq(a_h: Int, b_h: Int) -> Int`, `crypto_hex_encode(bytes_h: Int) -> Int`, `crypto_hex_decode(hex_h: Int) -> Int`.
- MAC, KDF & AEAD (RFC 4231 / RFC 6070 / RFC 8439): `hmac_sha256(key_h: Int, msg_h: Int) -> Int`, `hmac_sha256_hex(key_h: Int, msg_h: Int) -> Int`, `pbkdf2_hmac_sha256(password_h: Int, salt_h: Int, iterations: Int, dk_len: Int) -> Int`, `chacha20_xor(key_h: Int, counter: Int, nonce_h: Int, input_h: Int) -> Int`, `poly1305_mac(key_h: Int, msg_h: Int) -> Int`, `chacha20_poly1305_seal(key_h: Int, nonce_h: Int, aad_h: Int, plaintext_h: Int) -> Int`, `chacha20_poly1305_open(key_h: Int, nonce_h: Int, aad_h: Int, ciphertext_and_tag_h: Int) -> Int`.

#### `stdlib/stage4/compress.runelle` (`module compress`)
- IEEE CRC32: `crc32_init() -> Int`, `crc32_update(crc: Int, data_h: Int, off: Int, len: Int) -> Int`, `crc32_finish(crc: Int) -> Int`, `crc32(data_h: Int) -> Int`.
- RFC 1951 Deflate/Inflate & RFC 1952 Gzip: `deflate_compress(data_h: Int) -> Int`, `inflate_decompress(comp_h: Int) -> Int`, `gzip_compress(data_h: Int) -> Int`, `gzip_decompress(gz_h: Int) -> Int`.

#### `stdlib/stage4/toml_csv.runelle` (`module toml_csv`)
- Constants: `TOML_ERR`, `TOML_STR`, `TOML_INT`, `TOML_BOOL`, `TOML_FLOAT`, `TOML_ARRAY`, `TOML_TABLE`.
- RFC 4180 CSV: `csv_table_new() -> Int`, `csv_table_add_row(doc: Int) -> Int`, `csv_table_push_cell(doc: Int, row: Int, val_h: Int) -> Int`, `csv_is_err(doc: Int) -> Int`, `csv_err_msg(doc: Int) -> Int`, `csv_row_count(doc: Int) -> Int`, `csv_col_count(doc: Int, row: Int) -> Int`, `csv_get(doc: Int, row: Int, col: Int) -> Int`, `csv_free(doc: Int) -> Int`, `csv_parse(src_h: Int) -> Int`, `csv_encode(doc: Int) -> Int`.
- TOML v1.0: `toml_doc_new() -> Int`, `toml_is_err(doc: Int) -> Int`, `toml_err_line(doc: Int) -> Int`, `toml_err_msg(doc: Int) -> Int`, `toml_has(doc: Int, key_path_h: Int) -> Int`, `toml_kind(doc: Int, key_path_h: Int) -> Int`, `toml_get(doc: Int, key_path_h: Int) -> Int`, `toml_get_int(doc: Int, key_path_h: Int, def_val: Int) -> Int`, `toml_get_bool(doc: Int, key_path_h: Int, def_val: Int) -> Int`, `toml_count(doc: Int) -> Int`, `toml_key_at(doc: Int, idx: Int) -> Int`, `toml_set_str(doc: Int, key_h: Int, val_h: Int) -> Int`, `toml_set_int(doc: Int, key_h: Int, val: Int) -> Int`, `toml_set_bool(doc: Int, key_h: Int, val: Int) -> Int`, `toml_free(doc: Int) -> Int`, `toml_parse(src_h: Int) -> Int`, `toml_encode(doc: Int) -> Int`.

#### `stdlib/stage4/btree_db.runelle` (`module btree_db`)
- Constant: `BTREE_PAGE_SIZE` (`4096`).
- Lifecycle, transactions, CRUD & verification: `btree_open(path_h: Int) -> Int`, `btree_checkpoint(db: Int) -> Int`, `btree_close(db: Int) -> Int`, `btree_begin(db: Int) -> Int`, `btree_commit(db: Int) -> Int`, `btree_rollback(db: Int) -> Int`, `btree_put(db: Int, key_h: Int, val_h: Int) -> Int`, `btree_get(db: Int, key_h: Int) -> Int`, `btree_has(db: Int, key_h: Int) -> Int`, `btree_del(db: Int, key_h: Int) -> Int`, `btree_count(db: Int) -> Int`, `btree_page_count(db: Int) -> Int`, `btree_verify(db: Int) -> Int`, `btree_compact(db: Int) -> Int`.
- Range scans: `btree_scan_new(db: Int, start_key_h: Int, end_key_h: Int) -> Int`, `btree_scan_next(cursor: Int) -> Int`, `btree_scan_key(cursor: Int) -> Int`, `btree_scan_val(cursor: Int) -> Int`, `btree_scan_free(cursor: Int) -> Int`.

#### `stdlib/stage4/args.runelle` (`module args`)
- Constants: `ARGS_ERR`, `ARGS_OK`, `ARGS_KIND_FLAG`, `ARGS_KIND_OPT`.
- Argument list & spec: `args_list_new() -> Int`, `args_list_push(list: Int, s_h: Int) -> Int`, `args_list_free(list: Int) -> Int`, `args_new() -> Int`, `args_add_flag(spec: Int, long_h: Int, short_ch: Int, help_h: Int) -> Int`, `args_add_opt(spec: Int, long_h: Int, short_ch: Int, default_h: Int, help_h: Int) -> Int`, `args_add_subcmd(spec: Int, name_h: Int, help_h: Int) -> Int`, `args_free(spec: Int) -> Int`.
- Parsing, inspection & help: `args_parse_list(spec: Int, list: Int) -> Int`, `args_parse_argv(spec: Int, start_idx: Int) -> Int`, `args_is_err(res: Int) -> Int`, `args_err_msg(res: Int) -> Int`, `args_subcmd(res: Int) -> Int`, `args_has_flag(res: Int, name_h: Int) -> Int`, `args_flag_count(res: Int, name_h: Int) -> Int`, `args_has_opt(res: Int, name_h: Int) -> Int`, `args_get_opt(res: Int, name_h: Int) -> Int`, `args_get_opt_int(res: Int, name_h: Int, def_val: Int) -> Int`, `args_pos_count(res: Int) -> Int`, `args_pos_get(res: Int, idx: Int) -> Int`, `args_rest_count(res: Int) -> Int`, `args_rest_get(res: Int, idx: Int) -> Int`, `args_format_help(spec: Int, prog_h: Int) -> Int`, `args_result_free(res: Int) -> Int`.

#### `stdlib/stage4/gpu.runelle` (`module gpu`, `runtime-stage4-cuda.c`, `//@needs media`)
- Device probe & lifecycle: `gpu_available() -> Int`, `gpu_device_name(out_h: Int) -> Int`, `gpu_device_name_str() -> Int`, `gpu_compute_cap(device_idx: Int) -> Int`, `gpu_arch_name(device_idx: Int) -> Int`, `gpu_init(device_idx: Int) -> Int`, `gpu_shutdown() -> Int`, `gpu_try_init(device_idx: Int) -> Int`, `gpu_select_backend(request_gpu: Int, device_idx: Int) -> Int`.
- Buffers, PTX modules & kernels: `gpu_alloc(bytes: Int) -> Int`, `gpu_free(buf_h: Int) -> Int`, `gpu_htod(buf_h: Int, src_h: Int, dst_off: Int, len: Int) -> Int`, `gpu_dtoh(buf_h: Int, dst_h: Int, src_off: Int, len: Int) -> Int`, `gpu_load_ptx(ptx_src_h: Int) -> Int`, `gpu_unload_mod(mod_h: Int) -> Int`, `gpu_launch_q8_matvec(mod_h: Int, rows: Int, cols: Int, w_buf: Int, scales_buf: Int, x_buf: Int, out_buf: Int) -> Int`, `gpu_launch_rmsnorm(mod_h: Int, rows: Int, cols: Int, x_buf: Int, w_buf: Int, eps_bits: Int, out_buf: Int) -> Int`, `gpu_launch_softmax(mod_h: Int, rows: Int, cols: Int, x_buf: Int, out_buf: Int) -> Int`, `gpu_sync() -> Int`, `gpu_unpack_lane_bits(lanes_h: Int, count: Int, out_f32_h: Int) -> Int`.
- Async streams, pinned host RAM, graphs & IPC/D2D: `gpu_stream_create() -> Int`, `gpu_stream_sync(stream_h: Int) -> Int`, `gpu_stream_destroy(stream_h: Int) -> Int`, `gpu_host_alloc_pinned(bytes: Int) -> Int`, `gpu_host_free_pinned(pin_h: Int) -> Int`, `gpu_htod_async(buf_h: Int, pin_h: Int, dst_off: Int, len: Int, stream_h: Int) -> Int`, `gpu_dtoh_async(buf_h: Int, pin_h: Int, src_off: Int, len: Int, stream_h: Int) -> Int`, `gpu_graph_begin_capture(stream_h: Int) -> Int`, `gpu_graph_end_launch(stream_h: Int) -> Int`, `gpu_graph_free(graph_h: Int) -> Int`, `gpu_ipc_export(buf_h: Int, out64_h: Int) -> Int`, `gpu_ipc_import(in64_h: Int, bytes: Int) -> Int`, `gpu_ipc_close(buf_h: Int) -> Int`, `gpu_d2d_async(dst_buf_h: Int, src_buf_h: Int, bytes: Int, stream_h: Int) -> Int`, `gpu_dev_ptr_lo(buf_h: Int) -> Int`, `gpu_dev_ptr_hi(buf_h: Int) -> Int`.

#### `stdlib/stage4/gui.runelle` (`module gui`, `runtime-stage4-gui.c`, `//@needs media`)
- Constants: `GUI_FLAG_WINDOWED`, `GUI_FLAG_HEADLESS`, `GUI_WIN_BORDERLESS`, `GUI_WIN_TRANSPARENT`, `GUI_WIN_ALWAYS_ON_TOP`, `AUDIO_FLAG_DEFAULT`, `AUDIO_FLAG_HEADLESS`, `GUI_EVENT_NONE`, `GUI_EVENT_CLOSE`, `GUI_EVENT_KEY_DOWN`, `GUI_EVENT_KEY_UP`, `GUI_EVENT_MOUSE_MOVE`, `GUI_EVENT_MOUSE_DOWN`, `GUI_EVENT_MOUSE_UP`.
- 2D Framebuffer & Events: `gui_rgba(r: Int, g: Int, b: Int, a: Int) -> Int`, `gui_rgb(r: Int, g: Int, b: Int) -> Int`, `gui_open(width: Int, height: Int, title_h: Int, flags: Int) -> Int`, `gui_close(win_h: Int) -> Int`, `gui_clear(win_h: Int, rgba: Int) -> Int`, `gui_set_pixel(win_h: Int, x: Int, y: Int, rgba: Int) -> Int`, `gui_get_pixel(win_h: Int, x: Int, y: Int) -> Int`, `gui_fill_rect(win_h: Int, x: Int, y: Int, w: Int, h: Int, rgba: Int) -> Int`, `gui_draw_line(win_h: Int, x0: Int, y0: Int, x1: Int, y1: Int, rgba: Int) -> Int`, `gui_present(win_h: Int) -> Int`, `gui_poll_event(win_h: Int) -> Int`, `gui_event_type(win_h: Int) -> Int`, `gui_event_key(win_h: Int) -> Int`, `gui_event_x(win_h: Int) -> Int`, `gui_event_y(win_h: Int) -> Int`, `gui_save_ppm(win_h: Int, path_h: Int) -> Int`, `gui_frame_hash(win_h: Int) -> Int`, `gui_set_flags(win_h: Int, flags: Int) -> Int`, `gui_copy_bgra(win_h: Int, out_h: Int, off: Int, premul: Int) -> Int`, `gui_draw_rect(win_h: Int, x: Int, y: Int, w: Int, h: Int, rgba: Int) -> Int`, `gui_draw_circle(win_h: Int, cx: Int, cy: Int, radius: Int, rgba: Int) -> Int`, `gui_fill_circle(win_h: Int, cx: Int, cy: Int, radius: Int, rgba: Int) -> Int`, `gui_draw_checker(win_h: Int, w: Int, h: Int, tile: Int, c0: Int, c1: Int) -> Int`.
- PCM16 Audio & WAV Export: `audio_open(sample_rate: Int, channels: Int, flags: Int) -> Int`, `audio_push_i16(audio_h: Int, sample: Int) -> Int`, `audio_push_buf(audio_h: Int, samples_i32_h: Int, count: Int) -> Int`, `audio_flush_wav(audio_h: Int, path_h: Int) -> Int`, `audio_sample_count(audio_h: Int) -> Int`, `audio_close(audio_h: Int) -> Int`, `audio_push_tone(audio_h: Int, freq_hz: Int, amp: Int, sample_rate: Int, num_samples: Int) -> Int`, `audio_push_square(audio_h: Int, freq_hz: Int, amp: Int, sample_rate: Int, num_samples: Int) -> Int`, `audio_push_silence(audio_h: Int, num_samples: Int) -> Int`.

#### `stdlib/stage4/sys64.runelle` (`module sys64`, `runtime-stage4-sys64.c`)
- Constants: `SYS64_FD_RO`, `SYS64_FD_RW_CREATE`, `SYS64_ARENA_MAX_MB`, `SYS64_FWHT256_LEN`.
- Checked `i64`/`u64`: `i64_new(lo: Int, hi: Int) -> Int`, `i64_from_i32(v: Int) -> Int`, `i64_lo(h: Int) -> Int`, `i64_hi(h: Int) -> Int`, `i64_add(a: Int, b: Int) -> Int`, `i64_sub(a: Int, b: Int) -> Int`, `i64_mul(a: Int, b: Int) -> Int`, `i64_div(a: Int, b: Int) -> Int`, `i64_rem(a: Int, b: Int) -> Int`, `i64_cmp(a: Int, b: Int) -> Int`, `u64_cmp(a: Int, b: Int) -> Int`, `i64_and(a: Int, b: Int) -> Int`, `i64_or(a: Int, b: Int) -> Int`, `i64_xor(a: Int, b: Int) -> Int`, `i64_shl(a: Int, n: Int) -> Int`, `i64_shr(a: Int, n: Int) -> Int`, `i64_sar(a: Int, n: Int) -> Int`, `i64_to_hex(h: Int, out_h: Int) -> Int`, `i64_free(h: Int) -> Int`.
- Strict `f32`/`f16`/`bf16`/FWHT256: `f32_add_bits(a: Int, b: Int) -> Int`, `f32_sub_bits(a: Int, b: Int) -> Int`, `f32_mul_bits(a: Int, b: Int) -> Int`, `f32_div_bits(a: Int, b: Int) -> Int`, `f32_sqrt_bits(a: Int) -> Int`, `f16_to_f32_bits(u16: Int) -> Int`, `f32_to_f16_bits(f32_bits: Int) -> Int`, `bf16_to_f32_bits(u16: Int) -> Int`, `f32_to_bf16_bits(f32_bits: Int) -> Int`, `f32_from_i32_bits(v: Int) -> Int`, `f32_to_i32_bits(f32_bits: Int) -> Int`, `f32_cmp_bits(a: Int, b: Int) -> Int`, `f32_exp_bits(x: Int) -> Int`, `f32_log_bits(x: Int) -> Int`, `f32_sin_bits(x: Int) -> Int`, `f32_cos_bits(x: Int) -> Int`, `f32_tanh_bits(x: Int) -> Int`, `f32_pow_bits(a: Int, b: Int) -> Int`, `f32_dot(a_h: Int, a_off: Int, b_h: Int, b_off: Int, count: Int) -> Int`, `f32_axpy(alpha_bits: Int, x_h: Int, x_off: Int, y_h: Int, y_off: Int, count: Int) -> Int`, `f32_fwht256(buf_h: Int, off: Int) -> Int`, `f32_rmsnorm(out_h: Int, x_h: Int, w_h: Int, n: Int, eps_bits: Int) -> Int`, `f32_softmax(buf_h: Int, off: Int, n: Int) -> Int`.
- Wrapping `u32` & quantized dot products: `u32_add_wrap(a: Int, b: Int) -> Int`, `u32_sub_wrap(a: Int, b: Int) -> Int`, `u32_mul_wrap(a: Int, b: Int) -> Int`, `u32_rotl_wrap(v: Int, n: Int) -> Int`, `u32_rotr_wrap(v: Int, n: Int) -> Int`, `q8_0_dot(q_h: Int, q_off: Int, x_h: Int, x_off: Int, n_blocks: Int) -> Int`, `q4_0_dot(q_h: Int, q_off: Int, x_h: Int, x_off: Int, n_blocks: Int) -> Int`, `q4_k_dot(q_h: Int, q_off: Int, x_h: Int, x_off: Int, n_superblocks: Int) -> Int`, `q6_k_dot(q_h: Int, q_off: Int, x_h: Int, x_off: Int, n_superblocks: Int) -> Int`, `aq2_0_dot(q_h: Int, q_off: Int, x_h: Int, x_off: Int, n_blocks: Int) -> Int`.
- `mmap`, `fd` & sparse arenas: `mmap_open_ro(path_h: Int) -> Int`, `mmap_size_lo(m: Int) -> Int`, `mmap_size_hi(m: Int) -> Int`, `mmap_read(m: Int, off_lo: Int, off_hi: Int, dst_h: Int, dst_off: Int, len: Int) -> Int`, `mmap_get8(m: Int, off_lo: Int, off_hi: Int) -> Int`, `mmap_get32(m: Int, off_lo: Int, off_hi: Int) -> Int`, `mmap_close(m: Int) -> Int`, `fd_open(path_h: Int, mode: Int) -> Int`, `fd_size_lo(fd: Int) -> Int`, `fd_size_hi(fd: Int) -> Int`, `fd_pread(fd: Int, off_lo: Int, off_hi: Int, dst_h: Int, dst_off: Int, len: Int) -> Int`, `fd_pwrite(fd: Int, off_lo: Int, off_hi: Int, src_h: Int, src_off: Int, len: Int) -> Int`, `fd_close(fd: Int) -> Int`, `arena_new(size_mb: Int) -> Int`, `arena_size_lo(a: Int) -> Int`, `arena_size_hi(a: Int) -> Int`, `arena_read(a: Int, off_lo: Int, off_hi: Int, dst_h: Int, dst_off: Int, len: Int) -> Int`, `arena_write(a: Int, off_lo: Int, off_hi: Int, src_h: Int, src_off: Int, len: Int) -> Int`, `arena_free(a: Int) -> Int`.

#### `stdlib/stage4/durable.runelle` (`module durable`, `runtime-stage4-durable.c`)
- Constants: `DURABLE_OK`, `DURABLE_ERR`, `DURABLE_FLOCK_BUSY`.
- CSPRNG, durability & clock: `durable_rand_bytes(out_h: Int, off: Int, len: Int) -> Int`, `durable_fsync(path_h: Int) -> Int`, `durable_dir_sync(dir_h: Int) -> Int`, `durable_flock_try(path_h: Int) -> Int`, `durable_flock_unlock(lock_h: Int) -> Int`, `durable_rename_atomic(src_h: Int, dst_h: Int) -> Int`, `durable_time_unix_ms_lo() -> Int`, `durable_time_unix_ms_hi() -> Int`.

#### `stdlib/stage4/blake3.runelle` (`module blake3`)
- `blake3_hash(msg_h: Int) -> Int`, `blake3_hex(msg_h: Int) -> Int`, `blake3_keyed(key32_h: Int, msg_h: Int) -> Int`, `blake3_derive_key(ctx_h: Int, mat_h: Int) -> Int`.

#### `stdlib/stage4/dst.runelle` (`module dst`)
- Simulation network: `dst_net_new(seed: Int, nodes: Int) -> Int`, `dst_rng_u32(net: Int) -> Int`, `dst_partition(net: Int, mask: Int) -> Int`, `dst_heal(net: Int) -> Int`, `dst_set_drop_reorder(net: Int, drop_pct: Int, reorder_flag: Int) -> Int`, `dst_send(net: Int, src: Int, dst: Int, tag: Int, payload_h: Int, delay_ticks: Int) -> Int`, `dst_tick(net: Int) -> Int`, `dst_recv_count(net: Int, node: Int) -> Int`, `dst_recv_pop(net: Int, node: Int) -> Int`, `dst_net_free(net: Int) -> Int`.
- HLC & Bloom filter: `hlc_new(node_id: Int) -> Int`, `hlc_tick(clk: Int, phys_ms: Int) -> Int`, `hlc_merge(clk: Int, remote_ms: Int, remote_log: Int, phys_ms: Int) -> Int`, `hlc_cmp(ms_a: Int, log_a: Int, id_a: Int, ms_b: Int, log_b: Int, id_b: Int) -> Int`, `hlc_ms(clk: Int) -> Int`, `hlc_log(clk: Int) -> Int`, `hlc_free(clk: Int) -> Int`, `bloom_new(bits: Int, hashes: Int) -> Int`, `bloom_add(bf: Int, key_h: Int) -> Int`, `bloom_maybe_has(bf: Int, key_h: Int) -> Int`, `bloom_free(bf: Int) -> Int`.

#### `stdlib/stage4/png.runelle` (`module png`)
- `png_encode_rgba(rgba_h: Int, width: Int, height: Int) -> Int`, `png_encode_rgb(rgb_h: Int, width: Int, height: Int) -> Int`, `png_decode(png_h: Int) -> Int`, `png_is_err(img_h: Int) -> Int`, `png_width(img_h: Int) -> Int`, `png_height(img_h: Int) -> Int`, `png_pixels(img_h: Int) -> Int`, `png_free(img_h: Int) -> Int`.

#### `stdlib/stage4/canvas2d.runelle` (`module canvas2d`)
- `c2d_new(width: Int, height: Int) -> Int`, `c2d_free(cv: Int) -> Int`, `c2d_width(cv: Int) -> Int`, `c2d_height(cv: Int) -> Int`, `c2d_pixels(cv: Int) -> Int`, `c2d_clear(cv: Int, rgba: Int) -> Int`, `c2d_blend_pixel(cv: Int, x: Int, y: Int, rgba: Int) -> Int`, `c2d_fill_rect(cv: Int, x: Int, y: Int, rw: Int, rh: Int, rgba: Int) -> Int`, `c2d_fill_round_rect(cv: Int, x: Int, y: Int, rw: Int, rh: Int, radius: Int, rgba: Int) -> Int`, `c2d_draw_line_aa(cv: Int, x0_in: Int, y0_in: Int, x1_in: Int, y1_in: Int, rgba: Int) -> Int`, `c2d_fill_triangle_tex(cv: Int, verts_h: Int, tex_rgba_h: Int, tex_w: Int, tex_h: Int, tint_rgba: Int) -> Int`, `c2d_draw_text8(cv: Int, x: Int, y: Int, text_h: Int, rgba: Int, scale: Int) -> Int`, `c2d_hash(cv: Int) -> Int`.

#### `stdlib/stage4/math3d.runelle` (`module math3d`)
- Constant: `M3D_ONE` (`65536`).
- Vectors: `vec2_new(x: Int, y: Int) -> Int`, `vec2_get(v: Int, i: Int) -> Int`, `vec2_set(v: Int, i: Int, val: Int) -> Int`, `vec2_add(a: Int, b: Int) -> Int`, `vec2_sub(a: Int, b: Int) -> Int`, `vec2_scale(a: Int, s: Int) -> Int`, `vec2_dot(a: Int, b: Int) -> Int`, `vec2_len(a: Int) -> Int`, `vec2_free(v: Int) -> Int`, `vec3_new(x: Int, y: Int, z: Int) -> Int`, `vec3_get(v: Int, i: Int) -> Int`, `vec3_set(v: Int, i: Int, val: Int) -> Int`, `vec3_add(a: Int, b: Int) -> Int`, `vec3_sub(a: Int, b: Int) -> Int`, `vec3_scale(a: Int, s: Int) -> Int`, `vec3_dot(a: Int, b: Int) -> Int`, `vec3_cross(a: Int, b: Int) -> Int`, `vec3_len(a: Int) -> Int`, `vec3_normalize(a: Int) -> Int`, `vec3_free(v: Int) -> Int`, `vec4_new(x: Int, y: Int, z: Int, w: Int) -> Int`, `vec4_get(v: Int, i: Int) -> Int`, `vec4_set(v: Int, i: Int, val: Int) -> Int`, `vec4_add(a: Int, b: Int) -> Int`, `vec4_dot(a: Int, b: Int) -> Int`, `vec4_free(v: Int) -> Int`.
- Matrices, quaternions & SpringBone: `mat4_identity() -> Int`, `mat4_get(m: Int, i: Int) -> Int`, `mat4_mul(a: Int, b: Int) -> Int`, `mat4_translate(x: Int, y: Int, z: Int) -> Int`, `mat4_scale(x: Int, y: Int, z: Int) -> Int`, `mat4_rotate_y(angle_q16: Int) -> Int`, `mat4_transform_vec4(m: Int, v: Int) -> Int`, `mat4_free(m: Int) -> Int`, `quat_new(x: Int, y: Int, z: Int, w: Int) -> Int`, `quat_identity() -> Int`, `quat_get(q: Int, i: Int) -> Int`, `quat_normalize(q: Int) -> Int`, `quat_mul(a: Int, b: Int) -> Int`, `quat_slerp(a: Int, b: Int, t_q16: Int) -> Int`, `quat_free(q: Int) -> Int`, `spring_chain_new(n_nodes: Int, root_x: Int, root_y: Int, root_z: Int, seg_len_q16: Int, stiffness_q16: Int, drag_q16: Int) -> Int`, `spring_chain_add_collider(sc: Int, cx: Int, cy: Int, cz: Int, radius_q16: Int) -> Int`, `spring_chain_step(sc: Int, root_x: Int, root_y: Int, root_z: Int, grav_y_q16: Int, dt_q16: Int) -> Int`, `spring_chain_get_pos(sc: Int, node_idx: Int) -> Int`, `spring_chain_free(sc: Int) -> Int`.

#### `stdlib/stage4/audio_dsp.runelle` (`module audio_dsp`)
- `dsp_fft_mag(pcm_i32_h: Int, n: Int) -> Int`, `dsp_rms_q16(pcm_i32_h: Int, n: Int) -> Int`, `dsp_lipsync_step(state_h: Int, pcm_i32_h: Int, n: Int, sample_rate: Int) -> Int`, `dsp_resample_linear(pcm_i32_h: Int, src_n: Int, src_rate: Int, dst_rate: Int) -> Int`.

#### `stdlib/stage4/ipc.runelle` (`module ipc`)
- `ipc_frame_encode(payload_h: Int) -> Int`, `ipc_frame_decode(buf_h: Int, off: Int) -> Int`, `osc_encode_msg(addr_h: Int, types_h: Int, args_i32_h: Int, n_args: Int) -> Int`, `osc_parse_msg(pkt_h: Int, off: Int, pkt_len: Int) -> Int`, `osc_get_addr(msg_h: Int) -> Int`, `osc_get_arg_count(msg_h: Int) -> Int`, `osc_get_arg_type(msg_h: Int, idx: Int) -> Int`, `osc_get_arg_f32_bits(msg_h: Int, idx: Int) -> Int`, `osc_get_arg_i32(msg_h: Int, idx: Int) -> Int`, `osc_get_arg_str(msg_h: Int, idx: Int) -> Int`, `osc_msg_free(msg_h: Int) -> Int`.

#### `stdlib/stage4/sandbox.runelle` (`module sandbox`, `runtime-stage4-sandbox.c`)
- Constants: `SB_ERR_EXEC`, `SB_ERR_TIMEOUT`, `SB_ERR_OUTPUT_CAP`, `SYS_OS_LINUX`, `SYS_OS_MACOS`, `SYS_OS_WINDOWS`, `SYS_ARCH_X64`, `SYS_ARCH_ARM64`.
- Sandbox & telemetry: `sb_limits_new(timeout_ms: Int, max_mem_mb: Int, max_out_bytes: Int) -> Int`, `sb_limits_free(limits_h: Int) -> Int`, `sb_nul_new() -> Int`, `sb_nul_push(buf_h: Int, entry_h: Int) -> Int`, `sb_nul_push_kv(buf_h: Int, key_h: Int, val_h: Int) -> Int`, `sb_nul_free(buf_h: Int) -> Int`, `sb_run(cmd_h: Int, argv_nul_h: Int, env_nul_h: Int, cwd_h: Int, limits_h: Int, out_h: Int, err_h: Int) -> Int`, `sys_cpu_count() -> Int`, `sys_mem_total_mb() -> Int`, `sys_mem_avail_mb() -> Int`, `sys_pid() -> Int`, `sys_os_id() -> Int`, `sys_arch_id() -> Int`, `sys_list_dir(dir_h: Int) -> Int`, `sys_stat_size(path_h: Int) -> Int`, `sys_is_dir(path_h: Int) -> Int`.

#### `stdlib/stage4/url_policy.runelle` (`module url_policy`)
- `url_parse(raw_h: Int) -> Int`, `url_is_err(u: Int) -> Int`, `url_scheme(u: Int) -> Int`, `url_host(u: Int) -> Int`, `url_port(u: Int) -> Int`, `url_origin(u: Int) -> Int`, `url_path(u: Int) -> Int`, `url_query(u: Int) -> Int`, `url_fragment(u: Int) -> Int`, `url_free(u: Int) -> Int`, `policy_new(allow_private: Int) -> Int`, `policy_allow_origin(pol: Int, origin_prefix_h: Int) -> Int`, `policy_check_url(pol: Int, url_h: Int) -> Int`, `policy_check_bearer(expected_h: Int, header_h: Int) -> Int`, `policy_free(pol: Int) -> Int`.

#### `stdlib/stage4/utf8.runelle` (`module utf8`)
- `utf8_seq_len(src_h: Int, off: Int) -> Int`, `utf8_is_valid(src_h: Int) -> Int`, `utf8_char_count(src_h: Int) -> Int`, `utf8_decode_at(src_h: Int, off: Int) -> Int`, `utf8_encode_cp(cp: Int) -> Int`, `utf8_to_lower_ascii(src_h: Int) -> Int`, `utf8_case_fold_eq(a_h: Int, b_h: Int) -> Int`, `utf8_truncate_bytes(src_h: Int, max_bytes: Int) -> Int`, `utf8_wrap_lines(src_h: Int, max_cols: Int) -> Int`.

#### `stdlib/stage4/json_raw.runelle` (`module json_raw`)
- Node kind constants: `JR_ERR = 0`, `JR_NULL = 1`, `JR_BOOL = 2`, `JR_NUM = 3`, `JR_STR = 4`, `JR_ARR = 5`, `JR_OBJ = 6`.
- Inspection & errors: `jr_kind(v: Int) -> Int`, `jr_is_err(v: Int) -> Int`, `jr_err_pos(v: Int) -> Int`, `jr_err_msg(v: Int) -> Int`.
- Constructors & accessors: `jr_null() -> Int`, `jr_bool(b: Int) -> Int`, `jr_bool_val(v: Int) -> Int`, `jr_int(n: Int) -> Int`, `jr_num_raw(v: Int) -> Int`, `jr_num_is_i32(v: Int) -> Int`, `jr_num_i32(v: Int, def_val: Int) -> Int`, `jr_str_owned(s: Int) -> Int`, `jr_str_copy(s: Int) -> Int`, `jr_str_val(v: Int) -> Int`, `jr_arr() -> Int`, `jr_arr_push(arr: Int, elem: Int) -> Int`, `jr_arr_len(arr: Int) -> Int`, `jr_arr_get(arr: Int, idx: Int) -> Int`, `jr_obj() -> Int`, `jr_obj_len(obj: Int) -> Int`, `jr_obj_key_at(obj: Int, idx: Int) -> Int`, `jr_obj_val_at(obj: Int, idx: Int) -> Int`, `jr_obj_set_owned(obj: Int, key_h: Int, val_node: Int) -> Int`, `jr_obj_get_lit(obj: Int, key_lit: Int) -> Int`, `jr_obj_get_ci_lit(obj: Int, key_lit: Int) -> Int`, `jr_obj_get_str_ci(obj: Int, key_lit: Int) -> Int`, `jr_obj_get_i32_ci(obj: Int, key_lit: Int, def_val: Int) -> Int`.
- Parsing, serialization & cleanup: `jr_parse(src_h: Int) -> Int`, `jr_write_escaped_str(b: Int, s: Int) -> Int`, `jr_write_escaped_lit(b: Int, lit: Int) -> Int`, `jr_write_val(b: Int, root: Int) -> Int`, `jr_stringify(v: Int) -> Int`, `jr_quote_str(s: Int) -> Int`, `jr_free(root: Int) -> Int`.

#### `stdlib/stage4/shm_ring.runelle` (`module shm_ring`, `runtime-stage4-synergy.c`)
- Constants: `SHM_FMT_RGBA8 = 1`, `SHM_FMT_BGRA8 = 2`, `SHM_META_BYTES = 24`.
- Segment lifecycle & frame exchange: `shm_create(name_h: Int, cap_bytes: Int) -> Int`, `shm_open(name_h: Int) -> Int`, `shm_write_rgba(shm_h: Int, width: Int, height: Int, seq: Int, pix_h: Int) -> Int`, `shm_write_bgra(shm_h: Int, width: Int, height: Int, seq: Int, pix_h: Int) -> Int`, `shm_read_frame(shm_h: Int, meta_out_h: Int, pix_out_h: Int) -> Int`, `shm_seq(shm_h: Int) -> Int`, `shm_close(shm_h: Int) -> Int`, `shm_unlink(name_h: Int) -> Int`.
- Metadata helpers: `shm_meta_new() -> Int`, `shm_meta_seq(meta_h: Int) -> Int`, `shm_meta_width(meta_h: Int) -> Int`, `shm_meta_height(meta_h: Int) -> Int`, `shm_meta_fmt(meta_h: Int) -> Int`, `shm_meta_stride(meta_h: Int) -> Int`, `shm_meta_len(meta_h: Int) -> Int`.

#### `stdlib/stage4/proc_ipc.runelle` (`module proc_ipc`, `runtime-stage4-synergy.c`)
- Constants: `PROC_ARG_SEP = 31`, `PROC_FLAG_NEW_GROUP = 1`.
- Process pipes & lifecycle: `proc_spawn(cmd_argv_sep_h: Int, env_sep_h: Int, flags: Int) -> Int`, `proc_write(proc_h: Int, data_h: Int) -> Int`, `proc_close_stdin(proc_h: Int) -> Int`, `proc_read_stdout(proc_h: Int, max_bytes: Int, timeout_ms: Int) -> Int`, `proc_read_stderr(proc_h: Int, max_bytes: Int, timeout_ms: Int) -> Int`, `proc_pid(proc_h: Int) -> Int`, `proc_alive(proc_h: Int) -> Int`, `proc_kill(proc_h: Int) -> Int`, `proc_wait(proc_h: Int, timeout_ms: Int) -> Int`, `proc_close(proc_h: Int) -> Int`.
- Watchdog, locking, durability, clock & JSON: `parent_alive(pid: Int) -> Int`, `dir_lock(dir_h: Int) -> Int`, `dir_unlock(lock_h: Int) -> Int`, `atomic_write_sync(path_h: Int, data_h: Int) -> Int`, `mono_ms() -> Int`, `mono_diff_ms(start_ms: Int, end_ms: Int) -> Int`, `eco_version_json(name_h: Int, version_h: Int, protocol_h: Int) -> Int`, `eco_health_json(name_h: Int, ok: Int, uptime_ms: Int, detail_h: Int) -> Int`.

#### `stdlib/stage4/scalar64.runelle` (`module scalar64`, `runtime-stage4-scalar.c`)
- `f64` construction, conversion & access: `f64_new(lo: Int, hi: Int) -> Int`, `f64_from_i32(v: Int) -> Int`, `f64_to_i32(h: Int) -> Int`, `f64_from_u64(h: Int) -> Int`, `f64_to_u64(h: Int) -> Int`, `f64_lo(h: Int) -> Int`, `f64_hi(h: Int) -> Int`, `f64_free(h: Int) -> Int`, `f64_from_f32_bits(bits: Int) -> Int`, `f64_to_f32_bits(h: Int) -> Int`.
- `f64` math, comparisons & formatting: `f64_add(a: Int, b: Int) -> Int`, `f64_sub(a: Int, b: Int) -> Int`, `f64_mul(a: Int, b: Int) -> Int`, `f64_div(a: Int, b: Int) -> Int`, `f64_mod(a: Int, b: Int) -> Int`, `f64_neg(a: Int) -> Int`, `f64_abs(a: Int) -> Int`, `f64_floor(a: Int) -> Int`, `f64_ceil(a: Int) -> Int`, `f64_round(a: Int) -> Int`, `f64_sqrt(a: Int) -> Int`, `f64_exp(a: Int) -> Int`, `f64_log(a: Int) -> Int`, `f64_pow(a: Int, b: Int) -> Int`, `f64_sin(a: Int) -> Int`, `f64_cos(a: Int) -> Int`, `f64_cmp(a: Int, b: Int) -> Int`, `f64_eq(a: Int, b: Int) -> Int`, `f64_lt(a: Int, b: Int) -> Int`, `f64_lte(a: Int, b: Int) -> Int`, `f64_gt(a: Int, b: Int) -> Int`, `f64_gte(a: Int, b: Int) -> Int`, `f64_parse(str_h: Int) -> Int`, `f64_format(h: Int) -> Int`, `f64_to_fixed(h: Int, digits: Int) -> Int`.
- Wrapping `u64` & `f32` helpers: `u64_add_wrap(a: Int, b: Int) -> Int`, `u64_sub_wrap(a: Int, b: Int) -> Int`, `u64_mul_wrap(a: Int, b: Int) -> Int`, `u64_from_u32(v: Int) -> Int`, `u64_parse(str_h: Int) -> Int`, `u64_format(h: Int) -> Int`, `f32_from_u64(h: Int) -> Int`, `f32_to_u64(bits: Int) -> Int`, `f32_parse_bits(str_h: Int) -> Int`, `f32_format_bits(bits: Int) -> Int`, `f32_neg_bits(bits: Int) -> Int`, `f32_abs_bits(bits: Int) -> Int`, `f32_floor_bits(bits: Int) -> Int`, `f32_ceil_bits(bits: Int) -> Int`, `f32_round_bits(bits: Int) -> Int`.

#### `stdlib/stage4/i64_fast.runelle` (`module i64_fast`, `runtime-stage4-fast.c`)
- Fast dst-reusing 64-bit integer helpers (separate from `scalar64.runelle` / `runtime-stage4-scalar.c` to avoid duplicate `r4_f64_*` symbols; hardware-inlined by `rc5opt`/`rc5win64`/`rc5arm64`): `i64f_new(lo: Int, hi: Int) -> Int`, `i64f_from_i32(v: Int) -> Int`, `i64f_from_u32(v: Int) -> Int`, `i64f_set(h: Int, lo: Int, hi: Int) -> Int`, `i64f_lo(h: Int) -> Int`, `i64f_hi(h: Int) -> Int`, `i64f_free(h: Int) -> Int`, `i64f_add(dst: Int, a: Int, b: Int) -> Int`, `i64f_sub(dst: Int, a: Int, b: Int) -> Int`, `i64f_mul(dst: Int, a: Int, b: Int) -> Int`, `i64f_lt(a: Int, b: Int) -> Int`, `i64f_eq(a: Int, b: Int) -> Int`, `u64f_add(dst: Int, a: Int, b: Int) -> Int`, `u64f_sub(dst: Int, a: Int, b: Int) -> Int`, `u64f_mul(dst: Int, a: Int, b: Int) -> Int`, `u64f_and(dst: Int, a: Int, b: Int) -> Int`, `u64f_or(dst: Int, a: Int, b: Int) -> Int`, `u64f_xor(dst: Int, a: Int, b: Int) -> Int`, `u64f_shl(dst: Int, a: Int, shift: Int) -> Int`, `u64f_shr(dst: Int, a: Int, shift: Int) -> Int`, `u64f_lt(a: Int, b: Int) -> Int`.

#### `stdlib/stage4/http_server.runelle` (`module http_server`, `runtime-stage4-ecosys.c`)
- `http_srv_listen(port: Int) -> Int`, `http_srv_port(srv_h: Int) -> Int`, `http_srv_accept(srv_h: Int, timeout_ms: Int) -> Int`, `http_srv_read_req(cli_h: Int, timeout_ms: Int) -> Int`, `http_srv_send_resp(cli_h: Int, status: Int, ctype_h: Int, body_h: Int) -> Int`, `http_srv_send_sse_hdr(cli_h: Int) -> Int`, `http_srv_send_sse_chunk(cli_h: Int, event_h: Int, data_h: Int) -> Int`, `http_srv_close(h: Int) -> Int`, `http_cli_req(method_h: Int, url_h: Int, hdrs_h: Int, body_h: Int, timeout_ms: Int) -> Int`.

#### `stdlib/stage4/thread_pool.runelle` (`module thread_pool`, `runtime-stage4-ecosys.c`)
- `tp_cpu_count() -> Int`, `tp_new(n_threads: Int) -> Int`, `tp_parallel_gemm_f32(tp: Int, out_h: Int, w_h: Int, x_h: Int, rows: Int, cols: Int) -> Int`, `tp_parallel_gemm_q8_0(tp: Int, out_h: Int, q_h: Int, x_h: Int, rows: Int, n_blocks: Int) -> Int`, `tp_parallel_gemm_q4_0(tp: Int, out_h: Int, q_h: Int, x_h: Int, rows: Int, n_blocks: Int) -> Int`, `tp_parallel_gemm_q4_k(tp: Int, out_h: Int, q_h: Int, x_h: Int, rows: Int, n_sb: Int) -> Int`, `tp_parallel_gemm_q6_k(tp: Int, out_h: Int, q_h: Int, x_h: Int, rows: Int, n_sb: Int) -> Int`, `tp_parallel_gemm_aq2_0(tp: Int, out_h: Int, q_h: Int, x_h: Int, rows: Int, n_blocks: Int) -> Int`, `tp_free(tp: Int) -> Int`.

#### `stdlib/stage4/image_codec.runelle` (`module image_codec`, `runtime-stage4-ecosys.c`)
- `img_decode(bytes_h: Int) -> Int`, `img_width(img_h: Int) -> Int`, `img_height(img_h: Int) -> Int`, `img_frame_count(img_h: Int) -> Int`, `img_frame_delay_ms(img_h: Int, frame_idx: Int) -> Int`, `img_frame_rgba(img_h: Int, frame_idx: Int) -> Int`, `img_free(img_h: Int) -> Int`, `img_encode_png(rgba_h: Int, w: Int, h: Int) -> Int`.

#### `stdlib/stage4/font_ttf.runelle` (`module font_ttf`, `runtime-stage4-ecosys.c`)
- `ttf_load(ttf_bytes_h: Int) -> Int`, `ttf_measure_w(font_h: Int, text_h: Int, px_size: Int) -> Int`, `ttf_draw_rgba(font_h: Int, rgba_h: Int, fb_w: Int, fb_h: Int, x: Int, y: Int, text_h: Int, px_size: Int, argb: Int) -> Int`, `ttf_free(font_h: Int) -> Int`.

### 3.3 Live-Verified Stage-4 Examples

Every Stage-4 snippet below is compiled and executed by **both** `rc4_3` and `rc4opt_3` in `tests/agent-ergonomics.test.js`, asserting identical stdout and exit codes.

#### `buf` + `path` + `hash` (FIPS 180-4 SHA-256) + `hashmap` Pipeline

<!-- runelle-test: libs=stdlib/stage4/str.runelle,stdlib/stage4/hashmap.runelle,stdlib/stage4/io.runelle,stdlib/stage4/buf.runelle,stdlib/stage4/path.runelle,stdlib/stage4/hash.runelle exit=0 stdout="norm=/pkg/src/main.runelle ext=.runelle sha=ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad hits=2" -->
```runelle stage4
program

fn main() -> Int {
  let joined = path_join("/pkg/sub/../src/", "./main.runelle")
  let ext = path_extname(joined)
  let digest = sha256_hex("abc")

  // Wrapping 32-bit helpers avoid signed Int32 overflow traps
  let wrap = u32_add(2147483647, 1)
  geis wrap == -2147483648

  let counts = smap_new()
  smap_put(counts, "ok", 1)
  smap_put(counts, "ok", smap_get(counts, "ok") + 1)
  let hits = smap_get_or(counts, "ok", 0)
  geis smap_get_or(counts, "missing", 99) == 99

  let b = buf_new()
  buf_push_str(b, "norm=")
  buf_push_str(b, joined)
  buf_push_str(b, " ext=")
  buf_push_str(b, ext)
  buf_push_str(b, " sha=")
  buf_push_str(b, digest)
  buf_push_str(b, " hits=")
  buf_push_i32(b, hits)
  let line = buf_to_str(b)
  io_println(line)

  str_free(line)
  buf_free(b)
  smap_free(counts)
  str_free(digest)
  str_free(ext)
  str_free(joined)
  return 0
}
```

#### `json_dom` Parse, Error Handling, Mutation, and Canonical Round-Trip

<!-- runelle-test: libs=stdlib/stage4/vec.runelle,stdlib/stage4/str.runelle,stdlib/stage4/hashmap.runelle,stdlib/stage4/io.runelle,stdlib/stage4/buf.runelle,stdlib/stage4/json_dom.runelle exit=0 stdout="{\"a\":7,\"items\":[10,20],\"ok\":true}" -->
```runelle stage4
program

fn main() -> Int {
  // Malformed JSON returns structured JSON_ERR rather than trapping
  let bad = json_parse("{\"broken\": [1,}")
  geis json_is_err(bad) == 1 && jval_kind(bad) == JSON_ERR && json_err_pos(bad) >= 0
  jval_free(bad)

  // Parse, mutate, and emit canonical key-sorted JSON
  let doc = json_parse("{\"ok\":true,\"a\":3}")
  geis json_is_err(doc) == 0
  jobj_set(doc, "a", jval_int(jval_as_int(jobj_get(doc, "a")) + 4))
  let arr = jarr_new()
  jarr_push(arr, jval_int(10))
  jarr_push(arr, jval_int(20))
  jobj_set(doc, "items", arr)

  let out = json_stringify(doc)
  io_println(out)
  str_free(out)
  jval_free(doc)
  return 0
}
```

#### Spell Dialect `mem` Word-vs-Byte Indexing (`get32` vs `get8`) + `form`/`aspect`/`match`

<!-- runelle-test: libs=stdlib/stage4/mem.runelle,stdlib/stage4/str.runelle,stdlib/stage4/io.runelle,stdlib/stage4/buf.runelle exit=0 stdout="w0=258 b0=2 b1=1 tag=109" -->
```runelle stage4-spell
domain layout
grant aspect Packet { Ping(code: Int), Data(word: Int) }
grant art classify(p: Packet) -> Int {
  return match p {
    Packet::Ping(code) => code + 100,
    Packet::Data(word) => word,
    _ => -1,
  }
}

system
access layout.classify

art main() -> Int {
  // Allocate 8 bytes = 2 little-endian 32-bit words (word indices 0 and 1)
  bind raw = alloc(8)
  geis len(raw) == 8
  set32(raw, 0, 258) // 0x00000102 -> byte 0 = 2, byte 1 = 1
  set32(raw, 1, 9)

  bind w0 = get32(raw, 0)
  bind b0 = get8(raw, 0)
  bind b1 = get8(raw, 1)
  bind tag = invoke classify(Packet::Ping(get32(raw, 1)))
  geis w0 == 258 && b0 == 2 && b1 == 1 && tag == 109

  bind out = buf_new()
  buf_push_str(out, "w0=")
  buf_push_i32(out, w0)
  buf_push_str(out, " b0=")
  buf_push_i32(out, b0)
  buf_push_str(out, " b1=")
  buf_push_i32(out, b1)
  buf_push_str(out, " tag=")
  buf_push_i32(out, tag)
  bind line = buf_to_str(out)
  io_println(line)

  str_free(line)
  buf_free(out)
  free(raw)
  return 0
}
```

#### Stage-4 Deterministic Safety Traps (Exit `3` Overflow & Exit `2` `geis`)

Checked `Int32` overflow deterministically exits with status `3` under both `rc4_3` and `rc4opt_3`:

<!-- runelle-test: exit=3 stdout="" -->
```runelle stage4
program
fn main() -> Int {
  let max_i32 = 2147483647
  return max_i32 + 1
}
```

A failing `geis` runtime guard deterministically exits with status `2` under both `rc4_3` and `rc4opt_3`:

<!-- runelle-test: exit=2 stdout="" -->
```runelle stage4-spell
system
art main() -> Int {
  bind limit = 10
  geis limit < 5
  return 0
}
```

---

## 4. Cross-Compilation & Accelerator Recipes

### 4.1 Platform Target Matrix

| Target | Mode B Command | Stage-4 Self-Hosted Compiler | Stage-4 Runtime | Object / ABI |
| --- | --- | --- | --- | --- |
| **Linux x86-64** | `node tools/runelle-native.js build entry.runelle --target linux-x64 --opt v3 -o app` | `bootstrap/linux/x64/stage4/runellec4.runelle` (`rc4_3`) or `runellec4-opt.runelle` (`rc4opt_3`) | `bootstrap/linux/x64/stage4/runtime-stage4.c` | ELF64 `EM_X86_64`, System V AMD64, `GNU_STACK RW` |
| **Windows x64** | `node tools/runelle-native.js build entry.runelle --target win64-coff -o app.obj` *(or `bootstrap/linux/x64/runellec-win64.runelle`)* | `bootstrap/linux/x64/stage4/runellec4-win64.runelle` | `bootstrap/linux/x64/stage4/runtime-stage4-portable.c` | PE/COFF `0x8664` `.obj`, Microsoft x64 ABI (`32` B shadow space) |
| **macOS ARM64** | `node tools/runelle-native.js build entry.runelle --target arm64-macho -o app.o` *(or `bootstrap/linux/x64/runellec-arm64.runelle`)* | `bootstrap/linux/x64/stage4/runellec4-arm64.runelle` (`--format macho`) | `bootstrap/linux/x64/stage4/runtime-stage4-portable.c` | Mach-O 64-bit `arm64` `.o`, Apple AAPCS64 (`_`-prefixed symbols) |
| **Linux ARM64** | `node tools/runelle-native.js build entry.runelle --target arm64-elf -o app.o` *(or `// target: arm64-elf` with `runellec-arm64.runelle`)* | `bootstrap/linux/x64/stage4/runellec4-arm64.runelle` (`--format elf`) | `bootstrap/linux/x64/stage4/runtime-stage4-portable.c` | ELF64 `EM_AARCH64` `.o`, AAPCS64, `GNU_STACK RW` |
| **WebAssembly** | `node tools/runelle-native.js build entry.runelle --target wasm -o app.wasm` | *(Mode B only)* | Zero-import `memory` + `observe(fuel)` | `wasm32` |

### 4.2 Stage-4 Cross-Compilation & Cross-OS CI Bundle Recipes

Compile the Stage-4 cross-compilers directly with `rc4_3`, or use `tools/ci/stage4-cross-verify.js` and `tools/ci/native-cross-verify.js`:

```sh
# Compile Stage-4 cross-compilers natively using rc4_3
timeout 20s /usr/bin/setpriv --no-new-privs /usr/bin/prlimit --cpu=10 \
  ./rc4_3 < bootstrap/linux/x64/stage4/runellec4-win64.runelle > rc4_win64.o
cc runtime-stage4.o rc4_win64.o -Wl,-z,noexecstack -o rc4_win64

timeout 20s /usr/bin/setpriv --no-new-privs /usr/bin/prlimit --cpu=10 \
  ./rc4_3 < bootstrap/linux/x64/stage4/runellec4-arm64.runelle > rc4_arm64.o
cc runtime-stage4.o rc4_arm64.o -Wl,-z,noexecstack -o rc4_arm64

# Emit cross-target Stage-4 objects
timeout 20s /usr/bin/setpriv --no-new-privs /usr/bin/prlimit --cpu=10 \
  ./rc4_win64 < app.runelle > app_win64.obj
timeout 20s /usr/bin/setpriv --no-new-privs /usr/bin/prlimit --cpu=10 \
  ./rc4_arm64 --format macho < app.runelle > app_macos_arm64.o
timeout 20s /usr/bin/setpriv --no-new-privs /usr/bin/prlimit --cpu=10 \
  ./rc4_arm64 --format elf < app.runelle > app_linux_arm64.o

# Cross-OS verification & bundle handoff (Linux x64 emits -> target OS links & executes)
node tools/ci/stage4-cross-verify.js --target linux-x64
node tools/ci/stage4-cross-verify.js --target win64-coff --compile-only
node tools/ci/stage4-cross-verify.js --target arm64-macho --compile-only
node tools/ci/stage4-cross-verify.js --target arm64-elf --compile-only
node tools/ci/stage4-cross-verify.js --emit-bundle ./stage4-cross-objects

# On target OS host:
# Windows x64:   node tools/ci/stage4-cross-verify.js --target win64-coff --verify-bundle ./stage4-cross-objects
# macOS ARM64:   node tools/ci/stage4-cross-verify.js --target arm64-macho --verify-bundle ./stage4-cross-objects
# Linux ARM64:   node tools/ci/stage4-cross-verify.js --target arm64-elf --verify-bundle ./stage4-cross-objects
```

### 4.3 AVX2 SIMD Checked Kernels (Linux x86-64)

Both `tools/runelle-native.js simd-build` and self-hosted `bootstrap/linux/x64/runellec-simd.runelle` emit a bit-identical, zero-relocation 2,114-byte ELF64 `.o` exporting 4 checked leaf System V AMD64 kernels (`checked_add_i32_avx2`, `checked_sum_i32_avx2`, `checked_dot_i32_avx2`, `bytes_scan_json_avx2`) with mandatory `vzeroupper` before every exit or scalar fallback:

```sh
# Emit checked 4-kernel AVX2 ELF64 object
node tools/runelle-native.js simd-build -o runelle-simd.o

# Run full hardware AVX2 verification suites
node --test compiler/experimental/simd-x64/simd-x64.test.js
node --test bootstrap/linux/x64/runellec-simd.test.js
```

### 4.4 CUDA Checked GPU Kit (`compiler/cuda-kit/`)

Runelle provides 7 checked GPU kernels (`add_i32`, `add_i32_vec4`, `row_sum_i32`, `dot_f32_batch`, `matmul_i32`, `matmul_i32_tiled`, `matmul_f32`) with strict non-broadcast shape validation, non-fused IEEE 754 binary32 arithmetic, canonical `+0.0`, subnormal preservation, and NaN/Inf rejection. `compiler/cuda-add/` remains frozen and untouched.

> [!IMPORTANT]
> On GPU-less hosts, all CUDA kit reports MUST record `gpuVerified: false` and only `--host-only` verification is permitted. GPU compilation and kernel execution require NVIDIA GPU hardware with `nvcc`.

```sh
# List kernels and inspect toolchain / GPU visibility
node compiler/cuda-kit/index.js --list-kernels
bash compiler/cuda-kit/home-rtx5080-all.sh --check

# GPU-less host verification (reports gpuVerified: false)
bash compiler/cuda-kit/home-rtx5080-all.sh --host-only --mode quick \
  --out /tmp/rtx5080-host.json --report /tmp/rtx5080-host.md
node --test compiler/cuda-kit/cuda-kit.test.js

# On NVIDIA GPU hardware (mandatory exact binary32 nvcc flags: --fmad=false --ftz=false --prec-div=true --prec-sqrt=true):
bash compiler/cuda-kit/home-rtx5080-all.sh --mode confirm \
  --out rtx5080-confirm.json --report rtx5080-report.md
```

---

## 5. Native DWARF v4 Debugging Recipes

### 5.1 Mode B DWARF v4 (`--debug` / `-g`)

```sh
# Build Mode B native binary with DWARF v4 sections (.debug_info, .debug_abbrev, .debug_line, .debug_str)
node tools/runelle-native.js build entry.runelle \
  --lib stdlib/json.runelle --opt v3 --debug -o ./json_dbg

readelf --debug-dump=info,abbrev,line ./json_dbg
objdump -d -l ./json_dbg
```

### 5.2 Stage-4 Pure-Runelle Native DWARF v4 (`runellec4-dwarf.runelle`)

Build `rc4_dwarf` directly from `rc4_3`, compile multi-file Stage-4 programs with `--lib ... --src ...` so every file keeps its own 1-indexed DWARF line table, and link with `cc -g`:

```sh
# 1. Build runtime with debug symbols and compile rc4_dwarf via rc4_3
cc -g -O2 -Wall -Wextra -Werror -c bootstrap/linux/x64/stage4/runtime-stage4.c -o runtime-stage4.o
timeout 20s /usr/bin/setpriv --no-new-privs /usr/bin/prlimit --cpu=10 \
  ./rc4_3 < bootstrap/linux/x64/stage4/runellec4-dwarf.runelle > rc4_dwarf.o
cc -g runtime-stage4.o rc4_dwarf.o -Wl,-z,noexecstack -o rc4_dwarf

# 2. Compile a multi-file Stage-4 application with full DWARF v4 line/arg/local info
timeout 20s /usr/bin/setpriv --no-new-privs /usr/bin/prlimit --cpu=10 \
  ./rc4_dwarf \
    --lib stdlib/stage4/vec.runelle \
    --lib stdlib/stage4/str.runelle \
    --lib stdlib/stage4/io.runelle \
    --src ./debug_app.runelle > debug_app.o
cc -g runtime-stage4.o debug_app.o -Wl,-z,noexecstack -o debug_app

# 3. Validate DWARF sections (zero warnings on stderr) & resolve PCs
readelf --debug-dump=info,abbrev,line debug_app
objdump -d -l debug_app
addr2line -e debug_app -f -p 0x<pc>

# 4. Non-interactive batch GDB inspection (breakpoints, backtrace, live args & mutated locals)
gdb --batch -nx \
  -ex "set pagination off" \
  -ex "break accumulate_squares" \
  -ex "run" \
  -ex "bt" \
  -ex "info args" \
  -ex "next" \
  -ex "info locals" \
  ./debug_app
```

#### Live-Verified Stage-4 DWARF Debug Target

This program is compiled and verified in `tests/agent-ergonomics.test.js` under `rc4_3`, `rc4opt_3`, **and** `rc4_dwarf` (asserting clean `readelf --debug-dump=info,abbrev,line` and `addr2line` symbol resolution for `accumulate_squares`):

<!-- runelle-test: libs=stdlib/stage4/str.runelle,stdlib/stage4/io.runelle dwarf=true dwarfFn=accumulate_squares exit=0 stdout="sum_sq=55" -->
```runelle stage4
program

fn accumulate_squares(limit: Int) -> Int {
  let mut acc = 0
  let mut i = 1
  while i <= limit {
    let sq = i * i
    acc = acc + sq
    i = i + 1
  }
  return acc
}

fn main() -> Int {
  let res = accumulate_squares(5)
  geis res == 55
  let s = str_concat("sum_sq=", str_from_i32(res))
  io_println(s)
  str_free(s)
  return 0
}
```

---

## 6. Editor & Agent LSP 3.17 Integration

Launch the production stdio LSP 3.17 server (`tools/lsp/runelle-lsp.js`):

```sh
node tools/lsp/runelle-lsp.js
```

Key capabilities (see `tools/lsp/README.md` and `editors/vscode/README.md`):
- **Dialects:** full support for both Standard and Spell syntax across Mode B and Stage-4 (`system`, `domain`, `art`, `form`, `aspect`, `element`, `rune`, `bind`, `grant`, `access`, `geis`, `generate`, `invoke`, `kernel`, `incantation`, generics `<T, E>`, `?`, and `//@needs`/`//@pure`/`//@fails` pragmas).
- **Auto-indexed Stdlib:** automatically indexes all 9 core `stdlib/*.runelle` modules and all 51 `stdlib/stage4/*.runelle` modules (`autoResolveStdlib: true` by default; open workspace buffers override on-disk stdlib files).
- **Navigation, Effect Verification & Editing:** live `<100ms` incremental + `tools/verify/effect-check.js` capability/fault diagnostics (`PureViolation`, `UndeclaredCapability`, `UndeclaredFault`), delimiter recovery hints (`delimiterHints: true`), hover signatures with inferred capabilities/faults & dialect cross-references, `.`/`:`-triggered completions, document/workspace symbols, Go to Definition, Find References, scope-safe Rename, canonical formatting (`tools/format/index.js`), LSP 3.17 semantic tokens, and quick-fix code actions inserting/updating `//@needs`/`//@fails` pragmas.

---

## 7. Wave 14 Systems Stack, Cross-OS Backends, Native CLI & Flagship Apps

- **Stage-5 Fast Runtime, SSE2 `f64` & 64-Shard MT Heap (`bootstrap/linux/x64/stage4/STAGE5_FAST_MT.md`)**: `bootstrap/linux/x64/stage4/runellec5-opt.runelle` emits inline checked heap accesses and hardware SSE2 `f64` instructions targeting `bootstrap/linux/x64/stage4/runtime-stage4-fast.c` and the portable 64-shard multithreaded heap `bootstrap/linux/x64/stage4/runtime-stage4-mt.c` (benchmarked in `bootstrap/linux/x64/stage4/bench-stage5.js`, cross-OS verified by `tools/ci/stage4-mt-cross-verify.js`).
- **Optimizing Cross-OS Backends (`bootstrap/linux/x64/stage4/STAGE4_OPT_CROSS.md`)**: `bootstrap/linux/x64/stage4/runellec4-win64-opt.runelle` (Windows x64 PE/COFF `.obj`) and `bootstrap/linux/x64/stage4/runellec4-arm64-opt.runelle` (Linux ELF64 & macOS Mach-O AArch64) deliver `45%–58%` `.text` size reductions with full callee-saved register promotion, branch fusion, self-TCO, and magic division (cross-OS verified by `tools/ci/stage4-cross-opt-verify.js`).
- **Stage-4.5 Front-End & Portable Event Loop (`bootstrap/linux/x64/stage4/STAGE4_LANG_POWERUPS.md`)**: `bootstrap/linux/x64/stage4/runellec4-front.runelle` monomorphizes generics (`stdlib/stage4/generics.runelle`), `?` error propagation, and closures into clean Stage-4 Runelle; `stdlib/stage4/event_loop.runelle` + `bootstrap/linux/x64/stage4/runtime-stage4-eventloop.c` implement portable `epoll`/`kqueue`/`WSAPoll` non-blocking TCP I/O and timers (cross-OS verified by `tools/ci/stage4-eventloop-cross-verify.js`).
- **Zero-Node Single-Binary Native `runelle` CLI & Distribution (`docs/DISTRIBUTION.md`)**: `bootstrap/linux/x64/stage4/runelle-cli.runelle` + `bootstrap/linux/x64/stage4/runtime-stage4-cli.c` compile natively via `rc4_3`/`rc4opt_3` into a zero-Node `libc.so.6`-only `runelle` binary (`init`, `fmt`, `doc`, `check`, `build`, `run`, `test`, `pkg`), with reproducible `.tar.gz`/`.zip` release archives generated by `tools/release/package-release.js` and offline-verifiable installers `scripts/install-runelle.sh` and `scripts/install-runelle.ps1`.
- **Pure-Runelle PTX v2 Backend (`bootstrap/linux/x64/stage4/STAGE4_PTX.md`)**: `bootstrap/linux/x64/stage4/runellec-ptx.runelle` compiles general `@gpu` Standard and Spell kernels (FP32/Int32, shared memory, thread barriers, AI/ML kernels) to PTX 8.0+ without `fma`/`.ftz`/approx shortcuts, verified offline by `tests/runellec-ptx.test.js` and `compiler/cuda-kit/verify_ptx_driver.cu` (`gpuVerified: false` without CUDA hardware).
- **Flagship Apps & Architecture Blueprint (`docs/AGENT_SYSTEMS_BLUEPRINT.md`)**: production pure-Runelle apps in `apps/stage4/rmcp_daemon.runelle` (multithreaded MCP/HTTP/WAL daemon), `apps/stage4/rtensor_cli.runelle`, and `apps/stage4/rtensor_spell.runelle` (Standard & Spell tensor/AI CLI apps with full `//@needs`/`//@invokes` capability verification and benchmarks in `apps/stage4/bench-flagship.js`).

---

## 8. Wave 15 Native Speed, Zero-Node Toolchain, Stdlib Batteries, Local LLM & GUI/FFI

- **Stage-5 v2 Optimizer & Portable Cross-OS Fast Stack (`bootstrap/linux/x64/stage4/STAGE5_FAST_MT.md`)**: `bootstrap/linux/x64/stage4/runellec5-opt.runelle` adds interval range analysis, magic division/modulo, preheader bounds-check versioning, unboxed XMM `f64` loop caching, and BB handle CSE — beating `gcc -O2` on `sieve_arith` (`29.028` ms vs `31.977` ms, `0.908x`) and `packet_framer` (`14.685` ms vs `16.016` ms, `0.917x`) and beating `clang -O2` on `sieve_arith` (`29.028` ms vs `30.394` ms, `0.955x`) in 15-trial paired confirmation benchmarks (`bootstrap/linux/x64/stage4/results-stage5-bench.json`). `bootstrap/linux/x64/stage4/runtime-stage4-fast.c` is portable C11 across Linux x64/ARM64, macOS ARM64, and Win64 MSVC, paired with `bootstrap/linux/x64/stage4/runellec5-arm64-opt.runelle` and `bootstrap/linux/x64/stage4/runellec5-win64-opt.runelle` (verified by `tools/ci/stage5-cross-fast-verify.js` including `--emit-bundle`/`--verify-bundle` across all 4 targets).
- **Zero-Node Native LSP & Ed25519 Package Registry (`docs/ZERO_NODE_TOOLCHAIN.md`)**: `bootstrap/linux/x64/stage4/runelle-lsp.runelle` delivers a pure Stage-4 stdio LSP 3.17 server (`libc.so.6` only) with live transitive capability/fault verification and Quick Fixes (opt-in via VS Code setting `runelle.lsp.nativeBinaryPath`). `bootstrap/linux/x64/stage4/runelle-registry.runelle` delivers a non-blocking HTTP/1.1 package registry with a strict RFC 8032 Ed25519 verifier implemented in overflow-free 32×8-bit limbs.
- **Unified Stage-5 Driver & 6 Stdlib Batteries (`bootstrap/linux/x64/stage4/STAGE5_STDLIB_BATTERIES.md`)**: `bootstrap/linux/x64/stage4/runellec5-unified.runelle` resolves `import`/`access` graphs with stdlib auto-discovery, diamond dedup, cycle/caret diagnostics, automatic Stage-4.5 lowering, and multi-backend dispatch (`rc5`, `rc4opt`, `rc4`, `dwarf`, `win64`, `win64-opt`, `arm64`, `arm64-opt`, `ptx`). Adds `stdlib/stage4/{regex,crypto,compress,toml_csv,btree_db,args}.runelle` (bringing `stdlib/stage4/` from 22 to 30 modules).
- **Pure-Runelle Local LLM Engine & Dynamic CUDA Offload (`apps/stage4/RLLM.md`)**: `apps/stage4/rllm.runelle` implements a pure Stage-4 GGUF v3 `Q8_0`/`F32` Llama Transformer engine with exact software IEEE-754 binary32 math, KV-cache, RoPE, GQA, SwiGLU, `--emit-ptx`, and dynamic `dlopen`/`LoadLibraryA` CUDA Driver API offload via `stdlib/stage4/gpu.runelle` and `bootstrap/linux/x64/stage4/runtime-stage4-cuda.c` (15 `r4_cuda_*` externs under `caps: ['media']`, zero `-lcuda` dependency, `gpuVerified: false` on CPU-only hosts).
- **Cross-Platform 2D GUI, PCM Audio & Pure-Runelle C Bindgen (`bootstrap/linux/x64/stage4/STAGE4_GUI_BINDGEN.md`)**: `stdlib/stage4/gui.runelle` and `bootstrap/linux/x64/stage4/runtime-stage4-gui.c` expose 21 generational handle-checked `r4_gui_*`/`r4_audio_*` externs under `caps: ['media']` (optional X11/ALSA, Win32 GDI/winmm, macOS headless/CoreAudio hook, P6 PPM and PCM16 WAV export; verified cross-OS by `tools/ci/stage4-gui-cross-verify.js`). `bootstrap/linux/x64/stage4/runelle-bindgen.runelle` parses C headers natively and emits Standard/Spell Runelle bindings plus safe C11 handle-marshaling shims.

---

## 9. Wave 16 Ecosystem Superpowers (`Aether` / `Elysia` / `Sylphira` / `Folio` / `Arcana` / `Mana`)

- **64-Bit Arithmetic, Strict FP32/FP16/BF16, `mmap`, `fd` & 1 GiB Arenas (`bootstrap/linux/x64/stage4/STAGE4_SYS64.md`)**: `stdlib/stage4/sys64.runelle` and `bootstrap/linux/x64/stage4/runtime-stage4-sys64.c` expose 71 generational handle-checked `r4_*` externs (`NEEDED: [libc.so.6]` only, zero `libm`, cross-OS verified by `tools/ci/stage4-sys64-cross-verify.js`): checked `i64`/`u64`, wrapping `u32`, strict software `f32`/`f16`/`bf16`/FWHT256, `rmsnorm`/`softmax`/quantized dots, read-only `mmap`, 64-bit `pread`/`pwrite` `fd`, and sparse arenas up to `1024 MiB`.
- **Durability, BLAKE3, DST/HLC/Bloom, C-ABI `cdylib` & Zero-Import `wasm32` (`bootstrap/linux/x64/stage4/STAGE4_DURABLE_CDYLIB_WASM.md`)**: `stdlib/stage4/durable.runelle` and `bootstrap/linux/x64/stage4/runtime-stage4-durable.c` expose 8 `r4_*` externs (`env`/`heap`/`fs`/`clock`, cross-OS verified by `tools/ci/stage4-durable-cross-verify.js`) alongside pure-Runelle `stdlib/stage4/blake3.runelle` and `stdlib/stage4/dst.runelle`, pure Stage-4 C-ABI exporter `bootstrap/linux/x64/stage4/runelle-cdylib.runelle` (thread-local `setjmp`/`longjmp` non-fatal trap codes + `extern "C"` `.h`), and zero-import `wasm32` binary compiler `bootstrap/linux/x64/stage4/runellec4-wasm.runelle`.
- **Pure-Runelle SPIR-V 1.0, CUDA Async/Graphs & PTX `aq4`/`fwht256` (`bootstrap/linux/x64/stage4/STAGE4_SPIRV.md`)**: `bootstrap/linux/x64/stage4/runellec-spirv.runelle` emits Vulkan SPIR-V 1.0 compute shaders (`OpCapability Shader` only, 7 library + checked `@gpu` kernels). `bootstrap/linux/x64/stage4/runtime-stage4-cuda.c` and `stdlib/stage4/gpu.runelle` grow from 15 to 25 (and in 1.2 to **31**) `r4_cuda_*` externs (streams, pinned host RAM, CUDA graphs, IPC, D2D async, device pointers). `bootstrap/linux/x64/stage4/runellec-ptx.runelle` and `compiler/cuda-kit/verify_ptx_driver.cu` grow from 12 to 14 PTX 8.0+ kernels (`aq4_matvec_f32`, `fwht256_f32`).
- **UDP Sockets, GUI Window Flags/BGRA & Media/Graphics/DSP/IPC Stdlib (`bootstrap/linux/x64/stage4/STAGE4_MEDIA_GRAPHICS_DSP.md`)**: `stdlib/stage4/event_loop.runelle` adds 5 non-blocking IPv4 UDP primitives (`epoll`/`kqueue`/`WSAPoll`) and `stdlib/stage4/gui.runelle` adds borderless/transparent/always-on-top flags plus straight/premultiplied BGRA readback. Adds 5 pure-Runelle modules: `stdlib/stage4/{png,canvas2d,math3d,audio_dsp,ipc}.runelle` (PNG codec, 2D AA/textured rasterizer, Q16.16 3D math + SpringBone, FFT/RMS/lip-sync/resampler, IPC framing & OSC/VMC).
- **Process-Tree Sandbox, Sys Telemetry, URL Policy & UTF-8 (`bootstrap/linux/x64/stage4/STAGE4_SANDBOX_URL_SYS.md`)**: `stdlib/stage4/sandbox.runelle` and `bootstrap/linux/x64/stage4/runtime-stage4-sandbox.c` expose 10 `r4_sb_*`/`r4_sys_*` externs (timeout/memory/output limits, NUL-delimited argv/env, OS/hardware telemetry, cross-OS verified by `tools/ci/stage4-sandbox-cross-verify.js`). Adds pure-Runelle `stdlib/stage4/url_policy.runelle` (URL parser, SSRF/origin/constant-time bearer policy) and `stdlib/stage4/utf8.runelle` (UTF-8 codec, ASCII case folding, boundary-safe truncation & wrapping).
- **Bringing `stdlib/stage4/` from 30 to 42 modules (51 total with 9 core `stdlib/*.runelle` modules).**

---

## 10. Runelle 1.2 Synergy, Scalar Hardware Codegen & Ecosystem Modules

- **8 New Stage-4 Stdlib Modules (`42 -> 50`, total `51 -> 59`):** `stdlib/stage4/json_raw.runelle`, `stdlib/stage4/shm_ring.runelle`, `stdlib/stage4/proc_ipc.runelle`, `stdlib/stage4/scalar64.runelle` (50 exports incl. full 64-bit `f64_from_u64`/`f64_to_u64`/`f32_from_u64`/`f32_to_u64`), `stdlib/stage4/http_server.runelle`, `stdlib/stage4/thread_pool.runelle`, `stdlib/stage4/image_codec.runelle`, and `stdlib/stage4/font_ttf.runelle`.
- **CUDA IPC & D2D Offload (`25 -> 31` `r4_cuda_*` externs):** `stdlib/stage4/gpu.runelle` wraps `r4_cuda_ipc_export`, `r4_cuda_ipc_import`, `r4_cuda_ipc_close`, `r4_cuda_d2d_async`, `r4_cuda_dev_ptr_lo`, and `r4_cuda_dev_ptr_hi` (36 exported `gpu_*` functions total).
- **1.2 Toolchain & Spell Parity (`docs/CHANGELOG_1.2.md`, `docs/MIGRATION_1.2.md`, `docs/SPELL_THAUMATURGY.md`):** `rc5opt` SSE2/NEON `f32`/`u32` codegen with XMM `f32` register residency, 4-stage Fate-inspired Spell dialect lowering in `runellec4-front.runelle` (now shipped as the 17th Linux x64 release binary), `runelle-pkg build`/`test --workspace`, ecosystem ASan/UBSan suite (`tools/bench/ecosystem-bench.mjs`), and RTX 5080 qualification kit (`tools/gpu/rtx5080-ecosystem-qualify.sh`).
- **1.3 Scale-Up & Fast 64-Bit Integer Slots (`50 -> 51` Stage-4, total `59 -> 60`):** `stdlib/stage4/i64_fast.runelle` exposes 21 dst-reusing checked `i64f_*` / wrapping `u64f_*` helpers backed by `runtime-stage4-fast.c` (kept separate from `scalar64.runelle` / `runtime-stage4-scalar.c` to avoid duplicate `r4_f64_*` symbols) and lowered directly to native 64-bit GPR instructions with loop hoisting by `rc5opt`/`rc5win64`/`rc5arm64`. Stage-4/5 compilers grow to dynamic `r4_alloc` byte buffers (`SRC` 32 MiB, `TEXT` 48 MiB, `RODATA`/`POOL`/`STRTAB` 8 MiB), 4×–16× re-packed tables in the same `64 MiB` cell buffer, and `32`-param ABI; `runellec4-wasm` scales to `65,536` `O(1)` handles, `256 MiB` linear memory, and `32` params; `runellec4-front` scales to `64` import depth and `2,048` generic instantiations.

