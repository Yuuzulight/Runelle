# Runelle Mainstream Benchmark Summary — Apple Silicon macOS (MacBook Pro, arm64)

- **Platform:** Apple Silicon macOS (MacBook Pro, arm64)
- **Commit SHA:** `45fb8ee9d107e9c1d1117379488283f4814687f8`
- **Timestamp (UTC):** 2026-12-28T17:20:17.698Z
- **OS / Arch:** macOS 27.2.1 (26B131) (`arm64`, node `arm64`)
- **CPU / RAM:** Apple M5 / 24 GiB
- **Power State:** AC Power
- **Load Average (1m / 5m / 15m):** 3.52 / 3.28 / 3.23
- **Tool Versions:**
  - `node`: `v26.15.0`
  - `python3`: `Python 3.9.6`
  - `clang`: `Apple clang version 21.0.0 (clang-2100.4.1.1)`
  - `rustc`: `rustc 1.101.0 (4fe83d837 2026-12-22)`
  - `cargo`: `cargo 1.101.0 (6b5fa4792 2026-12-16)`
  - `wasmtime`: `wasmtime 52.0.1 (f2806c6e8 2026-12-22)`

> **Measurement notes:**
> - All numbers apply strictly to **Apple Silicon macOS (MacBook Pro, arm64)** on the pinned commit and inputs above.
> - `cold_exec` (single invocation) and `batch_end_to_end` (fresh child process executing N repeats) both have `measurement_scope = process_end_to_end`: wall-clock times include child process spawn, `/usr/bin/time -l` wrapper, and launcher/VM startup plus batch work. They are not startup-free in-process steady-state measurements.
> - Peak RSS (MiB) is parsed from macOS `/usr/bin/time -l` (`maximum resident set size` in bytes / `1048576`) and includes launcher/VM overhead for interpreted or Wasm-runtime arms (`node`, `python3`, `wasmtime`, `runelle-node`, `runelle-wasm`).
> - Trials run in interleaved forward/reversed arm order. Wins, ties, losses, and `unsupported` arms are reported side by side.

## w3-digits-stats

| Mode | Scope | Arm | Status | OK / Fail | Median (ms) | p95 (ms) | IQR (ms) | Min (ms) | Max (ms) | Median RSS (MiB) | End-to-End Rate | Notes |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| cold_build | process_end_to_end | `c-clang-o2` | ok | 3/0 | 49.580 | 70.071 | 12.051 | 48.245 | 72.348 | 41.91 | n/a | clang -O2 -std=c11 |
| cold_build | process_end_to_end | `rust-release` | ok | 3/0 | 180.257 | 180.601 | 1.295 | 178.050 | 180.640 | 104.17 | n/a | cargo build --release --offline |
| cold_exec | process_end_to_end | `runelle-arm64-clang` | unsupported | 0/0 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | Pinned scalar compiler refuses modules/bytes (UnsupportedModules/UnsupportedBytes) |
| cold_exec | process_end_to_end | `runelle-wasm` | unsupported | 0/0 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | Pinned scalar compiler refuses modules/bytes (UnsupportedModules/UnsupportedBytes) |
| cold_exec | process_end_to_end | `runelle-node` | ok | 15/0 | 25.381 | 27.498 | 1.345 | 24.511 | 28.679 | 56.86 | 10086.2 B/s | single process (includes Node VM + Runelle pure interpreter) |
| cold_exec | process_end_to_end | `node` | ok | 15/0 | 22.152 | 24.123 | 0.915 | 20.976 | 24.469 | 52.22 | 11556.4 B/s | single process (includes Node VM) |
| cold_exec | process_end_to_end | `python3` | ok | 15/0 | 15.192 | 15.543 | 0.709 | 14.318 | 15.631 | 8.66 | 16851.0 B/s | single process (includes Python 3 VM) |
| cold_exec | process_end_to_end | `c-clang-o2` | ok | 15/0 | 2.600 | 2.818 | 0.349 | 2.212 | 2.894 | 1.69 | 98446.4 B/s | single process (native arm64 Mach-O, clang -O2) |
| cold_exec | process_end_to_end | `rust-release` | ok | 15/0 | 2.598 | 2.987 | 0.205 | 2.445 | 3.029 | 1.84 | 98533.5 B/s | single process (native arm64 Mach-O, cargo --release) |
| batch_end_to_end | process_end_to_end | `runelle-arm64-clang` | unsupported | 0/0 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | Pinned scalar compiler refuses modules/bytes (UnsupportedModules/UnsupportedBytes) |
| batch_end_to_end | process_end_to_end | `runelle-wasm` | unsupported | 0/0 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | Pinned scalar compiler refuses modules/bytes (UnsupportedModules/UnsupportedBytes) |
| batch_end_to_end | process_end_to_end | `runelle-node` | ok | 15/0 | 93.528 | 96.642 | 2.143 | 90.368 | 96.667 | 65.64 | 547432.6 B/s | process startup + 200 repeats (includes Node VM + Runelle pure interpreter) |
| batch_end_to_end | process_end_to_end | `node` | ok | 15/0 | 22.523 | 23.693 | 0.638 | 21.524 | 24.253 | 56.39 | 2273221.7 B/s | process startup + 200 repeats (includes Node VM) |
| batch_end_to_end | process_end_to_end | `python3` | ok | 15/0 | 17.299 | 18.172 | 0.378 | 16.221 | 18.302 | 8.66 | 2959657.3 B/s | process startup + 200 repeats (includes Python 3 VM) |
| batch_end_to_end | process_end_to_end | `c-clang-o2` | ok | 15/0 | 2.543 | 2.710 | 0.295 | 2.070 | 2.742 | 1.69 | 20135283.9 B/s | process startup + 200 repeats (native arm64 Mach-O, clang -O2) |
| batch_end_to_end | process_end_to_end | `rust-release` | ok | 15/0 | 2.570 | 2.716 | 0.104 | 2.379 | 2.731 | 1.86 | 19919853.7 B/s | process startup + 200 repeats (native arm64 Mach-O, cargo --release) |

