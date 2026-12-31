# Stage-4 Media, Graphics, UDP, DSP & IPC Standard Library

Wave 16 Track 4 adds non-blocking IPv4 UDP sockets to `runtime-stage4-eventloop.c`, window overlay flags and premultiplied BGRA readback to `runtime-stage4-gui.c`, and five self-contained pure-Runelle Stage-4 standard library modules for PNG, 2D rendering, Q16.16 3D math/SpringBone physics, audio DSP/lip-sync, and binary/OSC IPC.

All frozen files (`runtime-stage4.c`, `tools/macos/SHA256SUMS`, legacy LSP files, `stdlib/*.runelle`, `SPEC_1_0.md`, `.github/workflows/ci.yml`, `compiler/cuda-add/`, `bytes-linker.js`) remain strictly untouched.

## 1. Runtime Extensions (Pure C11, `NEEDED: [libc.so.6]` Only, Zero `libm`)

### Event Loop Runtime (`bootstrap/linux/x64/stage4/runtime-stage4-eventloop.c` + `stdlib/stage4/event_loop.runelle`)

Preserves all 19 existing `r4_ev_*` symbols and adds 5 portable non-blocking IPv4 UDP primitives (`epoll` on Linux, `kqueue` on macOS, `WSAPoll` on Windows). UDP handles share the `R4EvSock` table (`is_udp = 1`), so existing `r4_ev_watch`, `r4_ev_unwatch`, `r4_ev_poll`, and `r4_ev_close` work seamlessly on UDP sockets while `r4_ev_udp_*` deterministically trap exit `2` on TCP handles, closed/UAF/double-closed handles, invalid ports, OOB buffer ranges, and bad `meta_h`.

| C Extern | Stdlib Wrapper | Behavior |
| --- | --- | --- |
| `r4_ev_udp_bind(port)` | `ev_udp_bind(port)` | Binds non-blocking IPv4 loopback UDP socket (`0` for ephemeral port); traps exit `2` if `port` outside `[0..65535]`. |
| `r4_ev_udp_local_port(udp_h)` | `ev_udp_local_port(udp_h)` | Returns bound local UDP port `[1..65535]` or `-1` on OS error. |
| `r4_ev_udp_send(udp_h, host_h, port, buf_h, off, len)` | `ev_udp_send(udp_h, host_h, port, buf_h, off, nbytes)` | Sends IPv4 datagram (`"localhost"` or dotted IPv4); traps exit `2` on bad port/OOB; returns bytes sent, `-1` on wouldblock/bad host, `-2` on error. |
| `r4_ev_udp_recv(udp_h, buf_h, off, max_len, meta_h)` | `ev_udp_recv(udp_h, buf_h, off, max_len, meta_h)` | Receives datagram into `buf_h[off..off+max_len)`; if `meta_h > 0` (`len >= 4`), writes peer port LE32 into `meta_h[0]`. Returns byte count (`>= 0`), `-1` on wouldblock, `-2` on error. |
| `r4_ev_udp_close(udp_h)` | `ev_udp_close(udp_h)` | Detaches from loop if watched, closes socket, bumps generation counter. |

Uses only existing base runtime imports (`r4_len`, `r4_get8`, `r4_set8`).

### GUI Runtime (`bootstrap/linux/x64/stage4/runtime-stage4-gui.c` + `stdlib/stage4/gui.runelle`)

Preserves all 21 existing `r4_gui_*` / `r4_audio_*` symbols (23 exported symbols total) and adds 2 primitives:

| C Extern | Stdlib Wrapper | Behavior |
| --- | --- | --- |
| `r4_gui_set_flags(win_h, flags)` | `gui_set_flags(win_h, flags)` | Applies window-style bitmask (`GUI_WIN_BORDERLESS = 1`, `GUI_WIN_TRANSPARENT = 2`, `GUI_WIN_ALWAYS_ON_TOP = 4`; valid `0..7`, else exit `2`). On Linux X11 applies optional `dlsym` Motif/`_NET_WM_STATE_ABOVE` hints; on Win32 updates `GWL_STYLE`/`GWL_EXSTYLE`/`SetWindowPos`; on headless/macOS records flags cleanly. |
| `r4_gui_copy_bgra(win_h, out_h, off, premul)` | `gui_copy_bgra(win_h, out_h, off, premul)` | Copies `width * height * 4` bytes in BGRA order into `out_h[off..]` with exact overflow-safe bounds check (exit `2`). If `premul != 0`, premultiplies R/G/B by `(c * a + 127) / 255`. |

Uses only existing base runtime imports (`r4_len`, `r4_get8`, `r4_set8`, `r4_get32`).

## 2. Five Self-Contained Pure-Runelle Stdlib Modules

Each module under `stdlib/stage4/` has zero cross-module `import`/`access` statements, zero export collisions across `stdlib/stage4/*.runelle`, Standard and Spell compatibility, zero memory leaks, and `0` violations / `0` parse errors under `tools/verify/effect-check.js`.

| Module | Exports | Summary |
| --- | --- | --- |
| `stdlib/stage4/png.runelle` (`module png`) | `8` fns | Full RFC 2083 PNG + RFC 1950 zlib + RFC 1951 DEFLATE/INFLATE (stored/fixed/dynamic Huffman, ops `16/17/18`, overlapping back-refs), IEEE CRC-32, Adler-32, all 5 scanline filters (`None`/`Sub`/`Up`/`Average`/`Paeth`), adaptive encode, 8-bit Gray/RGB/GrayAlpha/RGBA decode. |
| `stdlib/stage4/canvas2d.runelle` (`module canvas2d`) | `13` fns | Premultiplied-alpha software RGBA canvas: rounded-rect SDF AA fill, Xiaolin Wu AA lines, barycentric bilinear-textured triangles (`c2d_fill_triangle_tex(cv, verts_h, tex_rgba_h, tex_w, tex_h, tint_rgba)`, 12-word `[x,y,u_q16,v_q16]*3` handle) with tint & premultiplied alpha, built-in 95-glyph 8x8 ASCII bitmap font, deterministic FNV-1a `c2d_hash`. |
| `stdlib/stage4/math3d.runelle` (`module math3d`) | `1` const + `46` fns | Deterministic overflow-free Q16.16 (`M3D_ONE = 65536`) `vec2`/`vec3`/`vec4`, column-major `mat4`, unit quaternions with `quat_slerp`, and Verlet `spring_chain` solver with sphere collider push-out and distance relaxation. |
| `stdlib/stage4/audio_dsp.runelle` (`module audio_dsp`) | `4` fns | Pure-Runelle Q16.16 iterative radix-2 Cooley-Tukey `dsp_fft_mag`, 64-bit-accumulated `dsp_rms_q16`, smoothed `{open_q16, form_q16}` viseme `dsp_lipsync_step`, and linear-interpolation `dsp_resample_linear`. |
| `stdlib/stage4/ipc.runelle` (`module ipc`) | `11` fns | 4-byte LE length-prefixed binary/JSON sidecar framing (`ipc_frame_encode`/`ipc_frame_decode`) and OSC 1.0 packet encoder/parser (`'f'`, `'i'`, `'s'`) for VMC/tracking UDP streams. |

## 3. Verification

```sh
node tools/ci/stage4-eventloop-cross-verify.js --target linux-x64
node tools/ci/stage4-gui-cross-verify.js --target linux-x64
node --test tests/stage5-media-graphics-udp.test.js
node tools/verify/effect-check.js stdlib/stage4/{png,canvas2d,math3d,audio_dsp,ipc,event_loop,gui}.runelle
```
