# Rust and Wasm reference qualification

Run from the root of a trusted checkout on Linux x64 with the pinned Rust compiler, host standard library, wasm32-unknown-unknown standard library, matching rust-lld, system C linker and Node. No source, tool flags, binaries or user paths are accepted on the command line. Use a trusted tool environment and leave RUNELLE_RUSTC unset.

    node compiler/experimental/typed-parity/proof.js > parity.jsonl

The proof runs 34 pinned sources from the typed slot fixtures, including the 27 scalar cases, contextual spell and weave controls and three additional cases. Source hashes come from the earlier da99af4 gate inherited by #244. Fourteen negative controls check diagnostics in the actual Linux CLI, the Rust emitter and both modes of the typed source adapter.

* The ordinary Linux path runs node cli.js native FILE --format=json on each source. This checks real rustc builds, typed output and fault protocol at the existing 10,000 budget.
* The ordinary Wasm path compiles the unmodified compiler/pure.js output using the pure verification flags. It validates the module, rejects imports, instantiates it in Node V8 and calls execute twice. The result must match the hosted value or fault word. No prebuilt modules are loaded.
* A separate test-only Rust function appended to the exact emitted source calls its existing run(&mut fuel). Its high bits hold a signed result or positive fault word and its low 16 bits hold remaining fuel. The probe is compiled for both Linux and Wasm. Its Wasm instance must also have no imports and must preserve execute(). The ordinary endpoints do not themselves expose budgets or remaining fuel.
* Each probe runs budgets 0 through 150, 255, 1,024, 5,000 and 9,995 through 10,000. The set must cover each observed full-budget cost and its valid neighbors. Native and Wasm records must exactly equal both original and optimized typed IR evaluator results. Trace triples record budget, signed raw outcome and remaining fuel. Fault words 2147483648, 2147483649 and 2147483650 mean Overflow, Division and Limit.

Rust and Wasm share the existing checked source emitter. They do not consume typed IR. This tests agreement with a separate typed representation, not a production typed Rust or typed Wasm backend. There is no compiler or CLI change, external runtime dependency in Wasm, automatic download, user executable path or invocation of the typed machine-code backend. The proof assumes the trusted repository and compiler toolchain.

## Reference environment

Node 24.22.3 with V8 13.6.233.17-node.63, rustc 1.85.1 (4eb161250e340c8f48f66e2b929ef4a5bed7c181) built by Debian, LLVM and LLD 19.1.7, GCC 14.2.0 and GNU ld 2.44. The run used the signed Debian trixie package index. Matching rustc, libstd-rust-1.85, libstd-rust-dev, libstd-rust-dev-wasm32 and lld-19 packages were extracted to an isolated prefix. Its bin directory provided rust-lld as a link to lld-19. The supplied toolchain manifest records the verified package hashes. Other compiler versions may produce different artifact hashes.
