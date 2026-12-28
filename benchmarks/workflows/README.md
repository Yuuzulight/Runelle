# Local workflows · correctness only

Extract cli.js, example.runelle and runelle/ from the pinned commit in the
parent README to an empty local directory. From there run
`python3 /absolute/path/to/workflows/oracle.py` with Linux Node on PATH.
All children inherit the same cwd and environment, closed stdin, five-second
timeout and exact status/stdout/stderr oracle. Ubuntu 26.04 WSL2 smoke versions
were Node 22.16.0 and CPython 3.14.4. This is a separate platform from the
Windows replay suite.

greet/v1 reads one fixed in-memory note and prints one line. Node and Python
supply the note and stdout directly. Runelle uses Node for source loading,
checking, interpretation, note callback and stdout. Only successful output
is equivalent. The scripts have no grant, cancellation or reservation contract.
There is no filesystem throughput claim. Keep this directory independent
of private comparison fixtures and receipts. Publication needs approval.

## Before measurement

Freeze the revision, inputs, commands, runtime versions, host hardware, OS,
CPU affinity and power settings. Start with stock defaults. Record any tuned
flags and library changes in a separate series. Measure fresh processes
separately from resident workers after fixed warmup, and distinguish filesystem
cache state from process startup. Never combine builds, checks and execution.
Use a dedicated idle host, serial balanced ABBA pairs per baseline, exact
output checks each time, A/A noise control and held-out verification. Retain
raw times, peak RSS per child, median, nearest-rank p95, throughput and paired
block bootstrap uncertainty. Report losses, errors, timeouts and unsupported
cases. Reject mismatches, do not silently drop outliers. No timing enabled.

Add jq when JSON filtering semantics match, ripgrep when encoding, recursion
and search options match, and optimized Rust and C++ for independent native
kernels with identical numeric rules. Record host/library work in every case.
