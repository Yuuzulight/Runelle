# Cooperative shutdown of one dummy completion cue

The experimental launcher embeds the unchanged [Runelle job](../sdl-completion/notify.runelle)
and [one-use host](../sdl-completion/host.js) from #290. The job awaits a
completion cue and reads private text only on success. The host controls
the checkpoint. The source never receives a device or control handle.

## Commands

The checker accepts the source. Stock run must report Denied. These checks
and the offline tests require no SDL.

```sh
node cli.js check experiments/sdl-completion/notify.runelle
node cli.js run experiments/sdl-completion/notify.runelle
node --test experiments/sdl-completion/host.test.js experiments/sdl-cooperative/grants.test.js
```

Follow the [SDL2 build contract](../SDL2.md) on Linux x64. Run one job,
then exercise all six cases in fresh launcher processes.

```sh
node experiments/sdl-cooperative/run.js --allow-dummy-video --allow-dummy-audio --allow-synthetic-events
node experiments/sdl-cooperative/qualify.js --allow-dummy-video --allow-dummy-audio --allow-synthetic-events
```

Append at most one mode to run.js. No paths, media or alternate programs
are accepted. Only success exits zero and prints a receipt. Other cases
exit one with the Runelle fault, host observation and calls=1 on stderr.
The runner can settle cancellation before the helper exits. The launcher
waits for the child close event and runner drain before reporting results
and removing the build directory.

| Mode | Runner | Native observation |
| --- | --- | --- |
| none | Two calls | Exact receipt `1024 1 768 256` |
| `--cancel` | Cancelled | CooperativeCancel, exit 9 |
| `--timeout` | Unavailable | CooperativeTimeout, exit 10 |
| `--failure` | Unavailable | LostClose, exit 8 |
| `--cleanup-failure` | Cancelled | CleanupFailed, exit 5 after skipping queue clear |
| `--unresponsive` | Cancelled | Forced, observed SIGKILL |

## Protocol and bounds

Only the RUNELLE_COOPERATIVE build of [the shared helper](../sdl-shared/dummy.c)
uses descriptor 3. After resizing and replacing windows, it verifies
two live windows, a pending close and 256 paused audio bytes. It writes
one R and waits up to 2500 ms for G (continue), C (cancel) or T (timeout).
Invalid or missing control returns 11 through cleanup. A stop uses the
same path as other early exits. Pause and clear must leave zero queued
bytes. Window IDs must retire, the event queue must clear and both
subsystems and drivers must stop. A failed check overrides exit 9 or 10.

The host starts a four-second native timer. The timeout fixture substitutes
a 50 ms timer once ready, withholding G. This is a host timeout inside
the job's eight-second budget. Cancellation uses the runner abort signal.
The cancel fixture triggers it at readiness. SIGINT to the launcher also
requests cancellation. A request after G suppresses any receipt but cannot
interrupt individual SDL calls. A normal native exit in that race is
reported as LateStop. After one second of grace the host can kill only
its own helper. The unresponsive build delays three seconds to test this
fallback. Forced termination supplies no evidence of SDL cleanup.

A build gets 15 seconds and 16 KiB per stream outside the runner budget.
Native stdout and stderr are limited to 1 KiB each. The qualification
harness allows 25 seconds per launcher. The ordinary helper preprocesses
identically to #290 without the opt-in macro.

Tested on Linux x64 with Node 24.22.3 and Debian libsdl2-2.0-0
2.32.4+dfsg-1. The installed library matched its manifest and the
[recorded digest](../sdl-shared/README.md). The include tree matched
the pinned Debian source archive. Only synthetic events and dummy drivers
were exercised. No physical devices or OS input delivery were tested.
