# Offline PCM and WAV

The compatibility API converts short mono blocks between signed
16-bit samples and canonical little-endian PCM WAV bytes. It matches the
8,000 Hz sample format and maximum batch size of the #232 dummy audio
experiment. It has no SDL dependency, device access, app command,
permission grant or playback behavior. It accepts ordinary synthetic
samples without the dummy adapter's fixture allowlist.

The [explicit PCM16 API](#explicit-pcm16-profiles) also supports mono
and stereo at 44.1 and 48 kHz. It uses the same canonical chunk order.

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

The final command prints -1. The compatibility converter accepts only a mode, reads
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

## Explicit PCM16 profiles

Use `encodePcm16Wav(profile, samples)` with an exact profile string and an
array of signed 16-bit integers. `decodePcm16Wav(bytes)` reads the profile
from the file and returns a frozen record with `profile`, `sampleRate` in
Hz, `channels`, `frames` and a frozen `samples` array. A stereo frame holds
left then right. No resampling, channel conversion or device access occurs.
The exported `PCM16_FORMATS` table and entries are frozen.

| Profile | Channels | Bytes per frame | Bytes per second | Max frames | Max file bytes |
| --- | --- | --- | --- | --- | --- |
| 8000-mono | 1 | 2 | 16000 | 1024 | 2092 |
| 44100-mono | 1 | 2 | 88200 | 8192 | 16428 |
| 44100-stereo | 2 | 4 | 176400 | 8192 | 32812 |
| 48000-mono | 1 | 2 | 96000 | 8192 | 16428 |
| 48000-stereo | 2 | 4 | 192000 | 8192 | 32812 |

```js
const { encodePcm16Wav, decodePcm16Wav } = require('./runtime/wav');
const file = encodePcm16Wav('44100-stereo', [-32768, 32767, 0, -1]);
const block = decodePcm16Wav(file);
console.log(block.sampleRate, block.channels, block.frames); // 44100 2 2
console.log(encodePcm16Wav(block.profile, block.samples).equals(file)); // true
```

In the binary CLI, specify the profile on **both** commands. Decoding
checks the requested profile before writing raw PCM, which has no embedded
channel or rate metadata. Example for a POSIX shell with binary redirection
and a fresh temporary directory follows.

```sh
d=$(mktemp -d)
node -e "process.stdout.write(Buffer.from('0080ff7f0000ffff','hex'))" > "$d/pair.pcm"
node runtime/wav/cli.js encode-pcm16 48000-stereo < "$d/pair.pcm" > "$d/pair.wav"
node runtime/wav/cli.js decode-pcm16 48000-stereo < "$d/pair.wav" > "$d/replay.pcm"
cmp "$d/pair.pcm" "$d/replay.pcm"
```

Only complete, nonempty frames are valid. Encoding checks the profile
before accessing samples. The sample count must fit the profile and
divide evenly by its channel count. Decoding caps the actual byte view
at 32,812 before copying, then validates the profile, byte rate, frame
alignment, profile cap and exact payload size before creating samples.
The converter caps staging at the selected profile size. An oversized
stream can therefore fail with ByteLimit before format validation.
Unknown profiles and mismatched format fields raise UnsupportedFormat.
Partial frames and inconsistent data lengths raise DataSize. Counts and
byte rates use only allowlisted dimensions. No additional chunks, padding
or undeclared trailing bytes are accepted. Bytes covered by both declared
lengths are PCM data, even when they resemble chunk tags.

The original `encodeWav`, `decodeWav`, `encode` and `decode` stay exclusive
to 8000-mono. Only that profile matches the SDL dummy proof, whose native
helper separately enforces its own fixture allowlist. The hosted block
example sums individual words and does not interpret stereo channels.

Run `node --test runtime/wav/wav.test.js runtime/wav/pcm16.test.js`.
For the optional independent check, run `python3 runtime/wav/check_pcm16.py`
with Node on PATH. It compares 30 generated cases with Python's standard
wave library using in-memory buffers and binary pipes.
