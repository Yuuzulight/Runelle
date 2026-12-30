# Headless SDL2 replay qualification

This standalone experiment uses the existing JavaScript app API at
`fc568f752a98d31c1ed78c643219c28623324f89`. The app library records state
and command hashes. Its trace contains events, not the draw commands
themselves. It has rectangle, text and container commands and no audio
command. No runtime or application imports the experiment.

## Run from the checkout root

```sh
node --test runtime/app/app.test.js experiments/sdl-dummy/profile.test.js
node experiments/sdl-dummy/qualify.js --allow-dummy-video
```

The first command runs offline. The second explicitly opts into the native
dummy driver on Linux x64. It requires /usr/bin/cc and an installed SDL2
runtime with software rendering. The host here has SDL 2.32.4 and GCC
14.2.0. The small C file declares the Linux SDL2 ABI functions it uses
because the host has no SDL development headers. No downloads are needed.
A missing prerequisite fails the command. The ordinary test suite never
starts SDL or builds an executable.

## Proposed output profile

`encodeReplay(trace, handlers) -> Buffer` accepts trusted in-process
`runelle.app.trace/v1` traces and their trusted reducer and view. It uses
`replayTrace` to regenerate all frames and verify indices, hashes and counts.
It neither authenticates callers nor sandboxes JavaScript handlers. No user
trace, path, device, driver, executable or callback is accepted by the CLI.

- One through eight 64 by 48 frames. Each starts black. Up to 32 positive,
  wholly in-bounds rectangles per frame. Paint in command order with opaque
  #RRGGBB colors. No clipping, layout, text, transforms or alpha. An empty
  command list clears the frame. Unsupported commands refuse the whole batch.
- The private pipe carries ASCII RDV1, one byte of frame count, then a
  one-byte rectangle count per frame followed by seven unsigned bytes per
  rectangle in x, y, width, height, red, green, blue order. Maximum 1805
  bytes. IDs stay in the verified trace. This packet has no authority to
  select hardware. The C helper requires --dummy-only, checks exact packet
  length and all dimensions before SDL initialization, and rejects trailing data.
- The harness builds only the bundled helper in a fresh temporary directory,
  passes a minimal environment, bounds subprocess time and output, and
  removes the directory on exit. The helper forces and checks SDL's dummy
  video driver, creates one hidden window and a software renderer, verifies
  output dimensions and reads RGB24 pixels before each present call.
  It destroys the renderer and window, quits SDL and checks subsystem
  shutdown before emitting up to 73728 bytes to the parent pipe.
- The oracle uses original live commands, searching from front to back
  for each pixel independently of packet generation. Two runs of the
  three-frame scene surround one full eight-frame batch. The negative
  probes expect two argument refusals and twelve malformed packet refusals
  with no pixel output.

This qualifies software rasterization, readback and teardown under the
native dummy driver. Visible presentation, OS event delivery, input,
audio, timing, GPU rendering and other platforms remain unverified. A
visible backend would need its own explicit grant, bounded OS event mapping,
close handling and device-specific qualification. Replay must stay offline
by default.
