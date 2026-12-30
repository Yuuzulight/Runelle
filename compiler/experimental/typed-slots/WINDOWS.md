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