## w4-checked-int

| Mode | Scope | Arm | Status | OK / Fail | Median (ms) | p95 (ms) | IQR (ms) | Min (ms) | Max (ms) | Median RSS (MiB) | End-to-End Rate | Notes |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| cold_build | process_end_to_end | `c-clang-o2` | ok | 3/0 | 45.047 | 45.321 | 0.357 | 44.637 | 45.351 | 40.86 | n/a | clang -O2 -std=c11 |
| cold_build | process_end_to_end | `rust-release` | ok | 3/0 | 181.381 | 182.137 | 0.467 | 181.286 | 182.220 | 100.33 | n/a | cargo build --release --offline |
| cold_build | process_end_to_end | `runelle-arm64-clang` | ok | 3/0 | 101.651 | 101.794 | 0.185 | 101.440 | 101.810 | 91.77 | n/a | cli.js build (emitPure + rustc aarch64-apple-darwin) |
| cold_build | process_end_to_end | `runelle-wasm` | ok | 3/0 | 86.779 | 88.036 | 0.807 | 86.561 | 88.175 | 86.77 | n/a | emitPure + rustc wasm32-unknown-unknown cdylib |
| cold_exec | process_end_to_end | `runelle-node` | ok | 15/0 | 24.509 | 25.157 | 1.044 | 23.569 | 25.259 | 55.86 | 14280.8 steps/s | single process (includes Node VM + Runelle pure interpreter) |
| cold_exec | process_end_to_end | `runelle-arm64-clang` | ok | 15/0 | 2.883 | 3.122 | 0.365 | 2.638 | 3.151 | 1.84 | 121384.5 steps/s | single process (native arm64 Mach-O, cli.js build / emitPure) |
| cold_exec | process_end_to_end | `runelle-wasm` | ok | 15/0 | 7.652 | 7.937 | 0.250 | 7.502 | 7.939 | 10.41 | 45736.7 steps/s | single process (includes wasmtime CLI startup) |
| cold_exec | process_end_to_end | `node` | ok | 15/0 | 21.718 | 22.646 | 0.709 | 20.826 | 22.878 | 52.52 | 16115.4 steps/s | single process (includes Node VM) |
| cold_exec | process_end_to_end | `python3` | ok | 15/0 | 15.404 | 15.818 | 0.630 | 14.668 | 15.863 | 8.91 | 22720.8 steps/s | single process (includes Python 3 VM) |
| cold_exec | process_end_to_end | `c-clang-o2` | ok | 15/0 | 2.404 | 2.645 | 0.286 | 2.183 | 2.655 | 1.69 | 145584.6 steps/s | single process (native arm64 Mach-O, clang -O2) |
| cold_exec | process_end_to_end | `rust-release` | ok | 15/0 | 2.528 | 2.684 | 0.091 | 2.386 | 2.686 | 1.83 | 138460.3 steps/s | single process (native arm64 Mach-O, cargo --release) |
| batch_end_to_end | process_end_to_end | `runelle-arm64-clang` | unsupported | 0/0 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | missing loop driver (single-shot cli.js build / wasmtime --invoke CLI; see cold_exec) |
| batch_end_to_end | process_end_to_end | `runelle-wasm` | unsupported | 0/0 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | missing loop driver (single-shot cli.js build / wasmtime --invoke CLI; see cold_exec) |
| batch_end_to_end | process_end_to_end | `runelle-node` | ok | 15/0 | 65.126 | 66.431 | 0.769 | 64.051 | 66.633 | 61.63 | 1074837.9 steps/s | process startup + 200 repeats (includes Node VM + pre-parsed Runelle evaluate) |
| batch_end_to_end | process_end_to_end | `node` | ok | 15/0 | 24.015 | 25.250 | 1.198 | 22.698 | 25.364 | 58.81 | 2914869.2 steps/s | process startup + 200 repeats (includes Node VM) |
| batch_end_to_end | process_end_to_end | `python3` | ok | 15/0 | 67.399 | 69.617 | 2.443 | 65.415 | 70.180 | 8.89 | 1038594.2 steps/s | process startup + 200 repeats (includes Python 3 VM) |
| batch_end_to_end | process_end_to_end | `c-clang-o2` | ok | 15/0 | 2.715 | 2.861 | 0.425 | 2.141 | 2.917 | 1.69 | 25782688.8 steps/s | process startup + 200 repeats (native arm64 Mach-O, clang -O2) |
| batch_end_to_end | process_end_to_end | `rust-release` | ok | 15/0 | 2.622 | 2.760 | 0.103 | 2.476 | 2.820 | 1.83 | 26694123.5 steps/s | process startup + 200 repeats (native arm64 Mach-O, cargo --release) |

