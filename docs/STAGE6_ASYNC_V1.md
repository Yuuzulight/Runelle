# Opt-in native async v1 · trusted programs only

This is an installed candidate for review. The compiler **does not enforce**
the checked contract. Use only trusted sources, callbacks, tools and objects.
The ordinary #433 runtime and `s6_taskloop` stay separate.

## Linux x64

After authenticating the matching target-linked kit, run from the kit root
with a new prefix. The installer verifies the kit inventory. Keep the C/C++
toolchain available. No Git checkout is needed for installation or native use.

```sh
python3 -I tools/stage6/install-native.py "$PREFIX" --with-async-v1
cd "$PREFIX"
sha256sum --quiet -c SHA256SUMS
```

In a fresh writable directory use an absolute prefix and a trusted application
importing `s6_async_v1` and `s6_reactor`. For a complete example use
[the dial client](../tests/async-v1/dial.runelle). Set APP to its absolute path.

```sh
a="$PREFIX/async-v1"
cli="$PREFIX/bin/runelle2"
set -- --import-rmi "$a/pool.rmi" --import-rmi "$a/reactor.rmi" --import-rmi "$a/async.rmi"
"$cli" check "$APP" "$@"
set -- "$@" --runtime "$a/runtime.o" --link-obj "$a/pool.o" --link-obj "$a/reactor.o" --link-obj "$a/async.o"
"$cli" run "$APP" "$@"
"$cli" build "$APP" "$@" -o app.o --emit-exe app
./app
```

Select exactly one loop provider. The existing [task loop contract](STAGE6_TASKLOOP.md)
applies with the following differences.

* One frame may request one numeric TCP connection with
  `task_dial_v1(frame, next_pc, host, port)`. Borrow host during the call.
  Return the transition immediately. The frame owns the token from start,
  including when cancellation or expiry wins before promotion. Completion
  checks writable readiness, SO_ERROR and the peer before resuming. On success
  `task_value` is 2. Borrow `task_socket_v1(frame)` only in the resumed step.
  Never close, share, pass to a helper or retain that token. The runtime closes
  it before the terminal cleanup callback. A refusal including a duplicate
  dial is -3. The operation accepts strict IPv4 or IPv6 literals, not names.
* The grouped poll uses up to 64 live generational tokens. Only one logical
  owner may use each socket. No registration survives the synchronous call.
  Hold pins through publication and release on every exit. The owner rechecks
  readiness and token generation before invoking a callback. A wait failure
  cancels the group. Its attribution follows rotation, so -3 cannot identify
  a particular failed descriptor. Preserve latched outcomes first, then
  cancellation, clock failure, deadline expiry and readiness. Observation is
  cooperative. The maximum requested poll slice is 5 ms, 1 ms with helpers.
  No immediate external cancellation wake, preemption or persistent tickets.
* Blocking helpers are created lazily. A Linux eventfd signals publication
  after each helper stores its result and completion flag. A notification
  carries no frame reference. The flag is authoritative even after coalesced
  or late wakes. The descriptor occupies a row only when at least one frame
  is using a helper. It closes after joining all workers. Windows x64 and macOS
  ARM64 use one nonblocking IPv4 datagram socket bound to 127.0.0.1 on an
  ephemeral port and connected to itself. Each hint is one byte. A drain
  receives at most 64 datagrams per turn. This requires local socket access
  when helpers start. Setup failure selects the bounded idle fallback.
  Dropped hints still leave the completion flag visible on the next recheck.
* The companion runtime keeps blocking entry points. Scoped validated numeric
  addresses use numeric-only OS address construction with deadline and cancel
  rechecks, conserving all eight bounded name resolver slots. The default
  runtime, compiler and original module remain unchanged. No TLS integration,
  checked socket transfer, or migration support is implied.

## Compiler and release handoff

Runtime accepts the scalar-first boundary proposed at f0d40ff4. The installed
`async-v1/provider.json` names the target, source, compiler, exact module
interfaces and objects, runtime and [contract](../tools/stage6/async-v1/contract.json)
by SHA-256. It describes a **trusted-only provider**. A local inventory does
not authenticate itself. Require an independently authenticated kit and
provider digest. An RMI1 hash cannot distinguish function roles. The
`runelle.async-v1.checked.1` contract is declaration-only.

