# Experimental numeric_v1 interpreter prototype

Base [Yuuzulight/Runelle main fc568f752a98d31c1ed78c643219c28623324f89](https://github.com/Yuuzulight/Runelle/tree/fc568f752a98d31c1ed78c643219c28623324f89). Line references in the evidence section use that tree. This prototype builds on [draft #99](https://github.com/Yuuzulight/Runelle/pull/99) at ca955b3427d875c8a94be55ebd4f863e1b59d0f3.

Only the classic Node pure interpreter accepts this experimental spelling. Save the example as offset.runelle and run `node cli.js check offset.runelle` then `node cli.js run offset.runelle`. Function parameters are local bindings. No new statement syntax is introduced. The scalar parser, optimizer, profiler and aggregate APIs reject the marked profile even when it uses only Int. Float64 and the native boundary below remain proposals.

**First release gate** — allow checked signed Int64 intermediates in explicitly opted-in, classic pure programs on Node. Keep all external results Int or Bool. This lets a caller compute a difference above 2^53 exactly and return a checked small quantity. It avoids changing CLI JSON, the scalar ABI, module exports or the verifier. The example prints 1.

```runelle
program numeric_v1
fn offset(x:Int64)->Int64 { return add64(x,i64(-9007199254740992)) }
return narrow64(offset(i64(9007199254740993)))
```

## Evidence at base

* cli.js:433–454 dispatches program/system through pure.parse or pure.run. The separate job checker has legacy names for Elysia, Aether and Sylphira in runelle/check.js:3–13. Those names load no adapters. Treat Mana orchestration, Elysia byte counts, Aether element counts and Sylphira sample offsets as **possible** consumers of exact counts. None supplies authorization or a verified external interface here. Aether stays paused per README.md:55.
* runelle/modules.js:9–60 links pure units via strings.tokenizePure and parseUnit. runelle/check.js:23–32 limits source to 8192 JS code units and splits a minus from digits. runelle/pure.js:8–14,41–53,100–104,314–367,425–454,508–584 checks types as it parses. Ordinary decimal literals use Number and Int32 Range checks. Calls require exact argument types. Int and Bool are the default scalar roots. String has a separate opt-in. Int64 in an unqualified type position does not select a primitive.
* runelle/pure.js:606–625,678–731 charges 10,000 visits per evaluation, pre-order, evaluating arguments left to right and only one if branch. Int arithmetic checks both bounds before the final 32-bit coercion. Division truncates toward zero, with Division on zero and Overflow for MIN/-1. Bool uses 0/1 internally and a Boolean at run exit.
* runelle/pure.js:362–367,584–603,708–732 and bytes.test.js restrict input Bytes to a copied non-shared Uint8Array view of at most 256 bytes. MissingInput, UnexpectedInput, InputType, InputLimit and Bounds are distinct. Bytes cannot escape as a scalar root. parseScalar rejects input units with UnsupportedBytes. The ABI helper caps in runelle/abi/marshal.js:13–15 and contract.js:20–31 (64 KiB default buffer, 1 MiB ceiling, 128 KiB default call) grant no additional pure input capacity.
* runelle/types/primitives.js:25–65,92–96,170–188,236–257 and arithmetic.js:14–41,78–142 already have fixed-width descriptors, checked BigInt operations and float policies. The lower bound maps to Underflow in this library. runelle/abi/contract.js defines a JS plan and calls a supplied JS implementation, with scratch charging, alias checks, detached outputs and cleanup. It does not bind native symbols. Its FFI_ERROR_CODES in targets.js are a distinct namespace from ABI_AND_INTEROP.md §4.

## Test first

From repository root on Node 24, run:

```sh
node drafts/numeric-v1/check.cjs
RN_STATIC_C=1 node drafts/numeric-v1/check.cjs
node --test bytes.test.js tests/m8-types.test.js tests/m11-abi.test.js
node --test drafts/numeric-v1/interpreter.test.js
```

The first command checks hand-derived decimal and little-endian goldens against public library exports and invokes the real CLI in JSON mode. The second adds Clang C11 static assertions on three triples. The existing M11 suite needs Clang and runs its native round trip only on Apple arm64. The final command runs interpreter, boundary and CLI tests under normal Node test discovery. The #99 `--candidate` command now runs by default, preserving the legacy controls. Its header rejection cases remain reproducible on #99. The arithmetic oracle uses independent signed-width round trips and cancellation cases to detect intermediate overflow even when a later operation would hide it.

## Acceptance criteria

1. Freeze the candidate corpus before implementation. Also test leading zeros, 20-digit magnitudes, invalid literal grammar, argument order with Division first, unused ill-typed branches, unmarked identifier collisions, depth 32/33 and height 64/65. Check text and JSON exit code, fault code and line. Require zero policy calls and no host imports.
2. Recognize numeric_v1 immediately after program only. Reserve Int64, i64, widen64, add64 and narrow64 locally. Reject unknown numeric versions and combinations with input, strings, imports, constants, data, generics, traits, contracts or jobs. Leave system, module and unmarked programs untouched. Reject the marker in aggregate result paths and in parseScalar with UnsupportedNumericV1 before lowering, even when unused. Add denial tests for verify, replay, Rust emission and direct lowering.
3. Add a typed literal i64(optional minus and 1–19 decimal digits). Reject longer digit strings with Range before BigInt conversion. Allow leading zeros within that cap. Parse the sign together with the magnitude, accepting −2^63 through 2^63−1. Ordinary literals still obey Int32. Require widen64(Int) → Int64, add64(Int64,Int64) → Int64 and narrow64(Int64) → Int. Allow exact local parameter, return, if and repeat seed types. No implicit conversion, Bool cast, comparison overload, BigInt JSON or Int64 root. Wrong type/arity gives Type. Invalid root gives ScalarRoot.
4. Evaluate distinct nodes before the existing Int coercion. Each visit costs one including an i64 literal. Operands run once in source order. No folding away faults or fuel. A repeat with identity body inside narrow64 costs four plus count, so 9996 succeeds and 9997 faults Limit. Check every addition and narrowing before conversion. Normalize both out-of-range directions to Overflow in this source profile only. No wrapping, saturation, allocation proportional to numeric value or new effects. Future signed division guards zero then MIN/-1 before truncation. Leave unsigned arithmetic for a separately tested profile.
5. Before promoting any backend, compare result, first fault and fuel against an independent bounded mathematical model using arbitrary-precision integers and explicit signed limits. Use fixed expected vectors in check.cjs as seeds. Cover both extrema ±1, 2^31 and 2^53 neighborhoods, nested calls, skipped faults and exact exhaustion. Mutations that coerce to Number, wrap or evaluate both branches must fail. The interpreter tests cover the source profile. Compiled parity remains unverified.

## Follow-on Float64 gate

Use a separate opt-in after the integer gate. Start with exact Int64 ↔ Float64 conversions and typed binary64 add. Require integer round-trip on conversion to float (2^53 succeeds, 2^53+1 gives Precision). Reject fractional float-to-int as Precision, integral out-of-range as Overflow. Reject NaN inputs/results as FloatNaN and either infinity as FloatInfinity. Normalize −0 to +0 at ingress and after each operation. Require round-to-nearest ties-to-even, gradual underflow, no fast math, contraction or extended intermediates. Future division by either zero gives Division before execution. Defer decimal float syntax, Float32 and transcendentals. Cross-check bit patterns with independently rounded exact rationals, including halfway neighbors, minimum subnormal, maximum finite, signed zeros and multiple NaN payloads. Do not use the same JS implementation as the only reference.

## Proposed native boundary after scalar parity

ABI_AND_INTEROP.md §§1,2,4 and compiler/pure.js:29–41 reserve 2147483648–2147483650 for legacy faults. All three are legal Int64 data. Preserve execute(void), old status records and error numbers. Introduce a distinct fixed generated symbol per signature, initially rn_add_i64_v1(int64_t a, int64_t b), returning RnResultV1 by value. This leaf is a pure checked operation on already evaluated operands. The caller meters the source node once before evaluating its children. It is not a program entry point and never receives fuel, handles, pointers, callbacks or arbitrary symbol names.

| Byte offset | Field | Contract |
| --- | --- | --- |
| 0 | uint32_t version | exactly 1 |
| 4 | uint32_t status | 0 success, 1 Overflow for this leaf |
| 8 | uint64_t bits | two’s-complement result, zero on fault |

Size 16, alignment 8, little-endian fixtures. Reject unknown versions, status values or nonzero fault payload as Protocol before interpreting bits. No sentinel decoding or raw FFI errno forwarding. Future Float64 symbols need a distinct signature, specified fault table and validated finite bits. Use checked operations without signed C overflow. Caller owns copies, no shared state, retention, mutable aliases, reentry, exceptions or unwinding across the boundary. Require an explicit known target and matching symbol/version before dispatch. Avoid getHostTargetTriple's Darwin fallback. Decline dynamic loading, arbitrary FFI, driver work and byte/pointer transfer.

| Path | Current evidence | Gate after Node |
| --- | --- | --- |
| Node pure | runelle/pure.js, CLI above | First milestone only |
| Proof / replay | runelle/verify.js:26 and replay.js:98 use parseScalar | Reject until width-aware domains and new proof version exist |
| Scalar and typed IR | compiler/scalar.js:6–50 and ir/schema.js:15 constrain Int/Bool | Version types, literals and opcodes together. Reject malformed IR and preserve checked traps and fuel through optimization |
| Rust pure / Wasm | compiler/pure.js emits i32 and compiler/verify-pure.js drives parity | Use checked i64 and explicit conversion. Test Wasm overflow guards and exact host values. wasm32-unknown-unknown layout alone grants no struct-call support. Require a separate tested multi-value bridge or decline |
| Linux x86_64-unknown-linux-gnu | runelle/abi/targets.js and layout.js model SysV | C caller/callee probe with rdi/rsi and rax/rdx, 16-byte call alignment, saved registers, no red-zone assumption |
| arm64-apple-darwin | Same JS model, Darwin PCS | Native x0/x1 arguments and return probe, preserve x18 reservation, saved registers and 16-byte SP alignment |
| Windows x64 | compiler/native.js:10–13 and x64.js:41–63 use private scalar frames. No MSVC triple in targets.js | Decline. Require separate LLP64, shadow space and indirect return tests before support |
| Job AOT / Wasm, bootstrap and other front ends | compiler/aot.js uses check, compiler/wasm.js uses emitRust. No parity established | No new job permissions or fallback. Require explicit rejection and independent fixtures before enabling |

Require native tests in both directions on each advertised target with independently authored C declarations, size/offset assertions, register and stack checks, extrema, sentinel collisions, malformed returns and repeated calls. Cross-target syntax checks cannot establish calling convention behavior. Keep every backend disabled until its own gate passes. No changes to active branches, public schemas or existing CI are needed for this draft.