## w1-greet

| Mode | Scope | Arm | Status | OK / Fail | Median (ms) | p95 (ms) | IQR (ms) | Min (ms) | Max (ms) | Median RSS (MiB) | End-to-End Rate | Notes |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| cold_exec | process_end_to_end | `runelle-arm64-clang` | unsupported | 0/0 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | Host-job workflow compares JS/Python host runtimes only |
| cold_exec | process_end_to_end | `runelle-wasm` | unsupported | 0/0 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | Host-job workflow compares JS/Python host runtimes only |
| cold_exec | process_end_to_end | `c-clang-o2` | unsupported | 0/0 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | Host-job workflow compares JS/Python host runtimes only |
| cold_exec | process_end_to_end | `rust-release` | unsupported | 0/0 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | Host-job workflow compares JS/Python host runtimes only |
| cold_exec | process_end_to_end | `runelle-node` | ok | 15/0 | 22.585 | 24.213 | 0.938 | 22.054 | 24.968 | 53.14 | 44.3 ops/s | single process (includes Node VM + Runelle runner) |
| cold_exec | process_end_to_end | `node` | ok | 15/0 | 22.009 | 24.332 | 1.032 | 21.169 | 24.904 | 52.52 | 45.4 ops/s | single process (includes Node VM) |
| cold_exec | process_end_to_end | `python3` | ok | 15/0 | 15.105 | 15.549 | 0.669 | 14.086 | 15.698 | 8.89 | 66.2 ops/s | single process (includes Python 3 VM) |
| batch_end_to_end | process_end_to_end | `runelle-arm64-clang` | unsupported | 0/0 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | Host-job workflow compares JS/Python host runtimes only |
| batch_end_to_end | process_end_to_end | `runelle-wasm` | unsupported | 0/0 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | Host-job workflow compares JS/Python host runtimes only |
| batch_end_to_end | process_end_to_end | `c-clang-o2` | unsupported | 0/0 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | Host-job workflow compares JS/Python host runtimes only |
| batch_end_to_end | process_end_to_end | `rust-release` | unsupported | 0/0 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | Host-job workflow compares JS/Python host runtimes only |
| batch_end_to_end | process_end_to_end | `runelle-node` | ok | 15/0 | 26.088 | 26.974 | 0.670 | 25.259 | 27.333 | 56.42 | 7666.2 ops/s | process startup + 200 repeats (includes Node VM + Runelle runner) |
| batch_end_to_end | process_end_to_end | `node` | ok | 15/0 | 22.048 | 22.747 | 0.318 | 21.665 | 22.748 | 52.86 | 9071.2 ops/s | process startup + 200 repeats (includes Node VM) |
| batch_end_to_end | process_end_to_end | `python3` | ok | 15/0 | 15.291 | 15.682 | 1.169 | 14.080 | 15.700 | 8.89 | 13079.4 ops/s | process startup + 200 repeats (includes Python 3 VM) |

