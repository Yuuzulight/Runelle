# Mana-derived pure PCM16 chunk feasibility fixture

This is a synthetic, test-only example of the existing Runelle pure
interpreter. It is derived from the *inner sample scan* of
[Mana PCM16 guard](https://github.com/Yuuzulight/Mana/blob/1073c9f455085d68dda9c6ab02a371c5208cfbaa/node-bot/ai/whisper-guards.js#L7-L38).
The host must validate the audio container first. This code does not parse
RIFF/WAV, validate sample rate or channel layout, decode or resample speech,
or invoke a model. It must never replace the full production silence gate.

- Input: already-validated raw little-endian signed PCM16 bytes, 2..256
  bytes inclusive, even length. Return true only if every sample is
  within one quantization step of zero (−1, 0, +1).
- Empty or odd payload returns false before any byte reads. The embedding
  API rejects oversized payloads (>256) with its existing `InputLimit`,
  not a boolean verdict. Missing or unsupported inputs retain their
  normal API diagnostics. No limit or parser has been changed.
- Decode each sample with its high byte as the sign bit. The two signed
  branches use ordinary checked Int32 arithmetic without implicit
  conversion or wrapping. The largest unsigned intermediate is 65,535.
- A Bool repeat accumulator skips further byte reads after the first
  non-silent sample but remaining repeat iterations still cost fuel.
  With the 10,000-unit interpreter budget, the worst-case 128 signed
  negative quiet samples use exactly 4,372 units (20 root/validation units,
  128 × 34 per-sample units), positive quiet samples 4,116 (20 + 128 × 32).
  Empty costs 8, odd 16. First non-silent +2 followed by 127 zero samples
  costs 433 (20 + 32 + 127 × 3). The profiler tests assert these exact
  charges and one-less-budget `Limit`; no arbitrary fuel override is
  available in the ordinary run API.
- The Node test uses `Buffer.readInt16LE` as an independent oracle over
  generated samples and chunk lengths, including full signed edge cases,
  first/middle/last noise and user-supplied view boundaries. No private
  data or actual recordings are used.

From the repository root:

```sh
node --test mana-pcm16.test.js
```

This is interpreter-only established `program input Bytes` syntax.
Current scalar IR, native Rust/Wasm/PE and proof/replay gates reject Bytes
as `UnsupportedBytes`. The independent Windows native stream bootstrap
is a separate profile and not exercised by this example. Passing these
checks is a first correctness step, not a speed comparison of Runelle
against Node/C/Rust, a production port, or a claim about audio inference,
storage or graphics throughput.
