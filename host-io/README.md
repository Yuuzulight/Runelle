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

## Opt-in lowering

From the same trusted private local directory, run
`node /absolute/path/to/host-io/lower.js source.runelle records.json`.
Use a fresh destination each time. Both names follow the rules above.
The host sends the original bytes once to lowering/single.js. Runelle parses
and lowers them. The existing adapter verifies the IR before records are
published. There is no native execution or source evaluation as a host script.

The file limit is 256 bytes. The existing grammar allows 32 bytes and 16
non-EOF tokens. Lengths 33 through 256 yield diagnostic 11. Larger files
fail before lowering. Success writes compact JSON and LF within 256 bytes,
with rows in [op,ty,imm,l,r,start,stop] order. For the exact ASCII bytes
`program return add(1,0)` the output line is

    {"records":[[10,1,1,0,0,19,20],[10,1,0,0,0,21,22],[11,1,0,1,2,15,23]]}

For `program return add(1 2)` the CLI exits 1 without publishing and prints
NotCommitted followed by a JSON diagnostic containing the original negative
fault, code 6 and half-open byte span [21,22). See parser/README.md for
codes. Resource and file errors retain their own diagnostics. Cancellation,
exclusive creation, cleanup and exit codes follow the same rules as above.

After clearance run the existing fixtures and then
`node host-io/lower.fixtures.js` serially in dedicated processes under the
same scratch constraints. The latter compares verified rows and exact bytes
across API and CLI calls, counts single.compile calls, checks malformed spans,
preflight failures, existing destinations and simulated late cleanup failure.

The lowering fixtures also check raw high-bit bytes and inject compiler and
verifier exceptions and oversized records in the dedicated test process.
The failed-link child preloads fixture-late.js against a real existing
destination. It expects exit 1, primary EEXIST despite simulated late SIGINT,
and one unlink diagnostic naming the only residual staging file. The fixture
checks that file byte for byte and verifies the original destination sentinel
before removing scratch. These injected failures exercise host error handling.
