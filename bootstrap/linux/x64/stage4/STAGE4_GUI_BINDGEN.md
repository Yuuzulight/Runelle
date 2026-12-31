# Stage-4 Native 2D GUI/Audio Runtime & Pure Stage-4 C-Header Bindgen

## 1. Cross-Platform 2D GUI & PCM Audio Runtime

Files:
- `bootstrap/linux/x64/stage4/runtime-stage4-gui.c` (pure C11, 0 mandatory extra link libs)
- `stdlib/stage4/gui.runelle` (Stage-4 module `gui` wrapping all 21 primitives + helpers)
- `tools/ci/stage4-gui-cross-verify.js` (multi-OS verifier & bundle runner)

### Platform Backends & Link Hygiene
- **Linux**: `NEEDED: [libc.so.6]` only. Optional `dlopen("libX11.so.6")` window/input backend and `dlopen("libasound.so.2")` ALSA PCM playback when not headless. Falls back cleanly to a deterministic software framebuffer and WAV sink when `RUNELLE_HEADLESS=1`, `DISPLAY` is unset/empty, `GUI_FLAG_HEADLESS` / `AUDIO_FLAG_HEADLESS` is set, or the shared library is unavailable.
- **Windows**: Optional `LoadLibraryA` bindings for `gdi32.dll` (`SetDIBitsToDevice`), Win32 windowing (`DefWindowProcA`/`CreateWindowExA`), and `winmm.dll` (`waveOut*`). Compiles cleanly with `/std:c11 /W4 /WX` with deterministic headless fallback.
- **macOS**: Deterministic software framebuffer + WAV sink with dynamic `AudioToolbox.framework` probe hook via `dlopen`.
- **Base Runtime Interop**: Imports strictly `r4_len`, `r4_get8`, and `r4_get32` (allowed subset: `r4_len`, `r4_get8`, `r4_set8`, `r4_get32`) from `runtime-stage4.o` or `runtime-stage4-portable.o`.

### Generational Handle Partitions & Trap Contract
Positive 31-bit handles (bits `0..16` = 17-bit slot, bits `17..30` = 14-bit generation `[1..16383]`):
- Windows: slots `[40961 .. 41216]` (max 256 live windows)
- Audio streams: slots `[41217 .. 41472]` (max 256 live audio streams)

Both partitions are disjoint from each other and from `runtime-stage4-eventloop.c` (`1..36864`).

- **Exit 2 (safety trap)**: invalid/zero/negative handle, wrong generation, wrong kind (window vs audio), UAF, double-close, OOB pixel read/write, negative rect width/height, invalid window dimensions (`<= 0` or `> 4096`), invalid audio sample rate (`<= 0` or `> 192000`) or channel count (`!= 1 && != 2`), or `r4_audio_push_buf` count exceeding buffer byte length.
- **Exit 3 (fatal trap)**: OOM, handle-table exhaustion, or PCM sample cap (`16,777,216` samples = 32 MiB) exceeded.

### Exact 21 Exported Primitives
- Window & 2D framebuffer (15):
  `r4_gui_open`, `r4_gui_close`, `r4_gui_clear`, `r4_gui_set_pixel`, `r4_gui_get_pixel`, `r4_gui_fill_rect`, `r4_gui_draw_line`, `r4_gui_present`, `r4_gui_poll_event`, `r4_gui_event_type`, `r4_gui_event_key`, `r4_gui_event_x`, `r4_gui_event_y`, `r4_gui_save_ppm`, `r4_gui_frame_hash`
- PCM audio (6):
  `r4_audio_open`, `r4_audio_push_i16`, `r4_audio_push_buf`, `r4_audio_flush_wav`, `r4_audio_sample_count`, `r4_audio_close`

