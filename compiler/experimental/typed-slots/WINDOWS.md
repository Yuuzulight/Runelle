# Typed slots on Windows x64, offline qualification

From a trusted checkout root with Node 24, compile an in-memory checked module.

    const { lower } = require('./compiler/scalar');
    const { fromScalarIR } = require('./ir/schema');
    const { compileWindows } = require('./compiler/experimental/typed-slots');
    const source = require('node:fs').readFileSync('sum.runelle','utf8');
    const { type, object } = compileWindows(fromScalarIR(lower(source)), 'windows-x64');

This returns deterministic AMD64 COFF for one private function named rnslots. No loader, automatic target selection, production default or existing ABI is changed. The compiler uses the exact [repeat profile](REPEATS.md) and its fresh full-module validation, immutable typed slots, arithmetic encoder, conditional branches and local fixups. The Windows path replaces frame, call, loop transport, fuel register and return handling. compiler/x64.js builds a process entry with system imports. The separate Forms projection object is a leaf. Neither object provides unwind records for these nonleaf frames.

## Contract

The entry follows the packed budget convention documented in [FORM_WIN64.md](../FORM_WIN64.md). Its trusted caller provides 0 through 10,000 in ECX and normal Windows x64 home space. RAX contains the low 32 result bits on success or zero on fault, spent fuel in bits 32–47, and status in bits 48–63 (0 success, 1 Overflow, 2 Division, 3 Limit). Spent fuel is initial minus remaining, including explicit charges. A failed charge consumes the remainder. An invalid repeat count preserves it. The branch schedule and checked division and overflow guards are shared with Linux.

Only the entry is externally callable. All internal targets are earlier validated functions using a private convention. R10D records the initial budget, R11D tracks fuel, R9D propagates the first fault, and EAX holds a normal word or zero. Calls check R9D before consuming a result. A private callee reads copies through RBP+48 through RBP+104. The caller owns a fixed 32-byte home area, eight eight-byte argument positions starting at RSP+32 and 128 bytes of slots. Each argument uses its low four bytes. Repeat reuses the first two positions for accumulator and index. No slot survives as a reference across calls.

Each frame saves RBP and allocates 224 bytes, leaving RSP aligned to 16 before calls. At most eight active frames and seven internal return addresses require 1,912 bytes below incoming RSP. RSP stays fixed in each body. The unwind recipe records the push at offset 1 and allocation at offset 8. RBP is only a data base, so unwinding uses RSP. Every frame ends with add rsp,224 then pop rbp and ret. No SIMD registers or other nonvolatile registers are written. COFF has RX .text and read-only .pdata and .xdata. Each function has three ADDR32NB relocations for start, end and the shared unwind record. No host imports are needed.

