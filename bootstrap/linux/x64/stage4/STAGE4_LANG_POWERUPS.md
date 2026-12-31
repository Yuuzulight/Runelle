# Stage-4.5 Language Powerups & Portable Non-Blocking Event Loop

Track 2 adds four composable, zero-JS / zero-Rust components to Runelle Stage-4 while keeping `runtime-stage4.c`, all Stage-4 compiler backends, and all frozen files untouched:

1. **`bootstrap/linux/x64/stage4/runellec4-front.runelle`** — 100% pure Stage-4 Runelle front-end lowering compiler (compiled natively by both `rc4_3` and `rc4opt_3`, reading Stage-4.5 source from stdin, `-`, or a file argument and emitting canonical Stage-4 Runelle to stdout that compiles directly with `rc4_3`, `rc4opt_3`, `rc4-win64`, and `rc4-arm64`).
2. **`stdlib/stage4/generics.runelle`** — Reusable generic `Option<T>`, `Result<T, E>`, `VecOf<T>`, and `MapOf<K, V>` containers and combinators usable from both Standard and Spell syntax programs.
3. **`bootstrap/linux/x64/stage4/runtime-stage4-eventloop.c`** — Pure C11 portable non-blocking I/O and timer event loop backed by Linux `epoll`, macOS `kqueue`, and Windows `WSAPoll` (`ioctlsocket(FIONBIO)`), linking only `libc.so.6` on Linux with zero compiler warnings under `-Wall -Wextra -Werror` and MSVC `/W4 /WX` compatibility.
4. **`stdlib/stage4/event_loop.runelle`** — Ergonomic Stage-4 wrappers and non-blocking accept/write/echo loop helpers for the 19 `r4_ev_*` externs.

## Stage-4.5 Front-End Features (Standard + Spell Parity)

Both dialects lower to identical canonical Stage-4 output and byte-identical compiled `.o` artifacts:

| Feature | Standard | Spell | Lowering & Guarantees |
| --- | --- | --- | --- |
| Generic functions | `fn id<T>(x: T) -> T` | `art id<T>(x: T) -> T` | Deterministic monomorphization (`id__Int`), arg & return inference, turbofish `id::<Int>(x)` and `id<Int>(x)`, arity/type checks (exit `2`), recursion depth guard `<= 16` |
| Generic structs | `struct Box<T> { val: T }` | `form Box<T> (val: T)` / `{ ... }` | Bijective mangling for nested generics (`Box___L_Option__Int_R_`), splits `>>` tokens cleanly |
| Generic enums | `enum Option<T> { ... }` | `aspect Option<T> { ... }` | Qualified constructors & `match` patterns (`Option__Int::Some`), contextual type inference for `None`/`Some`/`Ok`/`Err` |
| Checked `?` | `expr?` | `expr?` | Hoisted deterministic `match` + early-return `Err`/`None` (including inside binary exprs, `&&`/`||`, `while` conditions, `if` branches, `match` arms, and closures); compile-time exit `2` outside `Option<T>`/`Result<T, E>` or on mismatched `Option`/`Result` / `Err` type |
| Closures & `Fn` | `\|x: Int\| -> Int { x + k }` | `cast \|x: Int\| -> Int { x + k }` | Safe defunctionalization: generational heap handle `[tag, cap0, ...]` + generated `__r4_clos_call_<arity>` static switch (zero raw function pointers, CFI-safe, arbitrary capture count via `__c` load, UAF/double-free/bad-tag traps exit `2`, named functions and generic instantiations as values) |

## Portable Event Loop (`r4_ev_*`) ABI & Capabilities

All handles are strictly positive 31-bit `int32_t` generational handles (17-bit slot, 14-bit generation) partitioned across disjoint loop (`1..4096`), socket (`4097..20480`), and timer (`20481..36864`) tables so invalid/0/negative/UAF/double-free/wrong-kind/cross-loop/OOB calls trap deterministically with exit `2`. Fatal OS/OOM failures trap with exit `3`.

Event kind bitmask: `EV_READ = 1`, `EV_WRITE = 2`, `EV_ERR = 4`, `EV_HUP = 8`, `EV_TIMER = 16`.

Capabilities for `effect-check.js` wiring:
- **`net`**: `r4_ev_tcp_listen`, `r4_ev_tcp_local_port`, `r4_ev_tcp_accept`, `r4_ev_tcp_connect`, `r4_ev_watch`, `r4_ev_unwatch`, `r4_ev_poll`, `r4_ev_event_count`, `r4_ev_event_fd`, `r4_ev_event_kind`, `r4_ev_event_tag`, `r4_ev_read`, `r4_ev_write`, `r4_ev_close`, `r4_ev_new`, `r4_ev_free` (with `bounds`/`io` faults as applicable).
- **`clock`**: `r4_ev_timer_add`, `r4_ev_timer_cancel`, `r4_ev_now_ms` (and `r4_ev_poll` timeout/deadline handling).

Exported C symbols (19 exact):
`r4_ev_new`, `r4_ev_free`, `r4_ev_tcp_listen`, `r4_ev_tcp_local_port`, `r4_ev_tcp_accept`, `r4_ev_tcp_connect`, `r4_ev_watch`, `r4_ev_unwatch`, `r4_ev_poll`, `r4_ev_event_count`, `r4_ev_event_fd`, `r4_ev_event_kind`, `r4_ev_event_tag`, `r4_ev_read`, `r4_ev_write`, `r4_ev_close`, `r4_ev_timer_add`, `r4_ev_timer_cancel`, `r4_ev_now_ms`.

## Usage & Verification

```sh
# Lower Stage-4.5 source (Standard or Spell) and compile natively with rc4opt_3:
./runellec4-front app.runelle > app_lowered.runelle
./rc4opt_3 < app_lowered.runelle > app.o
cc runtime-stage4.o app.o -Wl,-z,noexecstack -o app

# Run full Stage-4.5 + 64-client native epoll test suite:
node --test --test-concurrency=1 tests/stage4-lang-powerups.test.js

# Run cross-OS event loop verification:
node tools/ci/stage4-eventloop-cross-verify.js --target linux-x64
node tools/ci/stage4-eventloop-cross-verify.js --target win64-coff --compile-only
node tools/ci/stage4-eventloop-cross-verify.js --target arm64-macho --compile-only
node tools/ci/stage4-eventloop-cross-verify.js --target arm64-elf --compile-only
```