Notes:
- `r4_gui_frame_hash` computes deterministic 32-bit FNV-1a over `width` (LE4), `height` (LE4), and every `0xRRGGBBAA` pixel (LE4) row-major.
- `r4_gui_draw_line` uses integer Bresenham directly for in-bounds endpoints and clips out-of-bounds endpoints with Cohen-Sutherland (`double` intersection ratio to avoid signed 64-bit overflow on extreme `int32_t` coordinates).
- `r4_audio_push_i16` and `r4_audio_push_buf` saturate samples to `[-32768, 32767]`.

### Cross-OS Verification CLI
```sh
node tools/ci/stage4-gui-cross-verify.js --target linux-x64
node tools/ci/stage4-gui-cross-verify.js --target win64-coff --compile-only
node tools/ci/stage4-gui-cross-verify.js --emit-bundle <dir>
node tools/ci/stage4-gui-cross-verify.js --verify-bundle <dir> --target linux-x64
```

---

## 2. Pure Stage-4 Automated C-Header Bindgen (`runelle-bindgen.runelle`)

File: `bootstrap/linux/x64/stage4/runelle-bindgen.runelle`

Compiles natively with `rc4_3` and `rc4opt_2`/`rc4opt_3` (zero Node, zero Python, zero `libclang`, `NEEDED: [libc.so.6]` only).

### Usage
```sh
runelle-bindgen [--dialect standard|spell] [--module <name>]
                [--prefix <pfx>] [--include <hdr.h>]
                [--emit-c-shim <out.c>] [-o <out.runelle>]
                [--in <header.h> | <header.h> | -]
```

### Supported C Header Features
- `/* ... */` block comments and `//` line comments
- `#define` integer constant expressions (decimal, hex, octal, char literals, `U`/`L` suffixes, unary/binary arithmetic & bitwise ops, referencing prior `#define` constants); skips function-like macros, string macros, and include guards
- `#if 0 ... #endif` skipping and `extern "C" { ... }` blocks
- `enum` / `typedef enum` constants
- `typedef struct` (complete all-scalar structs emitted as `struct`/`form` with field-by-field C-shim marshaling; incomplete/opaque structs and non-scalar structs modeled as generational opaque handles)
- `typedef` scalar/pointer aliases, `const`, `unsigned`, `signed`, `short`, `long`, `int8_t`..`uint64_t`, `size_t`, `ssize_t`, `bool`, `char *`, `const char *`, `void *`, `uint8_t *`, `float` (bit-cast)
- Multi-line prototypes, `__attribute__((...))`, `__declspec(...)`, calling-convention qualifiers, skipping `static inline` bodies
- Graceful `// SKIPPED ...` comments for variadic functions, function-pointer parameters, `> 8` parameters (Stage-4 ABI cap), and unsupported return/parameter types
- Keyword sanitization for C parameter/field/identifier names colliding with Runelle Standard or Spell keywords (suffix `_`)

### Safe C11 Handle-Marshaling Shim (`--emit-c-shim`)
- Interops with `runtime-stage4(-portable).o` via `r4_alloc`, `r4_len`, `r4_get8`, `r4_set8`, `r4_get32`, `r4_set32`.
- Emits only the helper functions actually referenced so generated shims compile with zero warnings under `gcc`/`clang -std=c11 -O2 -Wall -Wextra -Werror`.
- `const char *` rejects embedded NUL (`exit 2`); negative `size_t` traps `exit 2`; mutable `char *` / `uint8_t *` / `void *` copy into a temporary heap buffer and write back after the C call.
- Defined all-scalar struct pointers check `r4_len(h) == field_count * 4` (`exit 2` otherwise) and marshal field-by-field via `r4_get32`/`r4_set32`.
- Opaque pointers live in a generational handle table (17-bit slot + 14-bit gen); single-argument `*_free`/`*_destroy`/`*_close`/`*_release`/`*_delete` destructors invalidate the slot and bump generation so UAF and double-destroy trap `exit 2`.

## 3. Test Suite
```sh
node --test tests/native-gui-bindgen.test.js
```