## Reproduce on Linux x64

    node --test compiler/experimental/typed-slots/*.test.js
    node compiler/experimental/typed-slots/win64-proof.js

The offline command requires GNU binutils with i386pep linker support. It accepts no arguments or external objects. It builds only fixed data in a temporary directory. For the 28 slots, 34 call and 31 repeat rows it derives an independent assembly listing from validated IR identifiers and definition order, assembles with GNU as and checks object and linked text against that reference. GNU ld uses rnslots as a location marker in a test image. The PE is a data specimen and must never be launched as a process.

The checker compares PE function ranges to assembler symbol offsets, checks section permissions, exception directory and unwind bytes, and rejects six mutations per image. The model reads GNU objdump's listing of the matching object. It checks direct targets, alignment, stack restoration and initialized local reads, and compares packed words at fixed and boundary budgets against ir/evaluator.js. This restricted model only implements the instructions and flag dependencies of these fixed listings. It does not load or execute machine code or validate arbitrary binaries.

The tests pin all 93 Linux text bodies via the prior ordered digests. Coverage includes the 27 scalar source modules both before and after optimization. Modeled comparisons are offline evidence only. Windows MSVC linking, real ABI and nonvolatile-register probes, RtlVirtualUnwind and native first-fault and fuel parity remain pending. A future Windows qualification should check the same linked symbol and unwind data before a trusted caller exercises branch capture, nested call faults, count boundaries and step faults.

## Opt-in pair replay on top of #255

The existing compileWindows API retains its one-entry-site limit. compileWindowsPair uses the #252 checked planner and the same Win64 encoder. Up to two static sites across the module are admitted, including unused helpers and untaken arms, checked before optimization and again after. Calls always target earlier functions. The fixed frame gives each nested activation its own outgoing words at rsp+32 and rsp+40. Sequential sites reset both words. No linker, loader or execution is part of the source command.

From a trusted repository root with Node 24, use a binary-safe shell such as cmd.exe or Bash and a fresh output path.

    node compiler/experimental/typed-slots/win64-source.js windows-x64 --two-repeats --optimize < sum.runelle > sum.obj
    node --test compiler/experimental/typed-slots/win64.test.js
    node compiler/experimental/typed-slots/win64-native.js --check-only

The target is explicit even for cross-compilation. Omit --optimize for plain lowering. The check-only command needs no assembler and executes no emitted code. Its ordered digest pins name, source SHA-256, object SHA-256, independent function offsets and packed word trace SHA-256 for all 112 cases. These were derived from the offline pass with GNU binutils 2.44 on Linux.

    node compiler/experimental/typed-slots/win64-proof.js
    node compiler/experimental/typed-slots/win64-proof.js --pairs

The first log preserves the 93 original objects and cross-links. The second checks all 68 ordinary and optimized historical scalar cases plus 44 two-site cases from #252. It compares two deterministic GNU links per object and checks 70 budgets per case against the typed evaluator. Two-site observations are translated back to the frozen V8, Rust and Linux format. Cross-linked images are data only. Their entry is a function expecting a caller, not a Windows process startup stub.

For native replay use a trusted Windows x64 checkout, Node 24 and the x64 Native Tools Command Prompt for Visual Studio 2022.

    node compiler/experimental/typed-slots/win64-native.js

This fixed test first checks all pins. It compiles one trusted C caller, links each checked CLI object twice with MSVC in a private directory, compares both PEs and checks the exact code, exception ranges and unwind recipe before launching the local probe. It requires each 560-byte stdout record to match 70 packed Win64 results. The final success line reports 112 images and 7,840 observations. Neither the CRT nor the linker is independently authenticated. A real Windows pass is required for a native claim. Explicit register-canary tests and RtlVirtualUnwind remain separate. No external images or additional arguments are accepted.

## Native evidence and review order

The earlier offline limitations above describe the initial proof. The [Windows replay](https://github.com/Yuuzulight/Runelle/actions/runs/52662882991) at e5051a4421e3e0099ce14fa828e235ee5fdcf432 ran on windows-2022 with Node 24.24.0 and MSVC 14.44.35207. All 112 pairs of links reproduced within that toolchain. The 7,840 native observations matched, including all 44 two-site cases and their prior reference traces. This does not establish whole-PE reproducibility across tool versions.

Preserve #219 → #244 → #250 → #252 → #255, followed by e5051a4 for the Win64 source command and 74fee5a for the ABI probes. The latter adds tests and workflow selection only. The live compiler, direct Linux and Wasm paths, optimizer and ordinary command remain unchanged. The Windows cross-compiler reads checked source and emits COFF only. The separate trusted replay commands never take binary inputs.

### Preserved registers and unwind metadata

    node compiler/experimental/typed-slots/win64-abi.js --check-only
    node compiler/experimental/typed-slots/win64-abi.js

The first command is portable and only recompiles pinned sources. The second needs the x64 Native Tools Command Prompt with ml64, cl, link, the Windows SDK and Node 24. The 24 cases in win64-abi-pins.json are a subset of the original 112. Each row records name, COFF digest, frame offsets from the independent GNU assembly and the original native 560-byte stdout digest. Cases include mixed Bool and Int calls, sequential and nested repeats, zero iterations, last-unit success, exhaustion, invalid count, overflow and division.

Before launching each fixed probe, verify the object pin, instruction boundaries, complete linked typed code, function table and unwind recipe. The generated ml64 caller saves the host state, sets distinct values in RBX, RBP, RSI, RDI, R12–R15 and all 128 bits of XMM6–XMM15, and captures them after rnslots returns. It reserves 32 bytes of home space and records RSP immediately before and after the call. Both must be identical and 16-byte aligned. CALL pushes eight bytes. Each pinned typed frame pushes RBP and subtracts 224, restoring alignment before any internal CALL. Internal alignment follows from the verified instruction sequence and model. The dynamic readings are at the public call boundary.

For each linked frame the C harness calls RtlLookupFunctionEntry and RtlVirtualUnwind using real instruction addresses and controlled stack-local contexts at offsets 0, 1, 8, 16, end−9, end−2 and end−1. These cover entry, partial and complete prologue, body and epilogue. Each case checks recovery of caller RIP, RSP and RBP. This is virtual unwinding with synthetic contexts. It does not exercise exception dispatch, stack walking through a live fault, debugger behavior or asynchronous interruption. Arithmetic faults return normal packed status records.

The [focused Windows job](https://github.com/Yuuzulight/Runelle/actions/runs/52663471897/job/162977261059) at 74fee5a0b135b97ee3f2589daffb8a25f746e6ad passed all 1,680 native canary calls and 476 virtual unwinds across 68 linked frames. All 24 output hashes reproduced the original job. This was a separate probe using the same object bytes, with no compiler change.
