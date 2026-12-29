# Experimental bounded flat aggregate Bytes V1 (Rust only)

This is a separate opt-in **development** profile. It does not change the scalar interpreter API, ordinary native/Wasm compiler, Rust-only scalar Bytes V1, packed scalar Wasm experiment, CLI, proof/replay, installer or host-job paths. It is not a stable language feature or C/memory ABI.

## Checked source and bounded schema

The source uses the existing `program input Bytes` or `system input Bytes` syntax and ordinary nominal declaration grammar. The root must be a named record or tagged enum. This experiment accepts at most eight declared nominal types, each flat struct (1..8 Int/Bool fields) or enum (1..8 variants). A variant is empty, contains one scalar, or contains one previously declared flat struct. No recursive/nested aggregate layouts, arbitrary arrays/collections, strings, modules, constants, generics, traits, wards, contracts or host operations are supported. Every declaration, dead arm and unused function is validated and unsupported operations fail closed.

Constructor, field, scalar checked arithmetic, calls, `if`, bounded `repeat`, and Int/Bool/nominal parameter expressions are supported. All ordinary typed parameters/results must be scalar or admitted nominal types. A private function parameter may also have type Bytes, but the only Bytes-valued nodes can be `input()` or a Bytes parameter reference. Bytes results, fields, Bytes-valued `if`/`repeat`, arbitrary buffer operations, enum match and heap/pointer operations are intentionally not implemented.

Generated Rust uses numbered fixed struct/enum types and field positions; it does not embed untrusted source names in Rust code. Internal aggregate values are copy-by-value, Rust `&Snapshot` arguments are private immutable borrows, not user-provided pointers. No foreign Rust layout is serialized. The trusted entry is a safe Rust function `pub fn execute_aggregate_bytes_v1(input: Option<&[u8]>) -> [i64;12]`. It validates length then copies to the same fresh fixed 256-byte stack snapshot and shared 10,000 expression-visit fuel model for each invocation. No host calls, ambient I/O, runtime heap structure, unsafe Rust or automatic interpreter fallback. Each receiver, parameter, input, constructor, field, call and repeat callback still pays its own expression visit; conditions evaluate only the selected arm, other children left-to-right, repeat count and seed before count validity, and byte bounds after receiver and index evaluation. Arithmetic preserves checked signed Int32 semantics and first faults.

## Explicit API and detached result

In a full checkout, `require('./compiler/bytes-aggregate-v1')` exposes:

- `emitAggregateBytesV1(source,expectedType)`: default record-only detached-result profile.
- `emitAggregateEnumBytesV1(source,expectedType)`: explicit opt-in for enum detachment, matching the existing interpreter's enum API.
- `prepareAggregateBytesV1(source,input,expectedType)` and `prepareAggregateEnumBytesV1(source,input,expectedType)`: same compile+schema validation followed by the original checked interpreter input snapshot helper. Mandatory non-shared Uint8Array/Buffer ≤256 bytes; MissingInput, InputType, InputLimit and subview-copy behavior retained. Return adds a frozen copied bytes array, suitable for a trusted test/embedding. Does not compile or invoke the executable.

Each emit returns frozen `{rust,resultType,decode}`; decode is bound to the **private source-derived validated schema**, not a caller-selected field layout. Expected type and detached schema validation happen before input validation/evaluation. The standard interpreter detach helper checks schema at prepare time and reconstructs results at decode time. A successful execution is detached in the original declared order into frozen null-prototype records or enums. Bool is canonical; ResultSize is checked on successful output, not preemptively before runtime faults. JS array mutation cannot alter the returned detached values. Decode expects trusted transport data (not arbitrary executable JS objects or a JS sandbox).

## Fixed internal diagnostic envelope, version 1

Twelve i64 words: `[version,status,tag,count,slot0,...,slot7]`. The Rust array is just an internal diagnostic return value, not a Runelle source array or portable C ABI.

- Version exactly 1.
- Status 0: success. Struct roots use tag -1 and count equal to declared field count. Enum roots use the declared zero-based variant index; count is 0 for no payload, 1 for a scalar, or the flat payload record's field count. Payload scalar order is the declared field order. Int must be sign-extended signed Int32 and Bool exactly 0/1. All unused slots must be zero.
- Status 1..6: Overflow, Division, Limit, Bounds, MissingInput, InputLimit respectively, tag -1, count0, all slots zero. InputType is checked before calling Rust, since the safe Option/slice type cannot represent a wrong host input type.
- Other framing is a protocol Error, not a language result. Decoder requires an ordinary array with exactly twelve own BigInt data slots; it rejects sparse/accessor/extra/non-BigInt data, unknown version/status, invalid tag/count, noncanonical padding, wrong signed range or Bool. It does not coerce protocol numbers or return a partial object.

For the exact Sylphira-shaped source (see #87), `PixelResult.Converted(Bgra(b,g,r,a))` encodes tag1/count4 in B,G,R,A order; `PixelResult.InvalidLength()` encodes tag0/count0, not a zero or truncated pixel. Output values are the same semantic Int fields, not a packed byte array, and the original alpha is retained.

## Qualification

`node --test compiler/bytes-aggregate-v1.test.js` covers the pinned source-derived RGBA/straight-alpha premultiplication fixture (synthetic only) and generic records/enums (scalar and flat-record payloads), snapshot/protocol/schema faults, exact aggregate 10,000 fuel boundaries, selected branches, private Bytes parameters, checked indexing, constructor argument fault order and zero-repeat seed evaluation. Old scalar/compiler/proof gates and unsupported profile controls are retained.

The mandatory CI Rust group compiles a single bounded synthetic test executable. It checks exact wire and detached results on representative and fault fixtures; a separate independent wide-integer oracle inside that harness verifies all 65,536 channel/alpha pairs across 22,016 dynamic RGBA pixels (three channels combined as in #87, not three independent exhaustive sets). No per-pixel shell invocations or output dumps. Outside CI, if rustc is absent, the host and interpreter checks still execute and the Rust group explicitly skips.

This qualification is not a native performance claim, GPU/renderer/PNG/real image integration, transferable memory ABI or production migration. Wasm aggregate output, COFF/direct native/CLI support, general arrays/records, and any stable ABI require a separate review.
