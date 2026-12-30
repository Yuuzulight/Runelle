# Native Darwin qualification

On top of #256 at ee528c20beac795306bfbf8c86a09cd8fcd54127 (tree 1d68c53be7aed1aa08f2633a3abaff74b5f088f2), [run 52664353809](https://github.com/Yuuzulight/Runelle/actions/runs/52664353809) tested 7425e701b64760e7eaa639eb6342b5af460c21c9. Both jobs used native Node 24.24.0, macOS 15.8.3 and Apple clang 17.0.0. No bootstrap source, public CLI, packaging manifest, optimizer or existing target command changed.

## Intel macOS

From a trusted checkout root in Bash, emit a fresh Mach-O object on any Node 24 host.

    out=$(mktemp)
    echo 'system art s(x:Int,i:Int)->Int{return add(x,i)} art outer(x:Int,i:Int)->Int{return repeat(i,x,s)} return repeat(5,10,outer)' | node compiler/experimental/typed-slots/darwin-source.js darwin-x64 --two-repeats --optimize > "$out"
    node --test compiler/experimental/typed-slots/darwin.test.js
    node compiler/experimental/typed-slots/darwin-proof.js --check-only

The example produces SHA-256 714589342867599cdf3e761a5214c56353ec82169c8eea4b1c2729a0de6d35ec. Omit --optimize for plain lowering. The explicit command reads checked source only and never links or runs a caller's file. The [Linux two-site limits](LINUX_PAIRS.md) apply before folding and after. Intel uses the same SysV x64 encoder, entry budget in EDI and two-word result and remaining fuel in RAX and RDX. The new writer adapts the fixed single-text-section layout from experiments/darwin-leaf/check.js at 0aa2da6 to Intel MH_OBJECT, with one external _runelle_slots definition, 16-byte alignment, no external references and no relocations. A separate structural check covers the complete object, including padding. The existing bootstrap validator is arm64-specific and remains unchanged.

On native Intel macOS with Apple command-line tools and macOS SDK installed, run the fixed replay.

    node compiler/experimental/typed-slots/darwin-proof.js

The [Intel job](https://github.com/Yuuzulight/Runelle/actions/runs/52664353809/job/162980174936) checked all 112 object CLI builds against the API. The ordered Mach-O digest matched the Linux cross-build. The runner checks native hardware, invokes system clang with a fixed C caller, ad-hoc signs and verifies each linked program, checks its architecture and compares the complete typed contribution at the linked symbol in executable __TEXT,__text before running it. The local compiler, linker, SDK and system runtime are trusted. Only object determinism is claimed. The check does not authenticate arbitrary executables or pin the whole signed image.

All 18,928 native result and fuel records matched the original and selected IR evaluators. The 169 budgets are the union of the earlier 160 and 70 budget grids. The ordered digest of source name, source hash, Linux instruction hash and 70-budget Win64 output hash comes from the prior Linux and e5051a4 Windows runs. The 68 historical cases additionally pin their 160-budget direct V8 and Rust traces. The other 44 use pair-traces.json for the 70 common budgets. The remaining points are checked against the interpreters. The example ran as optimized inner step, returning 20 with 9,952 units left at full budget.

## Historical Apple Silicon leaf boundary

The [arm64 job](https://github.com/Yuuzulight/Runelle/actions/runs/52664353809/job/162980175111) checked out the separate unchanged audit/darwin-resume-call commit 0aa2da6101eccacb646c94d266770fc9df69f8d5, tree 740b802e6c42661b36f51c63cecbf554ef7c4908. Its own experiments/darwin-leaf/leaf.test.js checked 118 offline specimens and 1,716 decoded outcomes. Its guarded hardware test also verified independent mnemonic assembly, bridge relocation, signed linked bytes and 44 fixed leaves at 11 budgets each, 484 native observations. The workflow binds four shared sources (4, 10, 11, 12) to the earlier Rust reference trace at those 11 budgets. The rest use the pinned leaf project's independent checks. No leaf code was copied into this branch.

That emitter accepts at most one earlier two-argument helper and one direct entry call or final repeat. Its straight-line call continuation retains at most one live value. It uses a private w0 remaining, w1 value, w2 status result through bridge.s. Its fixed specimen contract does not provide the full immutable slot schedule, independent live loop state across nested calls, arbitrary earlier helper signatures or continuation after a repeat. The bootstrap _blobcode entry and runtime use a different self-host service contract. Neither provides a substitute for the Intel object command. darwin-arm64 is explicitly refused here.

## Apple Silicon typed slots

Commit 535fca21fb9dd003ab74982b9cd8144ab9a4a266 added a separate explicit source-to-assembly path that uses the checked two-site planner. The Intel command still refuses arm64. From a trusted checkout root with Node 24, run

    out=$(mktemp)
    echo 'system art s(x:Int,i:Int)->Int{return add(x,i)} art outer(x:Int,i:Int)->Int{return repeat(i,x,s)} return repeat(5,10,outer)' | node compiler/experimental/typed-slots/a64-source.js darwin-arm64 --two-repeats --optimize > "$out"
    node compiler/experimental/typed-slots/a64-proof.js --check-only

The example listing hashes to c052ebd9f0b333e56ddb60bad5a343f0304d553406698f9e31fe6ee41bf4f591. To build and run the fixed probes on native Apple Silicon with Apple command-line tools and the macOS SDK, use

    node compiler/experimental/typed-slots/a64-proof.js

The [new native job](https://github.com/Yuuzulight/Runelle/actions/runs/52665152802/job/162982829130) assembled each listing twice. Apple clang matched both offline LLVM 17 and 19 instruction digests. The harness checked the Mach-O sections, sole bridge relocation, linked code, architecture and ad-hoc signature before running each probe. All 112 native output hashes matched Intel across 169 budgets. The new run is independent of the earlier 484 leaf outcomes.

Each activation pushes x29/x30 and reserves another 176 bytes. Up to eight frames consume 1,536 bytes excluding caller and bridge. Parameter copies occupy SP+0..31, immutable slots SP+32..159 and repeat state SP+160..167. Calls share w0 fuel and save w1..w8 inputs before work. Returned w2 status is tested before using w1. The original bridge checks x19/x20 and SP relative to FP. Other nonvolatile registers are covered by static fixture restrictions only. No asynchronous unwinding or cross-toolchain whole-image determinism is claimed.