For an initial checked profile the compiler and linker must agree on the
following requirements before enabling selection.

1. Use an explicit compiler profile for check, build, run and link. Reject
   unknown versions, mismatched targets, stale objects and alternate raw
   bindings. Revalidate provider and object hashes at link. No user-supplied
   descriptor, filename or module name alone can grant authority.
2. Before erasure, optimization or dead code removal, resolve each direct
   loop_add to the bound provider. Bind each local definition by module source
   digest and declaration byte offset, recording a distinct step or cleanup
   role per definition, exact parameter and return types, allowed operations
   and proven effects. Validate transitively. A step receives an invocation
   loan and may read pc or scalar context, terminate or return one direct
   tail yield or bounded sleep. Require forward resume edges and bounded
   execution. Cleanup may read status or scalar context and must return zero.
   No role re-use, helper, opaque word conversion, indirect call, frame escape,
   socket, lock, region, service, budget or foreign effect. An inferred role
   without proof of its effects is insufficient.
3. For every admission operation, bind the site offset, role identities,
   provider hash, contract hash, target, caller source and caller object
   hashes in compiler-owned evidence retained through linking. Do not trust
   a record produced by untrusted input. This is a compiler obligation,
   not a new public wire format. No function-address or storage allocation
   convention is assigned here.
4. Copy a proven non-handle i64 snapshot. An index below zero preserves all
   caller release obligations. An index including zero commits one terminal
   cleanup obligation to the scope even if cancelled before first execution.
   Copying does not transfer the original source allocation. Require both
   admission edges to be checked. An owning context would require an additional
   checked move and a type-specific drop. Exclude it from this first profile.
5. Keep the current transfer and snapshot fixtures as trusted runtime controls.
   Their diagnostic print calls and forwarding wrappers do not by themselves
   meet the checked profile. Add compiler-checked positive sources alongside
   the strict denials before declaring checked admission available.

## Local acceptance

```sh
python3 -B tests/async-v1/installed.py "$PREFIX"
python3 -B tests/stage6-installed-taskloop.py "$PREFIX"
python3 -B tests/async-v1/ownership.py "$PREFIX"
```

The last command is deliberately a blocking gate and currently exits 1.
Negative cases are checked only. Do not translate this failure into success.

## Trusted native rehearsal

Candidate `4ae2c6d0d6659c0a0b2014786cf05a08cfcfe9b1` passed the
[focused host run](https://github.com/Yuuzulight/Runelle/actions/runs/53169149557).
Only the seed compiler objects were cross-emitted. The three runners linked
their own compiler, verified the target kit, installed with `--with-async-v1`
and ran [the native driver](../tests/async-v1/native.py). Linux x64 used
the same driver locally with the prior reference compiler and reproduced
the previous 122 installed file hashes. Each host passed seven trusted
check/run/build cases and five executable replays per case.

| Native target | SHA-256 of installed async-v1/provider.json |
| --- | --- |
| Linux x64 | `2bc1d091ccf19370ee41cc1a298506098aad17f88eb2ccb39b288f836c499188` |
| Linux ARM64 | `a48099b44ae943dfc0a56611fb779700999de7c71a1a55559287f31069db8da7` |
| Windows x64 | `19eff3122ec8daef4ba633b5bbd7215482c78904f3d1c7480ce1b20a9073cb7f` |
| macOS ARM64 | `ec8a27fa887adc7e04c4917e9def085183be35aa4dc1f8171f2306e8c4c05eaf` |

These receipts identify individual runs. They grant no checked permissions.
The wake case requires a real notification in a two-row wait, drainage,
stale-generation refusal and cancellation. The scheduler cases exercise
helper progress, timer expiry, descriptor replacement before dispatch,
nonblocking numeric dials and terminal cleanup. No latency bound, loss
rate, checked admission or arbitrary callback safety was measured.