## w2-intersect

| Mode | Scope | Arm | Status | OK / Fail | Median (ms) | p95 (ms) | IQR (ms) | Min (ms) | Max (ms) | Median RSS (MiB) | End-to-End Rate | Notes |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| cold_exec | process_end_to_end | `runelle-arm64-clang` | unsupported | 0/0 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | Host-job workflow compares JS/Python host runtimes only |
| cold_exec | process_end_to_end | `runelle-wasm` | unsupported | 0/0 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | Host-job workflow compares JS/Python host runtimes only |
| cold_exec | process_end_to_end | `c-clang-o2` | unsupported | 0/0 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | Host-job workflow compares JS/Python host runtimes only |
| cold_exec | process_end_to_end | `rust-release` | unsupported | 0/0 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | Host-job workflow compares JS/Python host runtimes only |
| cold_exec | process_end_to_end | `runelle-node` | ok | 15/0 | 25.326 | 34.465 | 0.431 | 24.452 | 38.493 | 57.22 | 1184.6 cases/s | single process (30 cases) (includes Node VM + Runelle runner) |
| cold_exec | process_end_to_end | `node` | ok | 15/0 | 22.292 | 26.806 | 0.859 | 21.234 | 26.860 | 52.64 | 1345.8 cases/s | single process (30 cases) (includes Node VM) |
| cold_exec | process_end_to_end | `python3` | ok | 15/0 | 18.821 | 20.207 | 0.981 | 17.668 | 20.672 | 10.48 | 1594.0 cases/s | single process (30 cases) (includes Python 3 VM) |
| batch_end_to_end | process_end_to_end | `runelle-arm64-clang` | unsupported | 0/0 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | Host-job workflow compares JS/Python host runtimes only |
| batch_end_to_end | process_end_to_end | `runelle-wasm` | unsupported | 0/0 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | Host-job workflow compares JS/Python host runtimes only |
| batch_end_to_end | process_end_to_end | `c-clang-o2` | unsupported | 0/0 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | Host-job workflow compares JS/Python host runtimes only |
| batch_end_to_end | process_end_to_end | `rust-release` | unsupported | 0/0 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | Host-job workflow compares JS/Python host runtimes only |
| batch_end_to_end | process_end_to_end | `runelle-node` | ok | 15/0 | 32.351 | 33.360 | 0.648 | 31.486 | 35.065 | 69.80 | 9273.3 cases/s | process startup + 10x30 cases (includes Node VM + Runelle runner) |
| batch_end_to_end | process_end_to_end | `node` | ok | 15/0 | 23.181 | 26.023 | 1.114 | 22.184 | 26.628 | 54.39 | 12941.8 cases/s | process startup + 10x30 cases (includes Node VM) |
| batch_end_to_end | process_end_to_end | `python3` | ok | 15/0 | 19.805 | 20.430 | 0.810 | 18.860 | 20.485 | 10.48 | 15148.1 cases/s | process startup + 10x30 cases (includes Python 3 VM) |
