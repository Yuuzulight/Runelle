# One typed PCM block through SDL dummy audio

[probes.runelle](probes.runelle) defines eight stereo frames of fixed
nonmusical integer probes. [submit.runelle](submit.runelle) requests one
completion and reads a SHA-256 receipt after native shutdown. The source
has no access to a device ID, pointer, file, media path or driver choice.

## Reproduce

The ordinary checker accepts the notification job. The stock runner
reports Denied. Offline checks require no SDL.

```sh
node cli.js check experiments/sdl-pcm/submit.runelle
node cli.js run experiments/sdl-pcm/submit.runelle
node --test experiments/sdl-pcm/pcm.test.js
```

Follow the [Linux x64 SDL2 prerequisites](../SDL2.md). Explicitly grant
dummy playback and the SHA-256 of the 32 submitted PCM bytes.

```sh
node experiments/sdl-pcm/run.js --allow-dummy-audio \
  --allow-pcm 6cd86456a298b230ebe2f2059771b2647700200d20e243676edf7471fa42e30c
```

On success stdout contains that same digest and a newline. The runner
derives the receipt from the native echo and compares it with an independent
fixture. Append one of the following options for a separate negative run.
Each requires fresh permission, exits one and returns no receipt.

| Option | Native test | Expected stderr |
| --- | --- | --- |
| --cancel | Abort the job with the paused queue full | Cancelled after verified cleanup |
| --failure | Inject a producer abort before resume | Queue abort after verified cleanup |
| --mismatch | Flip one echo bit after shutdown | Protocol |

## Byte evidence

The pure source returns a frozen Pcm record via [runResult](../../RESULTS.md).
The stock pure CLI requires a scalar root. The host keeps the payload
because the cue takes only Completion. It checks exact fields and order,
8000 Hz, stereo signed 16-bit little-endian format, eight left/right
pairs and each sample in [-32768,32767]. The encoder uses writeInt16LE.
Separate tests construct bytes from independent channel arrays using
shifts and masks. The expected interleaved bytes are shown below.

```text
00 80 ff 7f 00 00 ff ff 01 00 00 00 34 12 cc ed
ff fe 00 01 ff 00 00 ff ff 7f 00 80 00 00 00 00
```

An independent calculation needs no audio devices or SDL.

```python
import hashlib, struct
pcm = struct.pack('<16h', -32768,32767, 0,-1, 1,0, 4660,-4660,
                  -257,256, 255,-256, 32767,-32768, 0,0)
print(hashlib.sha256(pcm).hexdigest())
```

## Native contract

The fixed 44-byte packet begins with RPC1, little-endian u16 sample
rate, one byte each for channels, bit depth, signed and little-endian
flags, and a little-endian u16 frame count. Before SDL initialization
the helper rejects wrong flags (2), header, length or sample values (3).
Only the fixed probes qualify. The helper checks the loaded version,
forces and verifies dummy audio and opens one playback queue with no
format changes. Its device quantum is 128 frames, distinct from the
eight-frame payload.

The device starts paused and empty. Two writes must produce exactly
16 and 32 queued bytes. The cooperative checkpoint waits up to 2.5
seconds. Cancellation and producer failure require all 32 bytes still
queued before cleanup. Success requires PLAYING status and nonincreasing
frame-aligned queue counts to zero within 500 one-millisecond polls.
Cleanup pauses, clears, verifies zero bytes, closes, quits and checks
subsystem and driver shutdown. Cleanup failure supersedes cancellation.
Only then can success echo the submitted memory. SDL queue counts prove
drain. The echo does not measure samples at an output device.

The launcher spends one permission before dispatch. The job allows two
calls, 64 live text bytes, zero comparison tokens and eight seconds.
Compiler and native watchdogs allow three and four seconds respectively.
Any forced stop withholds the receipt and provides no graceful shutdown
evidence. Child close, runner drain and temporary-directory removal
precede CLI success.

Verified on Linux x64 with Node 24.22.3 and Debian libsdl2-2.0-0
2.32.4+dfsg-1 matching the installed manifest and [recorded digest](../sdl-shared/README.md).
The include tree matched the pinned archive. Native rejection checks
flipped one bit at each of 44 offsets, truncated and extended the packet
and tried three invalid grant combinations. Success repeated after all
three failure modes. Only dummy audio was exercised. No hardware,
capture, audible output or timing qualification is implied.
