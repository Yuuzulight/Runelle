# Runelle Stage-4 First-Party Native CLI Apps (`rgrep`, `rjq`, `rkv`) & 15-Trial Paired Benchmarks

Three standalone first-party Linux x86-64 CLI utilities written **100% in pure Stage-4 Runelle** and compiled natively by the self-hosted optimizing Stage-4 compiler **`rc4opt_3`** (`bootstrap/linux/x64/stage4/runellec4-opt.runelle`) under a poisoned `node`/`rustc`/`as` `PATH` — with **zero JavaScript, zero Rust, zero LLVM, and zero GNU `as`** in compilation or ELF64 `.o` codegen.

Every compiled binary links exclusively against **`libc.so.6`** (`NEEDED: [libc.so.6]` only) with non-executable stack (**`GNU_STACK RW`**) and preserves Stage-4's deterministic safety guarantees (checked `Int32` arithmetic traps -> exit `3`; generation-checked managed-heap bounds/UAF/double-free traps -> exit `2`).

## Pure-Add Deliverables (`apps/stage4/`)

| File | Role | Stdlib Dependencies (`stdlib/stage4/`) | `rc4opt_3` Standalone ELF64 Size | `.text` vs `rc4_3` |
| --- | --- | --- | ---: | ---: |
| `rgrep.runelle` | Fast fixed-string line search CLI (`-c`, `-n`, `-i`, `--`, multi-file) | `mem`, `str`, `buf`, `io` | **`36,288 B`** (35.4 KiB) | `26,211 -> 10,632 B` (**-59.44%**) |
| `rjq.runelle` | JSON query & canonical formatter CLI (`.`, `.a.b.c`, `.[0]`, `.items[2].name`, `--keys`, `--len`) | `mem`, `vec`, `str`, `hashmap`, `buf`, `io`, `json_dom` | **`56,768 B`** (55.4 KiB) | `66,162 -> 25,971 B` (**-60.75%**) |
| `rkv.runelle` | Embedded crash-safe FIPS 180-4 SHA-256 append-log KV database CLI | `mem`, `vec`, `str`, `hashmap`, `buf`, `hash`, `io` | **`56,768 B`** (55.4 KiB) | `62,091 -> 24,441 B` (**-60.64%**) |
| `bench-apps.js` | Automated 15-trial rotated interleaved paired benchmark runner | — | — | — |
| `results-apps-bench.json` | Machine-readable 15-trial benchmark dataset (samples, medians, p95, cold start, RSS, binary size) | — | — | — |
| `stage4-apps.test.js` | End-to-end verification suite (poisoned build, ELF hygiene, `grep`/`jq` parity, 1-byte WAL corruption, SHA256SUMS) | — | — | — |

---

## 1. Application Architecture & Usage

### `rgrep` — Fast Native Fixed-String Line Search (`apps/stage4/rgrep.runelle`)

- **CLI**: `rgrep [-c] [-n] [-i] [--] <pattern> <file...>`
  - `-c`: count matching lines per file (overrides `-n`, matches GNU `grep -F -c`).
  - `-n`: prefix each matching line with 1-based line number (`N:`).
  - `-i`: ASCII case-insensitive matching.
  - Multi-file support: prefixes output lines and `-c` counts with `<file>:` when more than one file is provided.
  - Exit codes: `0` on match, `1` on no match, `2` on usage error, unknown flag, or missing/unreadable file.
- **Hot-loop design (zero heap allocations per line)**:
  - Loads files into safe managed handles via `io_file_read` (`r4_file_read`).
  - Uses **Boyer-Moore-Horspool (BMH)** with a 32-bit register-resident bloom filter (`pat_mask`) for multi-byte patterns (`pn >= 2`), skipping non-matching spans without allocating per line and without scanning lines that do not match.
  - Uses 4-byte word-aligned `r4_get32` scanning for single-byte patterns (`pn == 1`), forward/backward newline detection (`find_nl` / `find_line_start`), and `-n` newline counting.
  - Buffers output in a 64 KiB `buf` (`buf_push_slice`) flushed in chunks.

