# Opt-in pure program file adapter

In a private local directory containing your program and binary input, run
`node /absolute/path/to/host-io/cli.js scan.runelle digits.bin result.txt`.
All three arguments are required. Use distinct ASCII filenames beginning with
a letter or digit, up to 120 characters including dots, underscores and hyphens.
Paths, device names, streams, symbolic links and multiply linked inputs are rejected.

The host reads a UTF-8 program (32768 bytes maximum) and 0 through 256
unaltered bytes. Only the existing pure interpreter receives these values.
The new output is a decimal Int or lowercase Bool with LF (12 bytes maximum).
This evaluates a program. It does not emit compiler artifacts or grant programs
filesystem operations.

Use a stable, caller-controlled local filesystem with hard links and reliable
file IDs. The caller must exclude mapped drives, network mounts, virtual files,
untrusted reparse points and concurrent directory or input changes. Node cannot
portably attest mount locality or prevent hostile replacement races. Set private
directory permissions including inherited Windows ACLs before use.

Errors exit nonzero. SIGINT and SIGTERM request cooperative cancellation between
operations. Synchronous evaluation and pending system calls cannot be interrupted.
After staging and syncing, submission of the exclusive hard link commits the
request. Late cancellation cannot undo it. Existing destinations remain intact.
Cleanup errors may leave a .runelle-UUID staging file, possibly alongside a
complete committed output. No crash durability guarantee.

## Serial verification

With a private local OS temporary directory on a hard-link capable volume,
run `node host-io/fixtures.js` from the checkout using Node 20 or newer.
Success is silent with exit zero. Fixtures create and remove a unique scratch
directory and temporarily inject file handle faults in this process only.
They exercise the adapter directly. Separately check the CLI invocation above
with scan.runelle and ASCII digits 123 followed by +, expecting 3 and LF.
Repeat with the same destination and expect a nonzero exit and unchanged file.
