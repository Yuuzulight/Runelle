# Offline PCM and WAV

This standalone Node library converts short mono blocks between signed
16-bit samples and canonical little-endian PCM WAV bytes. It matches the
8,000 Hz sample format and maximum batch size of the #232 dummy audio
experiment. It has no SDL dependency, device access, app command,
permission grant or playback behavior. It accepts ordinary synthetic
samples without the dummy adapter's fixture allowlist.

## In memory

```js
const { encodeWav, decodeWav } = require('./runtime/wav');
const wav = encodeWav([-32768, -1, 0, 1, 32767]);
const samples = decodeWav(wav);
console.log(samples.length, encodeWav(samples).equals(wav)); // 5 true
```

- Supply an array of 1–1,024 integer samples in [-32768, 32767].
  Encoding returns a new caller-owned Buffer. Holes, accessor elements
  and proxies are rejected. Negative zero encodes as zero.
- Decoding snapshots a Buffer or Uint8Array view with nonshared storage
  and returns a frozen array. The maximum file size is 2,092 bytes.
  Both paths are linear and make no allocation based on header lengths.
- The only accepted layout is a 44-byte RIFF/WAVE header with a 16-byte
  fmt chunk (PCM format 1, one channel, 8,000 Hz, 16,000 bytes per second,
  block alignment 2, 16 bits), followed by one nonempty data chunk and
  no other bytes. Both declared sizes must agree with the actual view.
  Metadata, extra chunks, floating point, resampling and other rates are
  outside this profile. Every accepted file re-encodes byte for byte.
- A WavFault exposes its first failure through `code`. Encoding checks
  SampleType, SampleLimit and InvalidSample in index order. Decoding
  checks InputType, ByteLimit, TruncatedHeader, InvalidWave, RiffSize,
  UnsupportedFormat and DataSize in that order. No partial result escapes.

## Binary pipes and hosted Runelle example

From the repository root run `node --test runtime/wav/wav.test.js`.
This generates nonmusical samples, tests both pipe modes and runs the
hosted source example in a temporary directory. The following POSIX
example uses new files in a disposable directory. For other shells use
binary-safe redirection or the tests' Node subprocess API.

```sh
d=$(mktemp -d)
node -e "process.stdout.write(Buffer.from('0080ffff00000100ff7f','hex'))" > "$d/in.pcm"
node runtime/wav/cli.js encode < "$d/in.pcm" > "$d/block.wav"
node runtime/wav/cli.js decode < "$d/block.wav" > "$d/out.pcm"
cmp "$d/in.pcm" "$d/out.pcm"
node cli.js check runtime/wav/sum-block.runelle
node cli.js run runtime/wav/sum-block.runelle "$d/out.pcm"
```

The final command prints -1. The converter accepts only a mode, reads
one binary stream through EOF and writes once after validation. It refuses
terminals and path arguments. Raw PCM uses little-endian signed 16-bit
words with no header. Input staging is capped at 2,048 raw or 2,092 WAV
bytes, excluding Node stream buffers. Input errors exit 1 with a code on
stderr and no stdout. The caller controls the pipes and EOF.

The Runelle example sums a single decoded block of at most 128 samples
because hosted Bytes currently accepts at most 256 bytes. An odd raw
length faults Bounds and an empty raw block sums to zero. The codec
rejects both before forwarding. Larger batches require separate blocks.
The hosted example consumes PCM only. WAV parsing stays in Node. Exact
byte replay does not certify app traces, physical output or timing.