### `rjq` — Native JSON Query & Canonical Formatter (`apps/stage4/rjq.runelle`)

- **CLI**:
  - `rjq <query> <file>`
  - `rjq --keys [query] <file>` (or `rjq <query> --keys <file>`)
  - `rjq --len [query] <file>` (or `rjq <query> --len <file>`)
- **Supported queries**: `.` (canonical JSON with lexicographically sorted object keys), `.key`, `.a.b.c`, `.[0]`, `.[-1]`, `.[0][1]`, `.items[2].name`, `.["quoted.key"]`, `."quoted.key"`.
- **Flags**:
  - `--keys`: emits canonical sorted JSON array of object keys (or `[0,1,...,n-1]` for arrays) using an iterative `O(N log N)` / `O(1)`-stack heapsort.
  - `--len`: emits element count for arrays, key count for objects, byte length for strings, or `0` for `null`.
- **Exit codes**: `0` with exact compact canonical JSON output; `2` with stderr diagnostic on malformed JSON, missing file, invalid query syntax, missing key, out-of-bounds index, or type mismatch.

### `rkv` — Embedded Crash-Safe SHA-256 Append-Log KV Database (`apps/stage4/rkv.runelle`)

- **CLI**:
  - `rkv put <dbfile> <key> <val>`: verifies existing WAL and appends a new SHA-256-framed `PUT` record.
  - `rkv get <dbfile> <key>`: verifies and replays WAL; prints `<val>\n` (exit `0`) or exits `1` if absent/deleted.
  - `rkv del <dbfile> <key>`: verifies existing WAL and appends a SHA-256-framed `DEL` tombstone record.
  - `rkv list <dbfile>`: verifies and replays WAL; prints active keys in deterministic lexicographical order.
  - `rkv compact <dbfile>`: verifies and replays WAL; rewrites a deterministic minimal live snapshot WAL with fresh SHA-256 frames (strictly eliminating overwritten values and tombstones).
  - `rkv verify <dbfile>`: validates every frame's magic, length invariants, op code, and 32-byte FIPS 180-4 SHA-256 digest (`OK records=<R> keys=<K>`); **exits `2` on ANY 1-byte corruption, truncation, or trailing garbage**.
  - `rkv batch <dbfile> <ops_file>`: executes thousands of `PUT`/`GET`/`DEL` lines in a single process, persisting all mutations as SHA-256-framed WAL records and emitting a deterministic summary including `get_sha256`.
- **Binary WAL Frame Specification (`RKV1`)**:
  ```text
  [0..3]         magic      "RKV1" (0x52 0x4b 0x56 0x31)
  [4..7]         rec_len    uint32 LE (= 9 + key_len + val_len)
  [8]            op         1 = PUT, 2 = DEL
  [9..12]        key_len    uint32 LE (0..16777216)
  [13..16]       val_len    uint32 LE (0..16777216; must be 0 when op == DEL)
  [17..17+K-1]   key_bytes  raw key bytes
  [17+K..+V-1]   val_bytes  raw value bytes
  [17+K+V..+31]  sha256     raw 32-byte FIPS 180-4 SHA-256 digest over bytes [0..17+K+V)
  ```
  Every byte of every frame (header, lengths, op, key, value, and trailing digest) is cryptographically protected via pure-Runelle `stdlib/stage4/hash.runelle` (`sha256_bytes`) and validated overflow-safely on every read, write, compact, and verify.

---

## 2. 15-Trial Paired Benchmark Methodology

