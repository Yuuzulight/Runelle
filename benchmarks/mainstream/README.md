# Runelle Mainstream Benchmark Harness

Offline, reproducible, semantically matched benchmark harness comparing Runelle
against mainstream local toolchains on native Apple Silicon macOS (`arm64`).

Every workload freezes exact inputs, expected stdout/exit codes, and fail-closed
error semantics before any timing runs. Arms that a pinned Runelle commit does
not support (or that lack a batch loop driver) are recorded explicitly as
`unsupported` rather than substituted with weaker semantics.

## Workloads & Support Matrix

| Workload | Task Type | Supported Arms | Unsupported Arms (Recorded Explicitly) | Exact Correctness & Failure Gates |
| --- | --- | --- | --- | --- |
| **W1 · `w1-greet`** | Host-job workflow baseline (`read` + `return`) | `runelle-node`, `node`, `python3` | `runelle-arm64-clang`, `runelle-wasm`, `c-clang-o2`, `rust-release` (host-job workflow compares JS/Python host runtimes) | Exact stdout `Hello, Runelle!`, exit `0`, deterministic loop replay; fail-closed with exit `1`, empty stdout, and exact stderr token on `Denied`, `Missing`, and `Limit` (`> 64B`). |
| **W2 · `w2-intersect`** | Multi-capability host-job filtering workflow (`snapshot` + `read` + `compare` + `drop` + `cue`) | `runelle-node`, `node`, `python3` | `runelle-arm64-clang`, `runelle-wasm`, `c-clang-o2`, `rust-release` (host-job workflow compares JS/Python host runtimes) | All 15 frozen cases verified in both `forward` and `reversed` order with byte-identical stdout across arms; mid-flight authorization revocation (`Denied`), logical clock expiry (`Deadline`), `Missing`, byte/token `Limit`, and zero residual live-byte charges (`charged == 0`). |
| **W3 · `w3-digits-stats`** | Bounded raw-byte scan (`<= 256` bytes, aligned with `examples/statistics/digits.runelle` and `examples/statistics/sample.txt`) | `runelle-node`, `node`, `python3`, `c-clang-o2`, `rust-release` | `runelle-arm64-clang`, `runelle-wasm` (pinned scalar compiler refuses modules and byte input: `UnsupportedModules` / `UnsupportedBytes`) | Exact `bytes=<n> digits=<d> digitSum=<s>` on empty, `sample.txt`, ASCII boundaries, multibyte UTF-8, raw non-UTF-8 binary, and `256`-byte boundary inputs (all arms format and consume the output string on every repeat iteration); `257`-byte input rejected with exit `1`, empty stdout, and `InputLimit` on stderr. |
| **W4 · `w4-checked-int`** | Checked signed 32-bit integer arithmetic loop (350 steps + `INT32_MIN` / `INT32_MAX` boundaries) | `runelle-node`, `runelle-arm64-clang`, `runelle-wasm`, `node`, `python3`, `c-clang-o2`, `rust-release` | None on `cold_exec`; on `batch_end_to_end`, `runelle-arm64-clang` and `runelle-wasm` are labeled `unsupported` due to `missing loop driver` (single-shot `cli.js build` / `wasmtime --invoke` CLI) | Exact output `8184`, `INT32_MIN` (`-2147483648`), and `INT32_MAX` (`2147483647`); fail-closed on add/sub/mul/div-min `Overflow` and `Division` by zero with zero silent wraparound. |

## Targets Under Test

Each Runelle target is reported as a separate arm and never merged into a single claim:

- `runelle-node`: Standalone Runelle JS runtime (`runelle/index.js` for host jobs; `runelle/pure.js` for pure programs) running on Node.js.
- `runelle-arm64-clang`: Native `arm64` Mach-O executable built via `node cli.js build` (`tools/macos/app.js` -> `compiler/pure.js` -> `rustc --edition=2021 --target aarch64-apple-darwin` linked via Apple `clang` / Xcode CLT). Verified with `/usr/bin/lipo -archs` == `arm64`.
- `runelle-wasm`: WebAssembly module compiled via `compiler/pure.js` + `rustc --target=wasm32-unknown-unknown --crate-type=cdylib` and executed directly with `wasmtime run --invoke execute`. Fault cases return Runelle's pinned `i64` fault sentinels (`2147483648` = `Overflow`, `2147483649` = `Division`).
- `node`: Semantically matched plain Node.js baseline.
- `python3`: Semantically matched Python 3 baseline.
- `c-clang-o2`: Semantically matched C11 baseline compiled with `clang -O2 -Wall -Wextra -Werror -std=c11`.
- `rust-release`: Semantically matched offline Cargo crate (`cargo build --release --offline`, zero external crates).

## Methodology & Fairness Rules

