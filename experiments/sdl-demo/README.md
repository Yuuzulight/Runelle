# Runelle dummy video and audio demo

One command runs two independent checked jobs, once each. The [review
manifest](manifest.json) pins the prior commits, four source hashes,
approved payloads and expected receipts. The [tile job](../sdl-frame/README.md)
checks all 9,216 RGB readback bytes. The [PCM job](../sdl-pcm/README.md)
checks the 32 submitted bytes echoed after queue drain and shutdown.
The audio digest does not measure device output.

## Replay

From the repository root, run the offline checks without SDL.

```sh
node --test experiments/sdl-demo/demo.test.js experiments/sdl-frame/frame.test.js experiments/sdl-pcm/pcm.test.js
```

For native execution follow the [Linux x64 SDL2 prerequisites](../SDL2.md).
In Bash, supply both explicit grant groups to the fixed launcher.

```bash
video=(--allow-dummy-video --allow-frame f7eff23014083332aee835f6d73a61d64e464841433cdb466608270d0af98892)
audio=(--allow-dummy-audio --allow-pcm 6cd86456a298b230ebe2f2059771b2647700200d20e243676edf7471fa42e30c)
node experiments/sdl-demo/run.js "${video[@]}" "${audio[@]}"
```

Expect exit 0 and this JSON array.

```json
[{"job":"frame","sha256":"4c4546b5121fb787c643b385fedc4d29c4e9b8d342460b5dd7cb46525ec20306"},{"job":"pcm","sha256":"6cd86456a298b230ebe2f2059771b2647700200d20e243676edf7471fa42e30c"}]
```

Choose a separate invocation for each recovery check. The first three
commands deliberately exit 1. Only the successful job gets a digest.
The last command explicitly authorizes a fresh pair in reverse order.

```bash
node experiments/sdl-demo/run.js "${video[@]}" --cancel "${audio[@]}"
node experiments/sdl-demo/run.js "${audio[@]}" --failure "${video[@]}"
node experiments/sdl-demo/run.js "${audio[@]}" "${video[@]}" --mismatch
node experiments/sdl-demo/run.js "${audio[@]}" "${video[@]}"
```

## Limits and evidence

The checker accepts one host job per source and Completion has no typed
arguments. This host runs the original CLIs in separate processes, with
no shared SDL lifetime or synchronization. It checks both authorizations,
source hashes and detached payloads before starting either job. Each
child receives only its own grants and a fixed PATH. Missing, duplicate
or cross-wired grants fail closed. Only one intentional fault is allowed.
Unexpected exits, signals, cleanup errors or output mismatches stop the
pair with exit 2 and suppress the report. No automatic retry or recovery.

Each child owns its helper and temporary directory. The parent waits for
exit, caps each stream at 1 KiB and requests interruption after 12 seconds.
This watchdog is not a hard deadline. Only cooperative cancellation with
verified cleanup qualifies as an expected cancellation.

Linux x64 qualification used Node 24.22.3, GCC 14.2.0 and verified Debian
SDL 2.32.4 with the pinned headers. Eight pair runs covered both orders,
both cancellations and mismatches, queue failure in either position and
fresh success. Six invalid plans failed with child-process permission
disabled. No physical display, audio, OS input or other platform was tested.