- **Host environment**: Linux x86-64, 4× Intel(R) Xeon(R) CPU @ 2.30GHz, `grep (GNU grep) 3.11`, `jq-1.7`, `gcc 13.3.0`, `node v22.23.5`.
- **Compiler provenance**: `rc4opt_3` self-hosted fixed point (`rc4opt_3.o` SHA-256 `a2b1f91ddfb8f6196b4d49eb898d156e3063955064750b8a1a75e3d73b4203b4`) built and used under poisoned `node`/`rustc`/`as` shims.
- **Runtime-loaded corpora**: All inputs (5.29 MiB server log, 171.4 KiB JSON cluster inventory, 1,000-op KV batch file) are generated deterministically on disk and loaded at runtime by every engine.
- **Fair host baselines**:
  - Host `grep`: `/usr/bin/grep -F -c` (GNU grep 3.11).
  - Host `jq`: `/usr/bin/jq -c` (jq-1.7; corpus keys are pre-sorted so `jq -c` and `rjq` match bit-for-bit without `-S`).
  - Host `node`: idiomatic fast Node.js v22 scripts (`Buffer.indexOf` for `rgrep`, native `JSON.parse`/`JSON.stringify` for `rjq`, and native OpenSSL `node:crypto` `createHash('sha256')` with the identical `RKV1` binary WAL format for `rkv`).
- **Schedule & timing**: 3 cold-start trials (freshly copied binaries/scripts), 2 untimed warmup rounds, 7 rotated interleaved quick trials, and **15 rotated interleaved confirmation trials** (`(t + k) % E`), plus 15 dedicated minimal cold-startup trials. Every execution is timed with a minimal C11 `CLOCK_MONOTONIC` + `wait4` (`ru_maxrss`) harness wrapping `/usr/bin/setpriv --no-new-privs /usr/bin/prlimit --cpu=10` (20s timeout), preventing Node heap RSS contamination.
- **100% Bit-Exact Parity**: Asserted on **every single trial across all phases** (`108/108` for `rgrep`, `108/108` for `rjq`, `81/81` for `rkv` including exact binary WAL SHA-256 `6727601f18c3...` matching OpenSSL `node:crypto`).

---

## 3. 15-Trial Paired Benchmark Results (`apps/stage4/results-apps-bench.json`)

### Minimal Cold Startup & Footprint (15 Rotated Trials)

*Note: All timings include the shared ~5.5 ms fixed overhead of spawning `/usr/bin/setpriv --no-new-privs /usr/bin/prlimit --cpu=10` around every child process.*

| Tool / Engine | Startup Median (ms) | Startup p95 (ms) | Peak RSS (KiB) | Executable Binary Size | Dynamic `NEEDED` Deps |
| --- | ---: | ---: | ---: | ---: | --- |
| **`rgrep` (`rc4opt_3`)** | **`6.524`** | `7.191` | **`644`** | **`36,288 B`** (35.4 KiB) | `libc.so.6` only |
| **`rjq` (`rc4opt_3`)** | **`6.657`** | `7.224` | **`644`** | **`56,768 B`** (55.4 KiB) | `libc.so.6` only |
| **`rkv` (`rc4opt_3`)** | **`6.533`** | `8.180` | **`644`** | **`56,768 B`** (55.4 KiB) | `libc.so.6` only |
| `/usr/bin/grep -F -c` | `7.099` | `11.468` | `896` | `186,824 B` (182.4 KiB) | `libpcre2-8.so.0`, `libc.so.6` |
| `/usr/bin/jq -c` | `9.298` | `14.787` | `1,792` | `30,872 B` (+`libjq` 326 KiB + `libonig` 614 KiB) | `libjq.so.1`, `libc.so.6` |
| `node` (`rgrep` script) | `66.578` | `74.328` | `24,308` | `124,909,296 B` (119.1 MiB) | V8/Node runtime |
| `node` (`rjq` script) | `70.798` | `79.696` | `24,436` | `124,909,296 B` (119.1 MiB) | V8/Node runtime |
| `node` (`rkv` verify) | `73.559` | `83.685` | `25,332` | `124,909,296 B` (119.1 MiB) | V8/Node runtime |

### Workload 1: `rgrep` Multi-MB Log Search (`5.29 MiB` / `54,000` lines, pattern `ERROR_AUTH_TIMEOUT`)

*Output: `584` (`108/108` bit-exact parity across all phases). `.text`: `26,211 B -> 10,632 B` (**-59.44%**).*

