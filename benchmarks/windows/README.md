# Windows x64 checked-loop benchmark

The original website's Apple Silicon benchmark records `w4-checked-int`, but its source fixture is not present in this repository. This independent Windows experiment uses the committed `windows-checked-loop-v1` fixture, not a recreation of that prior benchmark.

All arms compute the same integer: start at seven, for i = 0..511 add i×3 when i < 256, otherwise subtract trunc(i/3), yielding 65287. C checks intermediate Int32 results; Rust uses checked operations; Node and Python check the same bounds. Runelle includes its normal fuel checks, which competitors do not implement. The native PE is emitted by the scalar COFF path used by `compiler/native.js`, then linked by MSVC with the same flags, retained and timed separately. Native Runelle emits an eight-byte little-endian signed integer; others print the corresponding decimal number. Wasm is the scalar Rust emission with release optimization, invoked in Wasmtime.

Run in a Windows x64 MSVC Developer Command Prompt with Node 22, Python 3.12, Rust stable and wasm32-unknown-unknown target installed, and Wasmtime on PATH:

    python benchmarks/windows/bench.py --trials 7 --build-trials 3 --output benchmark-results.json

The script resolves the linker and kernel32 import library from the developer environment. It validates all arms before timing, defaults to 7 serial interleaved fresh-process executions per arm and 3 clean build directories per AOT arm, and validates each execution and freshly built artifact. The seeded shuffled schedule, exact commands, versions, runner metadata, file hashes, raw trial observations, median and nearest-rank p95 are retained in JSON.

The workload is fixed and small, so optimizing compilers may simplify it and startup dominates. The measurement includes launch and stdout, not warmed in-process algorithm throughput. Build steps are clean single-file compile/link operations (no project/package-manager overhead). Runtime/OS caches are not flushed. No peak memory is claimed. For CI-VM results, repeat on a controlled physical Windows host before making broad performance claims. Do not compare these results directly with the prior Apple Silicon numbers.

The workflow opts into 15 execution trials and 5 builds with the confirmation mode; quick is the default. It uploads raw JSON and writes the summary to the job log and GitHub step summary. No generated binaries or benchmark results are committed automatically.

## Dynamic input: distinct Windows native bootstrap profile

The ordinary scalar native/wasm backend rejects `program input Bytes` (`runelle/pure.js:parseScalar`); it has no dynamic input ABI. The separate native bootstrap profile, documented in `bootstrap/README.md` and `bootstrap/runtime/README.md`, permits byte stdin/stdout, cells, and bounded while loops. Run this additional, separate experiment:

    python benchmarks/windows/bench-runtime.py --trials 7 --output runtime-benchmark-results.json

The harness seeds the trusted compiler, verifies stage2/stage3 raw equality, verifies matching emitted fixture bytes across both stages, and packages the native PE using the repository's MSVC runtime packager. It compares that executable with optimized C and Rust executables reading the same seven-byte protocol (24-bit iteration count, then two 16-bit seeds) and emitting the same two little-endian 16-bit state words. It checks valid cases including zero, one, 37 and pilot-selected representative iteration counts; rejects truncated, excess and over-budget input; and checks every timed trial against an independent matrix-power oracle. The count and seeds arrive at runtime so the whole recurrence cannot be folded to one constant output.

Seven quick randomized rounds (15 with confirmation) interleave all three arms at zero and two dynamically chosen nonzero loop counts, alternating input seeds. A pilot targets a maximum of about 500 ms per trial and caps count at ten million; if the pilot exceeds one second, reduce the count before timing. Zero-loop launch and I/O are measured separately. Reported effective iteration throughput includes process creation and I/O, without baseline subtraction. The dynamically bounded checked recurrence is the same across arms, although only Runelle uses its cell-service ABI and explicit loop-budget mechanism. This is not a statement about other Runelle backends or a general C/Rust speed claim. Compiler setup/provenance and raw samples are preserved in the JSON; no peak working set is measured.

### Replay fixed inputs for a compiler optimization

Save the raw `runtime-benchmark-results.json` from a baseline run. Build both trusted versions of the *same* `runtime-loop.runelle` fixture once on one Windows x64 host and retain the two executables. A change in emitter or runtime code is allowed, but not a different benchmark source. Then:

    python benchmarks/windows/bench-paired.py --manifest runtime-benchmark-results.json --baseline baseline.exe --candidate candidate.exe --output paired-results.json

