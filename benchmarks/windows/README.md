# Windows x64 checked-loop benchmark

The original website's Apple Silicon benchmark records `w4-checked-int`, but its source fixture is not present in this repository. This independent Windows experiment uses the committed `windows-checked-loop-v1` fixture, not a recreation of that prior benchmark.

All arms compute the same integer: start at seven, for i = 0..511 add i×3 when i < 256, otherwise subtract trunc(i/3), yielding 65287. C checks intermediate Int32 results; Rust uses checked operations; Node and Python check the same bounds. Runelle includes its normal fuel checks, which competitors do not implement. The native PE is emitted by the scalar COFF path used by `compiler/native.js`, then linked by MSVC with the same flags, retained and timed separately. Native Runelle emits an eight-byte little-endian signed integer; others print the corresponding decimal number. Wasm is the scalar Rust emission with release optimization, invoked in Wasmtime.

Run in a Windows x64 MSVC Developer Command Prompt with Node 22, Python 3.12, Rust stable and wasm32-unknown-unknown target installed, and Wasmtime on PATH:

    python benchmarks/windows/bench.py --trials 15 --build-trials 5 --output benchmark-results.json

The script resolves the linker and kernel32 import library from the developer environment. It validates all arms before timing, uses 15 serial interleaved fresh-process executions per arm and 5 clean build directories per AOT arm, and validates each execution and freshly built artifact. The seeded shuffled schedule, exact commands, versions, runner metadata, file hashes, raw trial observations, median and nearest-rank p95 are retained in JSON.

The workload is fixed and small, so optimizing compilers may simplify it and startup dominates. The measurement includes launch and stdout, not warmed in-process algorithm throughput. Build steps are clean single-file compile/link operations (no project/package-manager overhead). Runtime/OS caches are not flushed. No peak memory is claimed. For CI-VM results, repeat on a controlled physical Windows host before making broad performance claims. Do not compare these results directly with the prior Apple Silicon numbers.

The workflow uploads raw JSON and writes the summary to the job log and GitHub step summary. No generated binaries or benchmark results are committed automatically.