| Engine | Warm Median (ms) | Warm p95 (ms) | Cold Median (ms) | Peak RSS (KiB) | Binary Size | Paired Ratio vs `rgrep (rc4opt_3)` |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `rgrep` (`rc4_3`) | `23.329` | `25.706` | `24.079` | `11,520` | `52,672 B` | `1.048×` slower (paired median) |
| **`rgrep` (`rc4opt_3`)** | **`22.323`** | **`29.452`** | **`22.808`** | **`11,392`** | **`36,288 B`** | **`1.000×` (reference)** |
| `/usr/bin/grep -F -c` | `9.754` | `12.795` | `9.716` | `896` | `186,824 B` | `rgrep` is `2.190×` of `grep -F` |
| `node` (`Buffer.indexOf`) | `73.337` | `94.878` | `74.583` | `29,812` | `124.9 MiB` | **`rgrep` is `3.220×` faster** (`2.62×` lower RSS) |

### Workload 2: `rjq` Structured JSON Query (`171.4 KiB` / `1,200` objects, query `.items[777]`)

*Output: `{"active":true,"id":777,"metrics":{"cpu":12,"mem_mb":3863,"p99_us":1841},"name":"service-node-0777","region":"ap-sg","tags":["tier-2","zone-0"]}` (`108/108` bit-exact parity). `.text`: `66,162 B -> 25,971 B` (**-60.75%**).*

| Engine | Warm Median (ms) | Warm p95 (ms) | Cold Median (ms) | Peak RSS (KiB) | Binary Size | Paired Ratio vs `rjq (rc4opt_3)` |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `rjq` (`rc4_3`) | `42.699` | `47.693` | `52.228` | `4,608` | `97,728 B` | `1.172×` slower (paired median) |
| **`rjq` (`rc4opt_3`)** | **`35.661`** | **`41.751`** | **`41.776`** | **`4,608`** | **`56,768 B`** | **`1.000×` (reference)** |
| `/usr/bin/jq -c` | `16.368` | `20.170` | `16.691` | `3,200` | `30.9 KiB` (+`940 KiB` libs) | `rjq` is `2.202×` of `jq -c` |
| `node` (`JSON.parse`) | `67.346` | `73.302` | `76.667` | `24,924` | `124.9 MiB` | **`rjq` is `1.878×` faster** (`5.41×` lower RSS) |

### Workload 3: `rkv` 1,000-Op SHA-256 WAL Batch + Cross-Process Reload & Verify

*Workload: 1,000 ops (`624 PUT`, `236 GET` with `140` hits, `140 DEL`), producing `764` SHA-256-framed WAL records (`61,609 B`, bit-identical WAL SHA-256 `6727601f18c3...` across all 3 engines, `184` live keys; `81/81` parity). `.text`: `62,091 B -> 24,441 B` (**-60.64%**).*

| Engine | Total Warm Median (ms) | `batch` Median (ms) | `verify` Median (ms) | Warm p95 (ms) | Cold Median (ms) | Peak RSS (KiB) | Binary Size | Paired Ratio vs `rkv (rc4opt_3)` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `rkv` (`rc4_3`) | `52.435` | `27.068` | `25.368` | `56.143` | `53.014` | `768` | `93,632 B` | `1.627×` slower (min `1.479×`, 0 regressions) |
| **`rkv` (`rc4opt_3`)** | **`32.536`** | **`16.432`** | **`15.846`** | **`33.938`** | **`34.306`** | **`768`** | **`56,768 B`** | **`1.000×` (reference)** |
| `node` (`node:crypto` OpenSSL) | `175.520` | `90.144` | `83.419` | `191.535` | `179.545` | `31,988` | `124.9 MiB` | **`rkv` is `5.356×` faster** (`41.7×` lower RSS) |

---

## 4. Honest Architectural Analysis