1. **Host & platform validation:** The harness inspects actual `process.platform`, `process.arch`, `uname -m`, and the Mac model dynamically (`system_profiler SPHardwareDataType` with `sysctl -n hw.model` fallback) and refuses non-darwin or non-native-`arm64` (e.g., `x86_64` or Rosetta) hosts instead of hardcoding a platform label.
2. **Strictly offline:** All builds and executions run without network access (`cargo build --release --offline`, zero npm dependencies). Temporary build directories are isolated in the OS temp directory so no build caches leak between `cold_build` trials.
3. **Quiet serial window:** Run timed benchmarks strictly serially while plugged into AC power with no parallel builds or heavy background jobs. Use `--require-ac --check-idle` to enforce AC power and 1-minute load-average checks before timing starts.
4. **Interleaved ordering:** Every trial alternates execution order across arms (`forward` on even trials, `reversed` on odd trials) to neutralize cache warmth and thermal drift.
5. **Measurement modes & scope attribution:**
   - `cold_build` (`measurement_scope: process_end_to_end`): `3` clean builds per compiled target in fresh directories (`--cold-builds 3`).
   - `cold_exec` (`measurement_scope: process_end_to_end`): Single-invocation fresh child process per arm (`--warmup 5 --trials 25`). Includes child process spawn, `/usr/bin/time -l` wrapper, and launcher/VM startup.
   - `batch_end_to_end` (`measurement_scope: process_end_to_end`): Fresh child process executing `N` repeats (`N = 200` for W1/W3/W4, `10 x 30 = 300` cases for W2). Wall time explicitly measures **process startup + `N` repeats** end to end and is never mislabeled as startup-free in-process steady-state throughput.
6. **Strict verification gates:** Every passing check requires `signal === null`, exact exit code `0`, and exact non-empty stdout ending with `\n`. Every expected failure check requires `signal === null`, exact exit code `1`, strictly empty stdout (`""`), and the exact non-empty fault token line on stderr.
7. **Timing & Peak RSS:**
   - Wall-clock time (`wall_ms`) is measured with `process.hrtime.bigint()`.
   - Peak RSS (`peak_rss_bytes` -> MiB via `/ 1048576`) is parsed from macOS BSD `/usr/bin/time -l` (`maximum resident set size`, which macOS reports in **bytes**, unlike GNU `time` on Linux). RSS figures explicitly note VM/launcher overhead for `node`, `python3`, `wasmtime`, `runelle-node`, and `runelle-wasm`.
   - Summaries report **median**, **p95**, **IQR** (`p75 - p25`), **min**, and **max** wall-clock time alongside median/max peak RSS, end-to-end rate, and pass/fail/unsupported counts.
8. **Honest reporting:** Every summary table prints wins, ties, losses, and `unsupported` arms side by side, scoped strictly to the dynamically detected host platform, pinned commit SHA, exact tool versions, and frozen inputs.

## Commands

Ensure local toolchains (`node`, `python3`, `clang`, `rustc`, `cargo`, `wasmtime`) are on `PATH` (the runner also checks `$HOME/.cargo/bin` and `$HOME/.local/share/runelle-tools` automatically).

### 1. Correctness & Failure-Mode Verification (No Timed Loops)

```sh
node benchmarks/mainstream/run.js --verify-only
```

### 2. Full Quiet Serial Timed Run

Run only in a quiet serial window on AC power:

```sh
node benchmarks/mainstream/run.js \
  --trials 25 \
  --warmup 5 \
  --cold-builds 3 \
  --require-ac \
  --check-idle \
  --out-dir benchmarks/mainstream/results
```

### 3. Filtered Run (Single Workload or Arm Subset)

```sh
node benchmarks/mainstream/run.js --verify-only --workload w3-digits-stats,w4-checked-int
node benchmarks/mainstream/run.js --trials 15 --warmup 3 --workload w4-checked-int --arm runelle-node,runelle-arm64-clang,runelle-wasm,c-clang-o2,rust-release
```

## Output Artifacts (Timed Runs)

Timed runs emit three files into `--out-dir` (git-ignored under `benchmarks/mainstream/results/` by default):

- `results-arm64.jsonl`: One JSON object per trial recording `platform`, `commit_sha`, `run_timestamp_utc`, `tool_versions`, `power_state`, `load_avg`, `workload_id`, `arm`, `mode` (`cold_build` | `cold_exec` | `batch_end_to_end`), `measurement_scope` (`process_end_to_end`), `time_wrapper`, `trial_index`, `order_pass`, `wall_ms`, `peak_rss_bytes`, `exit_code`, `signal`, `output_sha256`, and `status`.
- `summary-arm64.md`: Human-readable report with environment manifest and per-workload summary tables.
- `summary-arm64.csv`: Machine-readable aggregated summary CSV.
