# Experimental Rust-only scalar Bytes V1

This is an opt-in **development** API. It is not a stable Runelle source profile, public C ABI, installer component, CLI command, direct native emitter, Wasm module, or proof/replay capability. Existing scalar compiler entry points still reject every Bytes-input program, including unused or dead Bytes expressions. Existing interpreter behavior is unchanged.

## Entry and checked subset

Use `require('./compiler/bytes-v1')` in a full checkout. The only new compiled entry uses the existing `program input Bytes` or `system input Bytes` syntax. It accepts the checked scalar Int32/Bool subset with `length(input())` and `byte(input(), index)`. Every input expression must be the immediate first operand of one of those operations, even in an unreachable arm or an unused function. All declared function params and result types are Int or Bool. Bytes-valued parameters, returns, and expressions beyond that direct read form are deliberately unsupported. Modules, constants, aggregates, collections, generics, traits, strings, contracts, wards and other unsupported source/effects remain outside the experiment. No new grammar is introduced.

Example:

```runelle
system input Bytes
art first()->Int {
  return if lt(0,length(input())) { byte(input(),0) } else { 0 }
}
return invoke first()
```

`emitPureBytesV1(source)` checks the source and returns a frozen record `{ rust, resultType }`. The generated Rust is a module, not an executable; it exports a safe Rust-language function `pub fn execute_bytes_v1(input: Option<&[u8]>) -> i64`. It has no raw pointer parameter, no `extern "C"`, no global snapshot, no I/O, no host operations, no unsafe Rust and no automatic fallback to the interpreter. A trusted Rust caller compiles it, supplies the checked immutable slice (or `None`) and interprets the scalar result. Each invocation has its own 256-byte stack-owned array, validated length, fixed-size copy and fresh fuel. Neither the slice nor internal snapshot can escape a scalar result.

`prepareBytesScalarV1(source,input)` is a checked JS-host preparation API returning frozen `{ rust, resultType, bytes }`: source parsing/typechecking and profile validation precede input checking; the original interpreter snapshot helper validates a non-shared `Uint8Array` (including Buffer), rejects a missing value, wrong type or oversized input, and only copies the view's internal bytes. A separate frozen array of those copied bytes is suitable for a trusted embedding or synthetic test fixture. It does not call Rust or a subprocess. It is not a compiler installer or FFI transport. Do not treat a preparation object as an authoritative runtime result. A caller must transport the copied bytes, not the original mutable view, to the safe Rust function.

## Evaluation semantics

Each invocation validates input before evaluating any root node. Input cap is 256 bytes, including zero. Calling the safe Rust function with `None` yields MissingInput; a slice longer than 256 yields InputLimit. InputType is checked by the JS preparation layer because a safe Rust slice argument itself has a valid byte type. This matches source-before-input diagnostic ordering at the high-level API.

A Bytes node is fused only after verifying direct-child shape, but its **own** fuel visit remains charged. Every visited expression consumes one unit of the shared 10,000 budget, including calls, arguments, input, byte index, and each repeat callback. Conditions evaluate only the selected arm; other arguments evaluate left-to-right. Byte bounds are checked after the index evaluation, so an index Division or Limit can occur before Bounds. Read values are unsigned 0–255. Repeat count and seed evaluate before the count's range check, and accumulator/index behavior matches the interpreter. All arithmetic is checked signed Int32; no speculative guards or unbounded effects are introduced.

## Result envelope (new entry, not legacy execute())

`decodeBytesScalarV1(raw,resultType)` requires a BigInt and the checked root type `Int` or `Bool`. Signed Int32 values (including both extrema) return JS numbers; Bool permits only 0/1. The following reserved positive i64 values encode known runtime faults:

| Raw i64 | Fault |
| ---: | --- |
| 2147483648 | Overflow |
| 2147483649 | Division |
| 2147483650 | Limit |
| 2147483651 | Bounds |
| 2147483652 | MissingInput |
| 2147483653 | InputLimit |

All other out-of-range/malformed values are protocol errors, not approximated or silently coerced. InputType has no raw Rust sentinel; it is a pre-invocation JS fault. The separate existing no-arg scalar `execute()` contract and its three fault encodings do not change.

## Qualification

`node --test compiler/bytes-v1.test.js` checks host snapshot and strict decoder behavior, interpreter differential expectations, unsupported-profile controls and old scalar/proof/compiler gates. The Rust qualification group compiles a **single** synthetic test binary containing multiple byte kernels, exercises fresh repeated inputs, known literal boundary expectations, exact fault order, input validation, 10k fuel boundaries, and the shape of Mana's bounded PCM16 silence scan. It is a correctness test, not a native speed benchmark or proof of integration with Mana. Rust compilation/execution is mandatory in CI; a local environment without Rust runs the first two groups and explicitly skips the Rust group. The test uses the existing Rust toolchain, no network install.

Current limitations: no aggregate/array outputs (the BGRA fixture requires additional ABI work), no streaming, no raw caller-supplied pointer, no Wasm export or direct COFF compiler support. Later stages need separate safety and differential qualification. The existing proof/replay path remains unavailable for Bytes. Do not load a Rust artifact or invoke a compiler with an untrusted host adapter as if it were a sandbox.