- **Where Stage-4 `rc4opt_3` apps win decisively**:
  - **Cold startup & deployment footprint**: All three binaries are `35–55 KiB` standalone Linux ELF64 executables depending solely on `libc.so.6`, starting in `6.5–6.7 ms` (including sandbox wrapper overhead) at `644 KiB` RSS — **10–11× faster cold start** and **38–42× lower RSS** than `node`, and slightly faster/leaner on minimal invocations than both `/usr/bin/grep` (`7.10 ms`, `896 KiB`) and `/usr/bin/jq` (`9.30 ms`, `1,792 KiB`).
  - **End-to-end CLI throughput vs `node`**: On realistic single-command CLI workloads, `rgrep` (`3.22×`), `rjq` (`1.88×`), and `rkv` (`5.36×`) all comfortably outperform idiomatic Node.js scripts (even though the Node baselines use native C++ `Buffer.indexOf`, V8 `JSON.parse`, and OpenSSL `node:crypto` SHA-256).
  - **Optimizer impact (`rc4opt_3` vs `rc4_3`)**: `rc4opt_3` cuts `.text` code size by **`59.4%–60.8%`** across all three real-world apps and delivers a **`1.63×` paired speedup** on compute-heavy pure-Runelle SHA-256 WAL framing/verification (`rkv`) with zero regressions across all 15 trials.
- **Honest gaps vs hand-tuned C host tools & native crypto**:
  - **`rgrep` vs `/usr/bin/grep -F` (`2.19×` slower, `11.4 MiB` vs `0.9 MiB` RSS on 5.29 MiB file)**: GNU `grep` streams fixed-size chunks (~96 KiB) and scans with vectorized SSE2/AVX2 `memchr`. Because Stage-4's unmodified `runtime-stage4.c` provides whole-file `r4_file_read` rather than streaming buffered reads, `rgrep` loads the full 5.29 MiB file into the managed heap (`~2×` file size transient peak during `r4_file_read` copy -> `11.4 MiB` RSS), and each BMH byte probe crosses the `r4_get8` C ABI boundary with generation-checked handle validation. That also explains why `rgrep` sees a modest `1.05×` wall-time gain from `rc4opt_3` over `rc4_3` (most wall time is inside C runtime I/O + `r4_get8` FFI rather than Runelle loop ALU).
  - **`rjq` vs `/usr/bin/jq -c` (`2.20×` slower on 171 KiB JSON)**: Unmodified `stdlib/stage4/json_dom.runelle` allocates a full generation-checked managed-heap DOM (~30k live handles via `r4_alloc`/`r4_get8`/`r4_set32` FFI calls) before querying `.items[777]`, whereas `jq` uses an in-process C tagged-union `jv` allocator.
  - **`rkv` vs OpenSSL on multi-MB single-process batches**: `rkv` computes FIPS 180-4 SHA-256 in 100% pure scalar Stage-4 Runelle (`stdlib/stage4/hash.runelle`), executing `1,528` SHA-256 frame hashes across `batch` + `verify` in `32.5 ms` total (`~19 µs` per frame hash including WAL I/O). On CLI batches up to several thousand ops, `rkv` beats `node` by `5.36×` because Node pays `~70 ms` of V8 startup per CLI invocation; on huge single-process multi-megabyte streams where V8 startup amortizes out, OpenSSL's hardware-accelerated `SHA-NI`/`AVX2` crypto would overtake scalar pure-Runelle SHA-256.

---

## 5. Build & Verification Commands

```sh
# 1. Run full end-to-end verification suite (poisoned rc4opt_3 build, ELF hygiene,
#    GNU grep & jq parity, exhaustive 1-byte WAL corruption, bench JSON & 73/73 SHA256SUMS):
node --test apps/stage4/stage4-apps.test.js

# 2. Re-run the full 15-trial rotated interleaved paired benchmark suite:
node apps/stage4/bench-apps.js

# 3. Quick 5-trial sanity run to a temporary path:
node apps/stage4/bench-apps.js --quick --out /tmp/stage4-apps-quick.json

# 4. Build any app directly with stage4-build.sh once rc4opt_3 & runtime-stage4.o are built:
PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/stage4/stage4-build.sh build \
  --rc4 /path/to/rc4opt_3 --runtime-obj /path/to/runtime-stage4.o \
  --lib stdlib/stage4/mem.runelle --lib stdlib/stage4/str.runelle \
  --lib stdlib/stage4/buf.runelle --lib stdlib/stage4/io.runelle \
  apps/stage4/rgrep.runelle -o ./rgrep
```
