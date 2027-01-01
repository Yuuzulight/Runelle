# Installed SDK text-field acceptance

This Linux x64 test fixture lives outside the packaged SDK and public examples.
Copy this directory to an empty workspace. Use Bash, Python 3.10+, cc and a
trusted native prefix made by the kit's `tools/stage6/install-native.py`.
The script checks the installation inventory for drift before compiling.
Use a new output directory for each run.

```sh
bash accept.sh "$PREFIX" offline
offline/software 'AéΩ中🙂' :left :back B :right :back

# Optional SDL 2.32.4 headers at $INCLUDE/SDL2/SDL.h and system libSDL2-2.0.so.0
bash accept.sh "$PREFIX" replay "$INCLUDE"
SANITIZE=1 bash accept.sh "$PREFIX" instrumented "$INCLUDE"
```

The compiler, runtime object, UTF-8 decoder and canvas come from the installation.
The reusable Runelle field module edits a caller-owned 16-slot scalar buffer
and returns the new size and caret. Its renderer produces an owned 32×16 RGBA
canvas. It clips through an intermediate 24×8 canvas and scrolls to keep the
caret visible. The original fixed 5×9 glyphs cover A, B, é, Ω, 中 and space.
The top row is deliberately outside the viewport to exercise clipping.
The caret overlays the first column at an insertion position.

## Replay contract

Supply 1–8 arguments. Each is a committed UTF-8 string of 1–31 bytes or the
reserved command `:left`, `:right` or `:back`. Movement clamps at the ends.
Backspace deletes one scalar immediately before the caret. The program checks
the entire trace before opening the backend, including RFC 3629 decoding,
C0/C1 and DEL refusal, and the 16-scalar capacity after each insertion.
An argv entry cannot carry an embedded NUL.

The same entry object links against either backend after a byte-for-byte
interface comparison. Software reads the offscreen canvas. The SDL bridge
forces dummy video and checks the driver and library version. It injects
synthetic SDL_TEXTINPUT and SDL_KEYDOWN events and requires exact delivery
before applying each edit. It converts the hidden window surface back to RGB.
It starts and stops text input without opening audio.

Successful output has two unsigned decimal lines covering the initial state
and every subsequent edit. The first folds row-major RGB bytes with FNV-1a-64.
The second uses the same XOR and wrapping multiply once per logical word
(size, insertion index, then live scalar values). This catches invisible
changes outside the viewport and distinct values with the same fallback glyph.
Zero RGB is reserved for failure. Invalid traces, open failures, replay failures
and shutdown failures return 2, 3, 4 and 5 respectively without a digest.
The fault build refuses the second presentation after unlocking the surface.
Shutdown checks SDL subsystem state and Runelle checks live handles on exit.

## Linux x64 evidence

Frozen R12 `f026f8777d215354fa4e698a2db3d00b64a738e0`, archive SHA-256
`1afd2d6ebb2d90f8488b27e642e2eff1e0ab55d0d3f073757f35b86b123bbc15`.
The SDL headers matched the pinned Debian source in experiments/SDL2.md.
Debian libsdl2-2.0-0 2.32.4+dfsg-1 matched its installed library checksum.

The checker moves each binary, clears PATH, supplies invalid ambient SDL
driver names and checks stdout, stderr, status and the empty working directory.
Its Python model uses left/right strings and maps destination pixels back to
glyphs. Both renderers matched 34 traces (267 frames per backend). Each build
refused 18 invalid invocations. All 34 valid traces failed cleanly in the fault
build. The same checks passed with ASan/UBSan on the C bridge. Runelle objects
and the installed runtime were uninstrumented.

| Trace | RGB | Logical |
| --- | ---: | ---: |
| Mixed command above | 15821916717365567669 | 4945915091765645900 |
| Clipped | 13489164710444540401 | 8351851188997638754 |
| 🙂 | 15204792862262841413 | 15827893026837722023 |
| 🙃 | 15204792862262841413 | 15827891927326093812 |

## Accessibility and platform boundaries

Keyboard-only scalar movement and a visible caret exercise the field model.
The logical checksum is test evidence only. An accessible application still
needs a named editable role, exposed value and caret/selection ranges, focus
and change notifications, zoom and contrast testing with assistive technology.
The fixed glyph set uses a fallback box. It lacks grapheme navigation,
normalization, bidirectional layout, shaping and IME composition. No physical
keyboard, display, GPU, OS text service or screen reader was exercised.
Windows x64, Linux ARM64 and macOS ARM64 have software object-format checks
only for this fixture.
