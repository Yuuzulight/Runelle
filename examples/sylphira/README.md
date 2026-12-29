# Sylphira-derived RGBA → premultiplied BGRA feasibility

A synthetic, test-only example for the existing Runelle pure interpreter,
based on [Sylphira's pinned sprite conversion](https://github.com/Yuuzulight/Sylphira/blob/d33e271fa3a53dfa8272f48aa82e934ead5e7ed9/crates/sylphira/src/sprite.rs#L91-L98).
No source code, decoder, renderer or production integration in Sylphira or
Mana is changed. Inputs are four raw, already-decoded unsigned bytes in
RGBA order with straight alpha. The example is not a PNG parser.

- Exact color conversion: integer `(color * alpha + 127) / 255`, truncating
  division for rounding, then reorder B, G, R; alpha is unchanged. All
  intermediates fit checked Int32 (largest multiplication 65,025;
  largest addition 65,152). Neither signed wrap nor saturation is used.
- Exactly four bytes are required. The nominal result is
  `PixelResult.Converted(Bgra(b,g,r,a))`. Every other length 0..256 returns
  `PixelResult.InvalidLength` without reading bytes; >256 preserves
  `InputLimit`, missing/unsupported inputs keep their API diagnostics.
  Failure exposes no partial pixel.
- Consume using the documented opt-in detached enum API, not the scalar
  CLI: `runEnumResult(source, Buffer.from([1,128,255,128]), "PixelResult")`
  returns frozen, null-prototype
  `{ tag: "Converted", value: { b:128, g:64, r:1, a:128 } }`.
  The output is a typed detached JS object, not a packed byte buffer or
  zero-copy foreign ABI.
- Aggregate profiler roots are unsupported. An additional test-local
  scalar projection evaluates the same conversion once, then selects
  the blue field (3 added evaluation nodes) or returns −1 (2 added).
  It uses exactly 56 or 10 fuel units and four or zero byte reads,
  respectively. Ordinary aggregate evaluation therefore costs 53 or
  8 units; the test proves the actual 10,000-unit aggregate limit by
  adding an identity repeat (2 nodes + 1 per iteration), testing
  9,945 or 9,990 steps success and one more step `Limit`. No fuel
  override or compiler change is needed.
- The independent BigInt oracle covers all **65,536 distinct**
  channel/alpha pairs across 22,016 dynamic RGBA pixels (three adjacent
  channel values batched at each alpha; last triplet repeats 255). This
  is not a separate exhaustive set at all three channel positions.
  A further 7 fixed + 100 edge/permutation + 128 seeded pixels test
  reordering and alpha passthrough, and length/bounds/frozen result
  tests check the host contract. No private imagery is used.

Run from the repository root:

```sh
node --test sylphira-pixel.test.js
```

Pure scalar run, proof/replay and native/IR emitters still reject the
aggregate root with `ScalarRoot`. The diagnostic scalar projection
retains `UnsupportedBytes`. The example does not establish compiled
buffer output, native interop, image decoding or GPU performance, frame
latency or an advantage over Rust/C. Those require qualified bulk
storage/ABI and independent measurements later.
