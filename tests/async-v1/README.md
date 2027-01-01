# Installed async v1 · review receipts

See [installation, ABI boundary and compiler handoff](../../docs/STAGE6_ASYNC_V1.md).
The [Linux provider receipt](linux-x64-provider.json) comes from the target-linked
kit built at 73e0eb5d2c7a30c5d4859aeba79a2a8ef5c3b095.
The locally generated inventory is evidence for this build only.
Provider SHA-256 `2bc1d091ccf19370ee41cc1a298506098aad17f88eb2ccb39b288f836c499188`.
Contract SHA-256 `c8a4193f59234446c701c5982c487373ece3ecf3c1604a4b62b2d8b7e31679fb`.

## Measurements

The pinned workload is 35c34ddc4ed7896758b8959108d274a97df5cb3e.
Use Git, Python 3.11+, trusted Linux x64 installations and new output paths.
Both modes keep the fixed seed, loopback-only server, cancellation trials,
1–64 clients, 0/10/50 ms waits, three checked exchanges, interleaved order
and six rounds. Each peer completed 126 batches, 2286 tasks and 6858 requests.
No measurements were retried or discarded. Throughput below is the median
whole batch rate. P99 is the pooled request latency and excludes initial dial.

* [Dial pairs](dial-pairs.json) and [report](dial-pairs.md) used the first
  installed variant 341def5b1313451fdfe8ff73545d248a80f4fbda. Reproduce with
  `python3 -B tests/async-v1/profile.py "$FIRST" /tmp/dial.json`. Compare
  helper dial with a frame-owned numeric dial on that one runtime. The
  [client diff](owned.patch) removes helper-only mailbox bookkeeping and
  uses automatic close. The application protocol and response checks stay
  intact. At one client and zero delay, 660 to 1435 requests/s. At 64 and
  zero delay, 5446 to 15693 requests/s, 3 to 1 threads. At 64 and 50 ms,
  pooled p99 rose from 54.38 to 57.15 ms.
* [Wake pairs](wake-pairs.json) and [report](wake-pairs.md) used the first
  runtime and e8d69039a3c0210bad005e9f70023b2f2e04bc0e. The latter objects
  match the final installed provider byte for byte. Reproduce with
  `python3 -B tests/async-v1/profile.py "$PREFIX" /tmp/wake.json "$FIRST"`.
  This uses identical helper client source on both sides. At one client and
  zero delay, 357 to 402 requests/s. At 64 clients and 50 ms, p99 fell
  from 64.55 to 58.93 ms. At 64 and 10 ms, p99 rose from 23.10 to 27.34 ms.

Compare within pairs only. Scheduling and server wave timing vary.
These observations neither isolate every cost nor establish a general
latency improvement. No comparison with foreign runtimes is implied.
