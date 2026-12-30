# Opt-in typed scalar source compiler

From a trusted checkout root on Linux x64 with Node 24, choose an explicit target and feed a single UTF-8 unit to stdin. These examples inspect the object without running it.

    out=$(mktemp) && node compiler/experimental/typed-slots/source.js linux-x64 < examples/system/geis-invoke.runelle > "$out" && readelf -Ws "$out"
    node compiler/experimental/typed-slots/source.js linux-x64 --optimize < examples/system/weave.runelle | wc -c

For in-memory use, the caller also receives the checked return type.

    const {compileSource} = require('./compiler/experimental/typed-slots/source');
    const {type,object} = compileSource('system return add(40,2)', 'linux-x64', true);

The optional Boolean selects the existing typed optimizer and defaults to false. The command writes one complete ELF64 relocatable object to stdout after successful compilation. A compilation refusal writes a diagnostic to stderr and exits nonzero without object bytes. If saving stdout, use a new destination and check status. Shell redirection itself can create or truncate a file before compilation. No path, raw IR, module map, linker, foreign object or execution option is accepted. Each call owns its new object storage. No cache, process execution or file writing is part of the adapter.

## Admission and contract

* Both the actual host and explicit target must be Linux x64. Input is bounded to 8,192 UTF-8 bytes. Invalid UTF-8, NUL and unpaired surrogates are refused. The parser retains its own limits.
* compiler/scalar.js lower calls runelle/pure.js parseScalar. Unsupported capabilities, input, modules, collections, constants, wards and non-scalar features retain the scalar front end's refusals, including unused declarations. Contextual system spell aliases and checked scalar weave syntax follow that same front end.
* ir/schema.js fromScalarIR verifies the scalar tree, then materializes typed SSA with entry charges in source evaluation order. compileRepeats validates the module and checks all [profile limits](REPEATS.md). Optimized builds also check the original module against the complete profile before optimization, then validate and plan the transformed module afresh. There is no fallback or automatic widening.
* Entry last, at most eight functions, eight arguments, 32 slots and 64 instructions per function, four nested conditionals and one repeat site in the entry. No recursion or hidden repeats. Machine text is capped at 65,536 bytes.
* The only exported symbol is runelle_slots. Its private Linux System V input is a 32-bit budget in EDI from 0 through 10,000. RAX contains a sign-extended Int, a zero or one Bool, or a positive fault sentinel from 2147483648 through 2147483650 for Overflow, Division or Limit. RDX is remaining fuel. The symbol differs from the older no-budget execute. The raw ELF carries no language type metadata. Retain the API return type for Bool handling.

## Fixed qualification

    node --test compiler/experimental/typed-slots/*.test.js compiler/pure-emission.test.js compiler/scalar.test.js typed-ir-abi-diff.test.js
    node compiler/experimental/typed-slots/linux-proof.js --source

The only runner is the existing fixed harness. Its source mode launches source.js as a separate process for 27 frozen scalar cases, two spell aliases, two weave controls and three additional call, branch and repeat examples. Both ordinary and optimized modes are tested. It independently assembles the expected instructions from validated IR with GNU as. The checker accounts for every ELF byte including padding and exact text, checks relocation absence, links the command's actual object with a fixed C caller, and checks final symbol bounds and bytes before execution. It compares 160 budgets per object against both the selected and original typed interpreter, including first fault and remaining fuel. Full-budget outcomes must agree with runelle/pure.js. The typed model shares source conversion with the adapter. It is not an independent arbitrary-budget source interpreter.

Tests compare the checked return type to compiler/pure.js, check malformed and over-capacity inputs via the command and API, and refuse single-byte mutations as data only. Prior ordered Linux body digests remain pinned. No general executable verifier is exposed.

## Integration and release gates

The base is #219 df5f6756edb3365d3a89fb5b16682f50419ead0e. Its cli.js Linux build/native dispatch calls tools/linux/app.js, where build uses emitPureWithType and rustc to produce an executable, verifies the file and installs by a no-overwrite link. native expects a strict stdout, stderr and exit-status protocol. This adapter emits ET_REL with a different calling convention. It cannot replace that executable or the older execute(void) object. A future explicit selection would need a trusted wrapper with a fixed budget, checked type and fault decoding, independent object and linked-code checks, existing timeouts, atomic output handling and no silent fallback.

The reviewed #238 diff at 63cfe09f4a2fb299ec33dcaf80352354760ed25b touches cli.js, doctor, formatter and statistics staging files. No typed-slots path overlaps. Future dispatch changes need reconciliation with its argument handling, diagnostics and package manifests. No merge rehearsal or package compatibility is implied. Leave the self-hosting stream separate.

Before release, require exact-head differential checks against the Rust and Wasm runtime suites, malformed source and packaging checks, broader source coverage, a supported artifact verification and distribution policy, and an explicit decision on unsupported profiles. No production source routing changes are made. The [Windows object](WINDOWS.md) remains offline only, pending native Windows qualification.
