# Experimental packed Wasm Bytes V1 diagnostic

This **opt-in, development-only** API extends the Rust-only [Bytes V1 experiment](BYTES_V1_EXPERIMENT.md) with a bounded, deliberately not stable Wasm calling convention. It does not extend the ordinary scalar Wasm entry, CLI, direct COFF emitter, proof/replay or host-job APIs. It is not a general memory, buffer, pointer, FFI or streaming ABI. No aggregate/results beyond the same Int32/Bool scalar subset.

## Transport

`require('./compiler/bytes-wasm-v1').emitPackedWasmBytesV1(source)` performs exactly the existing experimental checked source validation and returns frozen `{ rust,resultType }`. The generated Rust module retains the safe Rust-only function and adds a single Wasm function export:

```
execute_bytes_packed_v1(len:i32, word0:i32, …, word63:i32) -> i64
```

- 64 signed i32 words, interpreted as 4 little-endian unsigned bytes each, represent at most 256 bytes. The exact bit pattern, including words with high bit set, is preserved. The 65 scalar arguments are intentional for this tiny qualification exercise, not a recommendation for production throughput.
- Length 0 through 256: exactly that many initial bytes are input. Every padding byte after length must be zero.
- Length -1 with all 64 words zero: missing input. The safe Rust function receives None and produces the existing MissingInput language fault.
- Every other length (including 257), missing input with a nonzero word, or any nonzero padding byte is a malformed **transport frame**, not a Runelle language result. Such a frame returns i64::MIN (-9223372036854775808); this cannot collide with signed Int32 results or the existing Bytes V1 sentinels.
- The export reconstructs a fresh local fixed 256-byte buffer via safe Rust array/slice operations. After checking canonical framing, it calls the safe Rust Bytes V1 function, which copies the slice to its own fresh snapshot and reinitializes the shared fuel counter. There is no raw caller pointer, writable global input arena, unsafe Rust, ambient I/O, or additional host operation. The actual Wasm module is required to have no imports. Rust may export its normal memory/metadata; the transport neither accepts nor relies on a caller-supplied address into it.

## Typed host API

`preparePackedWasmBytesV1(source,input)` uses the same source-first parsing/validation and immutable bounded JS snapshot helper from Rust Bytes V1. It returns frozen `{rust,resultType,args}`, where args is a frozen 65-element array to pass to the actual validated export. InputType/MissingInput/InputLimit checks occur before framing; **oversized JS input is InputLimit**, not the malformed framing sentinel. Missing-input framing is exposed only as a raw diagnostic control. User-provided arguments must use preparation instead of passing arbitrary JS values to the raw Wasm function and depending on JS Wasm numeric coercion. Preparation does not compile or instantiate code.

`decodePackedWasmBytesV1(raw,resultType)` rejects the distinct malformed transport sentinel as a protocol Error and otherwise delegates to the exact strict Bytes V1 decoder. Booleans are not approximated from arbitrary values; known language faults preserve their exact codes, and other malformed output is rejected.

The underlying language behavior is unchanged: immutable bytes, byte bounds after index evaluation, signed checked arithmetic, selected-only lazy arms, left-to-right effects/fault order, seed evaluated even for repeat count zero, exact shared 10,000 expression-visit fuel including input node, and fresh budget on every invocation.

## Qualification

`node --test compiler/bytes-wasm-v1.test.js` checks framing/snapshot/decoder behavior, source and existing scalar rejection gates, deterministic emitter and literal interpreter expectations, then compiles six small synthetic scalar modules using the existing CI Rust wasm32-unknown-unknown target. It verifies the actual import/export tables (no imports, no ordinary no-arg execute function, only the distinct packed function), same-instance repeated calls with changed lengths/data and after language or protocol faults, high-bit signed words and four-byte boundaries, canonical zero padding and malformed control frames, exact fuel boundaries, byte bounds/first-fault/lazy/zero-repeat behavior, and a Mana PCM16-shaped scalar scan. Rust/Wasm compilation is mandatory in CI; outside CI the Rust group explicitly skips only when rustc is absent. The previous Rust-only and ordinary no-arg scalar parity suites are unchanged.

This demonstrates correctness with synthetic data. It is not a performance claim, production Mana integration, public stable memory ABI, or qualification of the general BGRA aggregate result path.
