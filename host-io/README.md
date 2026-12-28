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

## Outcomes

- Exit 0 means the exclusive link succeeded and staging cleanup completed.
- Exit 1 prints NotCommitted and the primary failure. An existing destination
  is left alone. A failed close after otherwise successful staging prevents
  publication. A positive short write is rejected without retry.
- Exit 2 prints Committed CleanupFailed. The complete destination exists.
  Inspect the reported staging name before removing that extra link. Do not
  retry publication or write through the extra link.

Secondary close and unlink errors print on separate Cleanup lines in order.
A failed unlink can leave incomplete staging bytes before commit. The JS API
returns committed and cleanup on success. Rejections carry those same fields,
with the original primary exception in cause when present. Cleanup entries
identify the operation, error and, for unlink, the staging name.

SIGINT and SIGTERM request cooperative cancellation. Synchronous evaluation
and pending filesystem calls cannot be interrupted. The last cancellation
check precedes link submission. Link success establishes commit even when
cancellation arrives during the call. A late signal cannot replace an I/O
diagnostic. No crash durability guarantee.

## Serial verification

After serial clearance, use Node 20 or newer with a private local OS temporary
directory on a hard-link capable volume. Run `node host-io/fixtures.js` from
the checkout. Exit zero means all executed checks passed. Windows EPERM
creating a symlink prints an explicit skip and leaves that coverage pending.

Fixtures create and remove unique scratch, inspect destination bytes or absence
and staging residue after failures, and inject faults only in test processes.
They cover a real two-byte partial write, simulated close errors after actual
close, combined primary and cleanup faults, late abort, symlinks and a distinct
existing binary sentinel. Child processes check exits 0, 1 and 2. Only the
exit-2 child preloads fixture-late.js to simulate SIGINT after linking and an
unlink failure. This tests the signal handler, not OS signal delivery.
