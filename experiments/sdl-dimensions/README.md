# Host-owned window dimensions for one completion

The new [pure Runelle program](size.runelle) checks a typed Size record
from two bytes in width, height order. The trusted host binds the result
to one invocation of the existing [notification job](../sdl-completion/notify.runelle).
The validator has no host grants. Each notification requires its own
three dummy grants. There is no sequence or automatic retry here.

## Try it

From the repository root, check both sources and run the offline tests.
The stock notification run must report Denied.

```sh
node cli.js check experiments/sdl-dimensions/size.runelle
node cli.js check experiments/sdl-completion/notify.runelle
node cli.js run experiments/sdl-completion/notify.runelle
node --test experiments/sdl-dimensions/size.test.js
```

To run the pure validator separately, supply a two-byte input file.
For example, the following produces 12324 (48 times 256 plus 36).

```sh
input=$(mktemp)
printf '\060\044' > "$input"
node cli.js run experiments/sdl-dimensions/size.runelle "$input"
```

On Linux x64, follow the [SDL2 prerequisites](../SDL2.md). Choose two
canonical decimal integers, each from 16 through 64 inclusive.

```sh
node experiments/sdl-dimensions/run.js --allow-dummy-video --allow-dummy-audio --allow-synthetic-events 17 63
```

Expected stdout is `17x63 1024 1 768 256` followed by a newline.
Change 17 to 15 for a preflight refusal. Append --cancel, --timeout,
--failure or --cleanup-failure separately to exercise the existing
[cooperative checkpoint](../sdl-cooperative/README.md). Each of these
failures must produce no receipt. The inherited --unresponsive test
forces termination and supplies no graceful cleanup evidence.

## Boundary and checks

The current [checker](../../runelle/check.js) accepts only the literal
Completion inside cue. Adding two Int arguments fails Syntax on line 3.
The [callback](../../runelle/index.d.ts) receives a cancellation signal
and byte budget. It has no configuration parameter. Passing a Size
directly from a host job would require a new typed capability contract.
The pure program and the host job remain separate checked sources.

1. The dedicated launcher validates explicit grants and decimal spelling
   before converting to bytes. The pure program returns zero on invalid
   size or length within its input budget. The host checks the packed
   integer against both original dimensions and bounds, then freezes a
   fresh record. All of this precedes temporary files, builds and SDL.
2. Only the RUNELLE_DIMENSIONS build accepts two extra numeric arguments.
   It independently rejects malformed dimensions with exit 12 before SDL
   initialization. The values affect only the resize of hidden window B.
   The other windows start at 32 by 24. The cap of 64 per axis bounds
   the resized area to 4096 pixels in this probe.
3. Native code reads the actual dimensions with SDL_GetWindowSize and
   rechecks them through audio restart. It emits size and counts only
   after shutdown. The host compares the entire line byte for byte.
   The original checked read receives only the count receipt. The host
   prints the verified size alongside it. No control data is passed
   through private text.
4. One successful job uses two calls, 32 live text bytes at peak and
   zero comparison tokens. The runner drains before temporary files are
   removed. The lifecycle, cancellation deadlines and resource limits
   remain those of the cooperative example.

## Qualification

On Linux x64, both ordinary and cooperative builds without the new flag
preprocessed identically to #295. Debian libsdl2-2.0-0 2.32.4+dfsg-1
matched its package manifest and [recorded digest](../sdl-shared/README.md).
The include tree matched the pinned source archive. Tests covered both
axes across all byte values, invalid requests under Node read-only
permissions, all four corner sizes on dummy video and a fresh 17 by 63
session after failures. No physical display, audio device or OS input
delivery was tested.