The replay harness uses the manifest's exact loop counts and seed sequence (no new adaptive pilot), validates the original preflight cases independently, interleaves identical-input baseline/candidate pairs with alternating order, and records every timing and executable hash. Both are timed as fresh processes. The median of paired speedups is diagnostic, not an isolated kernel metric. A 3-second process timeout bounds runaway regressions. The regular workflow exercises a same-binary one-round smoke for the paired harness, checking output only; those timings are not a performance gain.

For the checked-in `paired-fixed-inputs.json` manifest, the fixture count (0 / 356,800 / 3,568,000) and seed order were captured from the verified Intel Windows baseline in [run 52445632079](https://github.com/Yuuzulight/Runelle/actions/runs/52445632079). Timings are deliberately excluded from that manifest. Build an exact checkout of each revision once and compare them on a single Windows x64 Developer Command Prompt:

    python benchmarks/windows/bench-paired-build.py --baseline-root baseline-src --candidate-root candidate-src --baseline-sha BASE_SHA --candidate-sha CANDIDATE_SHA --output-directory paired-results

The driver verifies both checkout IDs, independently bootstraps each compiler, checks stage parity and identical stage2/stage3 output for the same trusted fixture, preserves hashes and sizes, and invokes the fixed-input paired replay. The raw result and build provenance files distinguish code generation changes from execution time and from host differences.

### Incremental cell service diagnostic

The original checked loop remains unchanged. The regular Windows benchmark job additionally calls:

    python benchmarks/windows/bench-runtime.py --trials 7 --output runtime-benchmark-results.json --services-output service-benchmark-results.json

It reuses the already-built original bootstrap compiler and baseline native fixture from the dynamic benchmark, creates two one-statement variants in the same loop (`get(1)` with its value discarded, and identity `put(1,get(1))`), compiles each through both self-hosted stages, and asserts stage output parity. Both additions read an in-range initialized cell; the identity pair writes its unchanged value back. The fixture's normal true loop iteration already contains six get and three put services, including the condition. Variant source changes are restricted to those inserted statements.

A static decode of the original limited x64 instruction subset checks guard wrappers, direct transfer boundaries and one loop-tick site; the diagnostic requires exactly one extra guarded get or one extra guarded get and put. All inputs are the checked-in prior fixed manifest, with 7 alternating paired rounds, randomized interleaving across sizes and variants and correctness validated on every observation. The raw JSON retains source/code/PE hashes and sizes, extra static sites, seed and count schedule, per-pair wall times, delta range and signs. Primary comparison is 3,568,000 iterations; zero loops is a launch/noise control. The marginal difference per added service includes the corresponding argument setup, register guards, call and generated-code effects. It is not isolated service-function profiling. The read/write pair's two-call average is not a separate put cost.

## Experimental mutable-local representation

The post-1.0 experimental Windows bootstrap candidate adds opt-in `system limit 10000000 mut`, with bounded `var` declaration and `set` assignment. The new `runtime-loop-mut.runelle` source preserves the seven-byte external input, checked recurrence, four-byte result and 10M loop limit of the original cell fixture but keeps n/x/y in the candidate's mutable stack locals. This is a new source representation on an experimental language feature, not a claim that unchanged v1.0.0 code became faster.

Run after the exact candidate passes its targeted native bootstrap qualification, using the same candidate checkout for both Runelle arms:

    python benchmarks/windows/bench-mutlocals.py --candidate-root candidate-src --candidate-sha CANDIDATE_SHA --output mutlocals-results.json

The diagnostic independently seeds and bootstraps the candidate, requires stage2/stage3 compiler raw equality and identical emitted fixture bytes, statically decodes the original and experimental emitted subset, checks that the new representation has zero guarded get and put service sites while preserving read, write and loop-tick counts, and retains raw code and PE sizes/hashes. The fixed prior manifest supplies loop counts and seven seed rounds; all valid/invalid inputs are verified against the matrix-power oracle. Maximum successful bound and explicit budget exhaustion in both representations are checked in untimed preflight. C and Rust optimized equivalents are prebuilt once on the same VM, then the original/new Runelle processes are timed in adjacent alternating pairs, with reference C/Rust interleaved in the same shuffled blocks. Report every observation, median/p95, paired differences and speedups; compare full-process effective throughput, not isolated kernel time or memory. Completed earlier diagnostic workflows are manual/opt-in.
