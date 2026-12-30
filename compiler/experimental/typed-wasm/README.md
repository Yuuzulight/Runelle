# Direct typed scalar WebAssembly experiment

See [TWO_REPEATS.md](TWO_REPEATS.md) for the separate opt-in two-site profile. The default profile below remains unchanged.

From a trusted checkout root with Node 24, the separate build-only command accepts one checked UTF-8 source on stdin and emits a Wasm module on stdout. Choose a fresh destination.

    out=$(mktemp) && node compiler/experimental/typed-wasm/source.js wasm32-unknown-unknown --optimize < examples/system/weave.runelle > "$out" && wc -c "$out"

The optimizer is optional. The command rejects any other options, non-Wasm targets, invalid UTF-8, NUL, input over 8,192 bytes, unsupported scalar features, or a module outside the slot profile. It does not accept IR, binary input or an execution option.

The in-process entry accepts ordinary trusted compiler data. It validates the typed module before emitting any bytes. No serialized IR loader is provided. Do not supply active JS objects such as proxies or getters.

    const {lower} = require('./compiler/scalar');
    const {fromScalarIR} = require('./ir/schema');
    const {compileTyped} = require('./compiler/experimental/typed-wasm');
    const mod = fromScalarIR(lower('system return add(40,2)'));
    const {type,bytes} = compileTyped(mod,'wasm32-unknown-unknown');
    const wasm = new WebAssembly.Module(bytes);
    const api = new WebAssembly.Instance(wasm).exports;
    console.log(type,api.execute(),api.observe(10000) & 65535n);

Expected output is Int 42n 9997n. The parallel compileSource(source,target,optimize=false) API uses the legacy scalar parser, verified scalar conversion, and optional typed optimizer. It checks the entire original profile before folding, then validates the final module again. Neither API invokes Rust, an external linker or a native machine-code emitter.

## Encoding and limits

The existing lowerRepeats planner performs strict typed validation and checks the original bounded [slot and repeat profile](../typed-slots/REPEATS.md). The parameterless entry comes last. At most eight functions, eight arguments per function, 32 definitions and 64 instructions per function across all arms, four levels of conditionals and one repeat site in the entry. Only earlier functions are callable. Int and Bool values use i32 locals. There is no recursion, arbitrary control graph, multiple or nested repeats, repeat in helpers, data aggregation, capability access or foreign call. Emitted modules are capped at 65,536 bytes.

Each definition owns a local. Wasm if with an i32 result executes only the chosen block. Checked arithmetic sign-extends both operands to i64. Even the product of two signed i32 words fits. Division checks zero before i64.div_s. Each wide result must equal its signed i32 round trip, so INT_MIN divided by -1 returns Overflow without trapping. Each step pays its explicit IR cost before evaluation. Insufficient fuel clears the remainder. A bad repeat count preserves the remainder. A bounded index and accumulator live only in the caller. Each iteration invokes a fresh step frame.

Each function takes a fuel word before its immutable arguments and returns one packed i64. A caller checks the signed high word for a fault before using the value. No global fuel or persistent state exists. The module has only type, function, export and code sections. No memory, imports, tables, globals, start section or user-defined exports are needed.

* execute() returns an i64 at 10,000 fuel. A signed result or 0/1 Bool is distinct from positive Overflow, Division and Limit words 2147483648 through 2147483650.
* observe(i32) returns the same outcome shifted left 16 bits with remaining fuel in bits 0–15. In Node use signed BigInt shift by 16n and mask by 65535n. The accepted i32 budget is 0 through 10,000. Other i32 words return Limit with zero remaining. The JS Wasm API coerces to i32 before the module sees its argument.

## Replay

    node --test compiler/experimental/typed-wasm/direct.test.js
    node compiler/experimental/typed-wasm/proof.js

The proof accepts no arguments. It byte-compares the command, source API, typed API and a fresh typed-data copy. It checks sections and exports, validates each generated module, instantiates without imports in Node V8 and compares both the result or first fault and fuel remaining with ir/evaluator.js. Fixed source outcomes also come from runelle/pure.js. The 34 pinned ordinary and optimized pairs include spell aliases and weaves. Additional slot, call and repeat fixtures exercise 39 more cases, including hand-built IR. Separate tests cover malformed IR, dead code, capacities and 900 signed arithmetic combinations against BigInt.

The 160 budgets match the earlier [reference gate](../typed-parity/README.md). rust-traces.json contains the 34 SHA-256 hashes of the exact little-endian packed native Rust observations, in source order, from 5902395 parity.jsonl (SHA-256 4e5e96810eef47b710000cb9056a334317965ff5866d22fe9e07f76fdaa1a037). Each earlier observation was also checked against a separately compiled Rust-to-Wasm probe. Direct Wasm execution must reproduce each hash for both ordinary and optimized modules. This is a frozen reference comparison. No Rust runtime, Wasmtime, browser or non-V8 engine is invoked by this gate. No default or production routing changes.
