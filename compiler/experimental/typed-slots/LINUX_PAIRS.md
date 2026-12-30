# Two bounded repeats on Linux x64

The experimental object command and [static image companion](IMAGE.md) share this opt-in. From a trusted checkout root on Linux x64 with Node 24, GNU binutils and cc, try

    out=$(mktemp)
    echo 'system art s(x:Int,i:Int)->Int{return add(x,i)} art outer(x:Int,i:Int)->Int{return repeat(i,x,s)} return repeat(5,10,outer)' | node compiler/experimental/typed-slots/source.js linux-x64 --two-repeats --optimize > "$out"
    readelf -Ws "$out"
    node --test compiler/experimental/typed-slots/linux-pair.test.js
    node compiler/experimental/typed-slots/linux-proof.js --pairs

The first command emits an ELF object with runelle_slots. Omit --optimize for plain emission. The proof compiles the same example as “inner step” and expects 20 with 9,952 units left at full fuel. It takes no caller source, binary or paths. The ordinary object and image modes, Windows admission and default CLI stay unchanged.

## Why the existing encoder suffices

The shared [two-site planner](../typed-wasm/TWO_REPEATS.md) validates all functions and both arms before folding and again after folding. The limit counts static sites across the module. Third sites, recursive calls, effects and non-progressing steps are refused. Only an earlier function can be a step. Each successful step consumes at least one unit of the same 10,000-unit budget. No product of loop counts is precomputed or allocated.

The encoder already allocates distinct branch labels per site. The independent GNU assembler oracle now numbers its loop labels by instruction position. On entry to a loop the count and seed have been evaluated. Two aligned outgoing words hold the accumulator and index. Sequential sites discard those words at exit and store separate SSA results. A nested step gets a new frame, so its outgoing words cannot overwrite its caller's. The 16 bytes fit within the [existing 64-byte outgoing allowance](CALLS.md) and the eight-frame stack bound stays 1,592 bytes below incoming rsp. The carry test precedes accumulator updates. Range failure preserves remaining fuel and an exhausted charge clears it.

## Qualification

The fixed 22 sources come from ../typed-wasm/pair-cases.js at 3ea0e90dd76a04d4846817e8ce4db8615925720b. pair-traces.json records the 70 ordered budgets and SHA-256 observations shared by both frozen V8 modes and the separate generated Rust reference probe. Each digest covers little-endian signed i64 words formed by shifting the raw value or fault tag left 16 and OR-ing in remaining fuel. Neither reference is regenerated from native output.

For both optimization modes the proof compares the stdin command against in-process compilation, checks the whole object and relocation absence against independent assembly, then verifies the linked symbol before running the fixed C probe. This trusts the local C toolchain and runtime. It does not certify arbitrary executables or extend the static image verifier. Every result and remaining budget is checked against original and selected typed IR before comparing the native trace digest. The regression test pins the SHA-256 of the 68 historical object hashes in sourceCases order, lowercase hex joined by LF without trailing LF.
