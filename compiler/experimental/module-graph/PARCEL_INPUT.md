# Parcel snapshot acceptance gate

The unchanged readings program runs in the interpreter. Neither checked
compiler profile currently accepts the whole graph. Stop before emission.
Keep the [standalone input boundary](INPUT_BOUNDARY.md) and the
[scalar callable](../module-call/README.md) unchanged.

## Reproduce the checks

From the checkout root on Linux x64 with Node 24 run the synthetic controls.

    node --test compiler/experimental/module-graph/parcel-check.test.js

For the private parcel archive with SHA-256
`5f6924daecb44fcc04ac1b7844d3c223f830d5df48c79f04c305f67a82543c88`,
supply the four exact UTF-8 strings from the verified readings graph to
the in-memory check. Preserve trailing newlines. The check pins the files
individually and exercises both library orders. Package verification and
resolution remain upstream.

```js
const {checkParcel} = require('./compiler/experimental/module-graph/parcel-check');
checkParcel(readingsMain, [outbound, returns, tariff]);
```

The result is `{interpreterCases:1025, compiled:false}`. There are 257 lengths
filled with 255 and 768 single-position substitutions in [13,34,7], including
repeated vectors. The sample costs 1025 cents. Count and price are independent.
At length three the profiler records three reads and 64 visits, leaving 9936.
All other admitted lengths return -1 after six visits with no byte reads.
Check one-under, exact and one-over costs, zero and 10000. The existing
private form frame serves only as a second snapshot ownership check. It
cannot be passed directly to packed Wasm.

## Exact incompatibility

* At #357, both Module16 targets and the scalar binder refuse the declaration
  with UnsupportedBytes on line 1. The single-unit Bytes V1 parser reports
  UnsupportedModules. ModuleInput1 reports ModuleFoldProfile for this graph.
* In a separate checkout of #336 at `367b1abadccc09641283e0341c3ce0230d34cdd5`,
  apply the retained helpers at `3d5b540ea41b7bbecb6edf1f2d822d8ea205b22f`
  and direct Wasm at `74a3dfad6b160c70427666158678515471c4cc3f` using their
  private replay instructions. Archive SHA-256 values in that order are
  `5237a86278182a82842a13156f5dea2ca2b6868408030de3cd6d93c39edf446d`
  and `82cd4ef08da9b5a56b8a13d324c252e6cde5b2576c856a24991f420cabb44d35`.
  The 24 retained tests passed. On the same four strings the following
  separate refusal check passed for both orders at all six budgets.

```js
const assert = require('node:assert/strict');
const {compilePacked} = require('./compiler/experimental/typed-wasm');
for (const units of [[outbound, returns, tariff], [tariff, returns, outbound]])
  for (const fuel of [0,5,6,63,64,10000])
    assert.throws(()=>compilePacked(readingsMain,units,'wasm32-unknown-unknown',fuel),
      e=>e.detail?.code==='UnsupportedConstants' &&
        e.detail.module==='Tariff' && e.detail.line===2);
```

The direct snapshot planner calls parseBytesHelpers. Its bytesHelpers mode
allows the input declaration but fails the constant guard in parseUnit before
planning Tariff. The constants mode in #357 accepts unit-private Int and
Bool constants but excludes input. The checked interpreter tree has five
frames with 17, 4, 4, 5 and 7 static expression nodes respectively for entry,
ship, collect, grams and weightFee. That fits the direct profile's eight
frames and 32 values per frame on paper. No compiled size or execution result
can be inferred from these counts.

## Required next change

The helper owner needs a separate opt-in checked parser and planner path
combining the existing private constant declarations with the helper
linker's snapshot restrictions. Preserve both old refusals. Resolve private
constants in their own unit, retain the two base values 225 and 120 and a
single shared Tariff function object, and validate the full graph before
lowering. Charge each constant reference once. Retain all packed limits
including eight frames and the 10000 fuel ceiling. Never rewrite sources
or pass the three bytes as scalar parameters.

After source acceptance, validate input before any visit with snapshotInput.
Missing gives MissingInput, non-Uint8Array, shared or detached gives InputType
and an ordinary 257-byte view gives InputLimit. Use only the owned 0–256 byte
snapshot for all calls. Reuse the private packed V1 length and 64 little-endian
words. At the raw frame boundary -1 with zero words gives MissingInput
(2147483652), illegal length or nonzero padding gives signed i64 minimum.
Preserve charge-before-children, left-to-right faults and selected-arm reads.
Require direct Wasm parity against the above vectors, fuel cuts, competing
faults and mutation controls before claiming execution. Linux native, OS input,
and package-to-executable delivery remain unqualified.
